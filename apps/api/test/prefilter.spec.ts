import { describe, expect, it } from 'vitest';
import type { ParsedEmail } from '../src/emails/email.types';
import { JobEmailPrefilterService, type PrefilterContext } from '../src/gmail/job-email-prefilter.service';

const svc = new JobEmailPrefilterService();

function mail(over: { from?: string; subject: string; body?: string; replyTo?: string; headers?: Record<string, string> }): ParsedEmail {
  return {
    source: 'GMAIL',
    degradedMode: false,
    contentHash: 'h',
    headers: Object.entries(over.headers ?? {}).map(([name, value]) => ({ name: name.toLowerCase(), value })),
    from: { name: null, address: over.from ?? 'someone@example.org' },
    replyTo: over.replyTo ? { name: null, address: over.replyTo } : null,
    returnPath: null,
    subject: over.subject,
    date: null,
    bodyText: over.body ?? '',
    urls: [],
    attachmentsStripped: 0,
  };
}

const verdict = (e: ParsedEmail, ctx?: PrefilterContext) => svc.evaluate(e, ctx);

describe('JobEmailPrefilterService: dropped mail', () => {
  const drops: Array<[string, ParsedEmail, string]> = [
    ['promo sale', mail({ from: 'deals@shopmart.example', subject: 'Flash sale: 50% off everything', body: 'Use coupon SAVE50. Limited time offer.' }), 'promo'],
    ['promo hidden in body only', mail({ from: 'x@brand.example', subject: 'Hello from Brand', body: 'Enjoy 30% off and free shipping today only' }), 'promo'],
    ['newsletter digest', mail({ from: 'news@medium.example', subject: 'Your weekly digest: 5 interview tips', body: 'Read more' }), 'newsletter'],
    ['webinar invite', mail({ from: 'events@vendor.example', subject: 'Join our webinar on cloud trends' }), 'newsletter'],
    ['bulk list mail without a job subject', mail({ from: 'updates@community.example', subject: 'Community update', body: 'We discussed hiring and interviews at length in this issue.', headers: { 'List-Unsubscribe': '<mailto:u@c.example>' } }), 'bulk-mail'],
    ['OTP in subject', mail({ from: 'no-reply@auth.example', subject: 'Your OTP is 482913', body: 'Do not share.' }), 'otp'],
    ['verification code at the top of the body', mail({ from: 'a@b.example', subject: 'Sign in', body: 'Your verification code is 123456' }), 'otp'],
    ['OTP from an ATS domain still drops', mail({ from: 'no-reply@naukri.com', subject: 'Use this OTP to log in' }), 'otp'],
    ['bank debit alert', mail({ from: 'alerts@somebank.example', subject: 'Transaction alert', body: 'Rs 4,500 debited from your account XX1234 via UPI. Available balance Rs 10,000.' }), 'bank-alert'],
    ['card statement', mail({ from: 'cards@somebank.example', subject: 'Your credit card statement is ready', body: 'Minimum amount due Rs 500' }), 'bank-alert'],
    ['order receipt', mail({ from: 'orders@shop.example', subject: 'Order confirmation #98211', body: 'Thanks for shopping' }), 'receipt'],
    ['invoice', mail({ from: 'billing@saas.example', subject: 'Your receipt for March', body: 'Invoice number: 77' }), 'receipt'],
    ['facebook notification', mail({ from: 'notification@facebookmail.com', subject: 'Someone commented on your photo' }), 'social'],
    ['linkedin connection invite', mail({ from: 'invitations@linkedin.com', subject: 'Ravi invited you to connect' }), 'social'],
    ['linkedin profile views', mail({ from: 'notifications-noreply@linkedin.com', subject: '5 people viewed your profile' }), 'social'],
    ['plain personal mail', mail({ from: 'friend@gmail.example', subject: 'Dinner on Saturday?', body: 'Are you free? Let me know.' }), 'no-job-signal'],
  ];

  it.each(drops)('drops %s', (_name, email, reason) => {
    expect(verdict(email)).toEqual({ pass: false, reason });
  });
});

describe('JobEmailPrefilterService: passed mail', () => {
  const passes: Array<[string, ParsedEmail, string, PrefilterContext?]> = [
    ['recruiter outreach', mail({ from: 'priya@acme.example', subject: 'Opportunity: Backend Engineer, pleased to offer an interview', body: 'I am a recruiter at Acme.' }), 'job-cue'],
    ['interview invitation', mail({ from: 'hr@startup.example', subject: 'Interview invitation: Frontend Engineer' }), 'job-cue'],
    ['offer letter', mail({ from: 'people@bigco.example', subject: 'Offer letter - Software Engineer' }), 'job-cue'],
    ['online assessment', mail({ from: 'a@x.example', subject: 'Complete your online assessment', body: 'Your HackerRank coding test link' }), 'job-cue'],
    ['job cue only in the body', mail({ from: 'a@x.example', subject: 'Following up', body: 'We reviewed your application and would like to move you to the next round.' }), 'job-cue'],
    ['interview invitation sent through a mailing system', mail({ from: 'talent@acme.example', subject: 'Interview scheduled for Tuesday', headers: { 'List-Unsubscribe': '<mailto:u@a.example>' } }), 'job-cue'],
    ['Greenhouse', mail({ from: 'no-reply@us.greenhouse.io', subject: 'Thanks for applying' }), 'ats-domain'],
    ['Lever', mail({ from: 'jobs@hire.lever.co', subject: 'Hello' }), 'ats-domain'],
    ['Ashby', mail({ from: 'x@ashbyhq.com', subject: 'Update' }), 'ats-domain'],
    ['Workday tenant', mail({ from: 'donotreply@myworkday.com', subject: 'Update' }), 'ats-domain'],
    ['iCIMS', mail({ from: 'x@icims.com', subject: 'Update' }), 'ats-domain'],
    ['SmartRecruiters', mail({ from: 'x@smartrecruiters.com', subject: 'Update' }), 'ats-domain'],
    ['Naukri', mail({ from: 'x@naukri.com', subject: 'Recruiters viewed your profile' }), 'ats-domain'],
    ['LinkedIn job alert', mail({ from: 'jobalerts-noreply@linkedin.com', subject: 'New jobs for Backend Engineer in Bengaluru' }), 'ats-domain'],
    ['ATS in Reply-To', mail({ from: 'hr@unknown.example', replyTo: 'apply@greenhouse.io', subject: 'Hello' }), 'ats-domain'],
    ['target company with a hiring term', mail({ from: 'talent@globex.example', subject: 'Open roles at Globex' }), 'target-company', { targetDomains: ['globex.example'] }],
    ['target company with a job cue in the body', mail({ from: 'ops@globex.example', subject: 'Hello', body: 'Your application is being reviewed.' }), 'target-company', { targetDomains: ['globex.example'] }],
    ['registration fee scam', mail({ from: 'hr.careers@gmail-jobs.example', subject: 'Congratulations, you are selected', body: 'Pay a registration fee of Rs 5000 to confirm your job placement.' }), 'scam-cue'],
    ['security deposit scam', mail({ from: 'x@y.example', subject: 'Job offer', body: 'Please send a refundable security deposit to proceed with onboarding.' }), 'scam-cue'],
    ['UPI payment scam for a job', mail({ from: 'x@y.example', subject: 'Work from home job', body: 'Transfer the amount via UPI or Paytm to receive your offer.' }), 'scam-cue'],
    ['scam cue beats a promo marker', mail({ from: 'x@y.example', subject: '50% off training - job guaranteed', body: 'Pay the training fee today for guaranteed placement.' }), 'scam-cue'],
  ];

  it.each(passes)('passes %s', (_name, email, reason, ctx) => {
    expect(verdict(email, ctx)).toEqual({ pass: true, reason });
  });

  it('does not treat a target-company domain as a signal without hiring terms', () => {
    const e = mail({ from: 'billing@globex.example', subject: 'Your lunch menu', body: 'Pasta on Friday.' });
    expect(verdict(e, { targetDomains: ['globex.example'] })).toEqual({ pass: false, reason: 'no-job-signal' });
  });

  it('only recognises target domains passed in by the caller', () => {
    const e = mail({ from: 'talent@globex.example', subject: 'Open roles at Globex' });
    expect(verdict(e).pass).toBe(false);
    expect(verdict(e, { targetDomains: ['globex.example'] }).pass).toBe(true);
  });

  it('treats a bank-like fee mail without any job context as non-job (no scam-cue)', () => {
    const e = mail({ from: 'alerts@somebank.example', subject: 'Processing fee charged', body: 'A processing fee was charged to your account.' });
    expect(verdict(e).pass).toBe(false);
  });
});

describe('JobEmailPrefilterService: purity', () => {
  it('is deterministic and does not mutate its input', () => {
    const e = mail({ from: 'a@x.example', subject: 'Interview invitation' });
    const snapshot = JSON.stringify(e);
    expect(verdict(e)).toEqual(verdict(e));
    expect(JSON.stringify(e)).toBe(snapshot);
  });

  it('has no injected dependencies (no database, no HTTP, no LLM)', () => {
    expect(JobEmailPrefilterService.length).toBe(0);
  });
});
