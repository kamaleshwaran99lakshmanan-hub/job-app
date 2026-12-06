import { Injectable } from '@nestjs/common';
import type { DeterministicSignal } from '@job-assistant/shared';
import type { ParsedEmail } from './email.types';
import { makeSignal } from './signal.util';

const NEGATION = /\b(never|no|not|don'?t|doesn'?t|do not|does not|without|free of|zero|avoid|beware|scam)\b/i;

const FEE_PATTERNS: RegExp[] = [
  /\b(registration|processing|security|training|joining|onboarding|verification|application|interview|refundable|laptop|kit|uniform|id[- ]?card|courier|document)\s+(fees?|deposits?|charges?|amount|cost)\b/gi,
  /\b(purchase|buy|order)\b[^.\n]{0,40}\b(laptop|kit|equipment|system|uniform)\b/gi,
  /\b(pay|transfer|send|deposit|remit)\b[^.\n]{0,60}\b(upi|gpay|google\s*pay|phonepe|paytm|bhim|neft|imps)\b/gi,
  /\bupi\s*(?:id|handle)?\s*[:\-]?\s*[\w.\-]{2,}@[a-z]{2,}\b/gi,
  /\bpay(?:ment)?\b[^.\n]{0,30}\bbefore\s+(joining|onboarding|starting|the\s+offer)\b/gi,
];

const SENSITIVE_ASK: RegExp[] = [
  /\b(send|share|provide|submit|upload|attach|give|forward|email|whatsapp|need|require[sd]?|mandatory|kindly)\b[^.\n]{0,90}\b(aadhaa?r|aadhar|pan\s*(?:card|number|no\.?)|bank\s*(?:account|details|statement|passbook)|account\s*number|ifsc|passport(?:\s*copy)?|otp)\b/gi,
  /\b(aadhaa?r|aadhar|pan\s*(?:card|number)|bank\s*(?:account|details)|ifsc|passport(?:\s*copy)?|otp)\b[^.\n]{0,60}\b(required|needed|mandatory|immediately|urgently)\b/gi,
];

const OFF_PLATFORM: RegExp[] = [
  /\b(wa\.me|t\.me|chat\.whatsapp\.com)\b/gi,
  /\b(whatsapp|telegram)\b[^.\n]{0,60}\b(contact|message|text|chat|join|reach|connect|add|dm|number|only)\b/gi,
  /\b(contact|message|text|chat|join|reach|connect|add|dm)\b[^.\n]{0,60}\b(whatsapp|telegram)\b/gi,
];

const NO_INTERVIEW: RegExp[] = [
  /\b(no|without|skip(?:ping)?)\s+(?:the\s+|an\s+|any\s+)?interviews?\b/gi,
  /\bdirect(?:ly)?\s+(selection|selected|joining|hiring|offer|recruitment)\b/gi,
  /\bselected\s+without\s+(?:an?\s+)?interview\b/gi,
];

const URGENCY: RegExp[] = [
  /\b(?:within|in|before)\s+(?:the\s+next\s+)?(?:\d{1,2}|one|two|three|four|five|six)\s*(?:hours?|hrs?|minutes?|mins?)\b/gi,
  /\btoday\s+only\b/gi,
  /\b(?:last\s+chance|limited\s+(?:seats|slots|vacanc\w+)|offer\s+(?:will\s+)?expires?\s+(?:today|tonight))\b/gi,
  /\b(?:confirm|pay|reply|respond|transfer)\b[^.\n]{0,40}\b(?:immediately|right\s+now|asap)\b/gi,
];

/** Clause boundaries: a negation only protects the clause it appears in. */
const CLAUSE_BOUNDARY = /[;.\n]|\b(?:but|however|except|although|though|yet)\b/gi;

export function isNegatedInClause(text: string, matchStart: number): boolean {
  const prefix = text.slice(Math.max(0, matchStart - 160), matchStart);
  const clause = prefix.split(CLAUSE_BOUNDARY).pop() ?? '';
  return NEGATION.test(clause);
}

function firstUnnegated(text: string, patterns: RegExp[]): string | null {
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    for (const m of text.matchAll(pattern)) {
      if (isNegatedInClause(text, m.index ?? 0)) continue;
      return m[0].trim();
    }
  }
  return null;
}

@Injectable()
export class ScamRulesService {
  evaluate(email: ParsedEmail): DeterministicSignal[] {
    const text = `${email.subject}\n${email.bodyText}`;
    const fee = firstUnnegated(text, FEE_PATTERNS);
    const ids = firstUnnegated(text, SENSITIVE_ASK);
    const offPlatform = firstUnnegated(text, OFF_PLATFORM);
    const noInterview = firstUnnegated(text, NO_INTERVIEW);
    const urgency = firstUnnegated(text, URGENCY);

    return [
      makeSignal({ code: 'FEE_DEMAND', label: 'Fee / deposit / kit / pay-before-joining demand', severity: 'CRITICAL', triggered: !!fee, evidence: fee ? `Matched: "${fee}"` : null }),
      makeSignal({ code: 'EARLY_SENSITIVE_ID', label: 'Early request for Aadhaar / PAN / bank / passport / OTP', severity: 'HIGH', triggered: !!ids, evidence: ids ? `Matched: "${ids}"` : null }),
      makeSignal({ code: 'OFF_PLATFORM_CONTACT', label: 'WhatsApp / Telegram contact push', severity: 'MEDIUM', triggered: !!offPlatform, evidence: offPlatform ? `Matched: "${offPlatform}"` : null }),
      makeSignal({ code: 'NO_INTERVIEW_OFFER', label: 'Direct selection / no interview', severity: 'MEDIUM', triggered: !!noInterview, evidence: noInterview ? `Matched: "${noInterview}"` : null }),
      makeSignal({ code: 'EXTREME_URGENCY', label: 'Extreme urgency (pay/confirm within hours, today only)', severity: 'MEDIUM', triggered: !!urgency, evidence: urgency ? `Matched: "${urgency}"` : null }),
    ];
  }
}
