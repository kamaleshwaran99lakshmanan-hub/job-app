import { Injectable } from '@nestjs/common';
import type { ParsedEmail } from '../emails/email.types';
import { domainOfAddress, registrableDomain } from '../emails/domain.util';

export type PrefilterReason =
  // Pass
  | 'scam-cue'
  | 'ats-domain'
  | 'target-company'
  | 'job-cue'
  // Drop
  | 'otp'
  | 'bank-alert'
  | 'receipt'
  | 'social'
  | 'newsletter'
  | 'promo'
  | 'bulk-mail'
  | 'no-job-signal';

export interface PrefilterVerdict {
  pass: boolean;
  reason: PrefilterReason;
}

export interface PrefilterContext {
  /** Registrable domains of the companies this user targets (loaded once by the caller). */
  targetDomains?: Iterable<string>;
}

/** Applicant-tracking and job-board domains: mail from these is always job related. */
export const ATS_DOMAINS: ReadonlySet<string> = new Set([
  'greenhouse.io',
  'lever.co',
  'ashbyhq.com',
  'workday.com',
  'myworkday.com',
  'myworkdayjobs.com',
  'icims.com',
  'smartrecruiters.com',
  'naukri.com',
  'linkedin.com',
]);

const SOCIAL_DOMAINS: ReadonlySet<string> = new Set([
  'facebook.com',
  'facebookmail.com',
  'instagram.com',
  'twitter.com',
  'x.com',
  'pinterest.com',
  'quora.com',
  'redditmail.com',
  'reddit.com',
  'tiktok.com',
  'snapchat.com',
  'youtube.com',
  'meetup.com',
]);

const JOB_CONTEXT =
  /\b(job|jobs|offer|interview|hiring|hire[ds]?|recruit\w*|position|role|vacanc\w+|placement|selected|shortlist\w*|onboarding|joining|employment|candidate|career|application)\b/i;

/** A fee or deposit demanded around a job: the classic advance-fee scam shapes. */
const FEE_CUE =
  /\b(registration|processing|application|training|security|refundable|verification|onboarding|joining|documentation|document|kit|laptop|courier|interview|background[- ]check|administrative|admin|clearance|visa|medical|induction)\s+(fees?|charges?|deposit|amount)\b|\b(?:pay|deposit|transfer|send|remit)\b[^.\n]{0,80}\b(?:upi|gpay|google pay|phonepe|paytm|western union|bitcoin|crypto|gift cards?|wire transfer)\b/i;

const OTP =
  /\b(otp|one[- ]time (?:password|passcode|pin)|verification code|security code|login code|sign[- ]in code|2fa code|authentication code|your (?:pass)?code is)\b/i;

const BANK =
  /\b(?:(?:debited|credited)\b[^.\n]{0,80}\b(?:a\/c|account|card|upi|ac\s*no)|(?:a\/c|account|card)\b[^.\n]{0,60}\b(?:debited|credited)|available (?:balance|limit)|transaction alert|upi (?:txn|transaction|ref)|credit card (?:bill|statement)|minimum amount due|emi (?:due|debit)|account statement|net ?banking|neft|imps)\b/i;

const RECEIPT =
  /\b(receipt for|your receipt|invoice (?:no|number|#)|tax invoice|order (?:confirmation|confirmed|#|id|no)|your order|has been shipped|out for delivery|delivered|payment (?:received|successful|confirmation)|subscription (?:renewal|renewed)|booking confirmation|e-?ticket)\b/i;

const NEWSLETTER_SUBJECT =
  /\b(newsletter|weekly digest|daily digest|monthly digest|digest|round-?up|webinar|podcast|blog|top \d+|\d+ (?:tips|ways|things|mistakes)|tips (?:to|for|on)|how to|trends|what's new|new features|product update)\b/i;

const PROMO =
  /(\b\d{1,3}\s?% (?:off|discount|cashback)|\bflat \d+|\bsale\b|\bcoupon\b|\bpromo(?:tion)?(?: code)?\b|limited[- ]time|deal of the day|free shipping|\bcashback\b|exclusive offer|\bmega sale\b|\bdiscount\b|\bbuy one\b|\bunlock \d+%)/i;

const LINKEDIN_SOCIAL_SUBJECT =
  /\b(invitation|invited you|connection|connect with|viewed your profile|who viewed|endorse\w*|birthday|new message|messaged you|people you may know|congratulate|work anniversary|new job anniversary|posted|mentioned you|follow\w*|reacted|commented|your post|trending|learning|premium)\b/i;

/** Recruiter / interview / offer / assessment vocabulary. */
const STRONG_JOB =
  /\b(interview(?:s|ing)?|recruiter|recruitment|hiring (?:manager|team|for|process)|we(?:'re| are) hiring|job (?:offer|opening|opportunity|description)|offer letter|letter of (?:intent|offer)|(?:your|the) application|application (?:received|status|update|for)|shortlisted|selected for|pleased to offer|assessment|coding (?:test|challenge|round)|online test|take-?home|hackerrank|codility|codesignal|candidate|vacancy|vacancies|position of|joining (?:date|formalities)|onboarding|talent acquisition|human resources|next round|technical round|hr round|compensation|ctc|lpa|salary)\b/i;

const HIRING_TERM = /\b(hiring|career|careers|opportunit\w+|positions?|roles?|openings?|vacanc\w+|talent|recruit\w*|jobs?|apply|application|interview\w*|offers?)\b/i;

const BODY_WINDOW = 3000;
const OTP_BODY_WINDOW = 400;

/**
 * Deterministic, I/O-free gate in front of the expensive pipeline. A message that fails it is never
 * sent to the LLM and never written to the database; only job-related or scam-shaped mail goes on to be scored.
 * Rules run in a fixed order and the first match decides.
 */
@Injectable()
export class JobEmailPrefilterService {
  evaluate(email: ParsedEmail, context: PrefilterContext = {}): PrefilterVerdict {
    const subject = email.subject;
    const body = email.bodyText.slice(0, BODY_WINDOW);
    const text = `${subject}\n${body}`;
    const senderDomain = domainOfAddress(email.from.address);
    const domains = [senderDomain, domainOfAddress(email.replyTo?.address)].filter((d): d is string => !!d);
    const atsSender = domains.some((d) => ATS_DOMAINS.has(d));
    const targets = new Set([...(context.targetDomains ?? [])].map((d) => registrableDomain(d)).filter((d): d is string => !!d));
    const targetSender = domains.some((d) => targets.has(d));
    const hasListUnsubscribe = email.headers.some((h) => h.name === 'list-unsubscribe');

    // 1. Advance-fee shapes pass even from an unknown sender: this is exactly the mail to flag.
    if (FEE_CUE.test(text) && JOB_CONTEXT.test(text)) return pass('scam-cue');

    // 2. Transactional mail is never a job email, whoever sent it.
    if (OTP.test(subject) || OTP.test(body.slice(0, OTP_BODY_WINDOW))) return drop('otp');
    if (BANK.test(text)) return drop('bank-alert');
    if (RECEIPT.test(subject) || /\border (?:id|no\.?|number)\s*[:#]/i.test(body)) return drop('receipt');

    // 3. Social-network notifications. LinkedIn is also a job board, so only its social subjects are dropped.
    if (senderDomain && SOCIAL_DOMAINS.has(senderDomain)) return drop('social');
    if (senderDomain === 'linkedin.com' && LINKEDIN_SOCIAL_SUBJECT.test(subject) && !/\b(jobs?|application|applied|hiring|interview|recruiter|opening)\b/i.test(subject)) {
      return drop('social');
    }

    // 4. Bulk marketing.
    if (NEWSLETTER_SUBJECT.test(subject) && !STRONG_JOB_SUBJECT_ONLY.test(subject)) return drop('newsletter');
    if (PROMO.test(subject) || (PROMO.test(body) && !JOB_CONTEXT.test(subject))) return drop('promo');

    // 5. Positive job signals.
    if (atsSender) return pass('ats-domain');
    if (targetSender && (HIRING_TERM.test(subject) || STRONG_JOB.test(body))) return pass('target-company');
    const strongInSubject = STRONG_JOB.test(subject);
    // Mailing-list traffic only counts when the subject itself is about a job process.
    if (hasListUnsubscribe && !strongInSubject) return drop('bulk-mail');
    if (strongInSubject || STRONG_JOB.test(body)) return pass('job-cue');

    return drop('no-job-signal');
  }
}

/** Subjects such as "Interview invitation: ... webinar" keep their job cue; generic "interview tips" do not. */
const STRONG_JOB_SUBJECT_ONLY =
  /\b(interview (?:invitation|scheduled|schedule|confirmation|request|slot)|offer letter|application (?:received|status|update)|your application|shortlisted|selected for)\b/i;

const pass = (reason: PrefilterReason): PrefilterVerdict => ({ pass: true, reason });
const drop = (reason: PrefilterReason): PrefilterVerdict => ({ pass: false, reason });
