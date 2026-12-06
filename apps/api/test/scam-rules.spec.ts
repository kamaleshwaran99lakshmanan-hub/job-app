import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { EmailParserService } from '../src/emails/email-parser.service';
import { ScamRulesService } from '../src/emails/scam-rules.service';
import { triggeredCodes } from './helpers';

const parser = new EmailParserService();
const rules = new ScamRulesService();
const run = (content: string) => triggeredCodes(rules.evaluate(parser.parsePaste({ source: 'PASTE', content })));

describe('ScamRulesService', () => {
  it.each([
    'Please pay the registration fee of Rs 500 today.',
    'A refundable security deposit is required to confirm your seat.',
    'You must purchase the company laptop from our vendor before joining.',
    'Transfer the amount through UPI to hr@okaxis now.',
    'Training fee must be paid before joining.',
  ])('flags fee demand: %s', (text) => {
    expect(run(text)).toContain('FEE_DEMAND');
  });

  it.each([
    'Kindly share your Aadhaar card copy.',
    'Please send your PAN card number and bank account details with IFSC.',
    'Send a scanned passport copy to proceed.',
    'Share the OTP you received to verify your profile.',
  ])('flags early sensitive ID ask: %s', (text) => {
    expect(run(text)).toContain('EARLY_SENSITIVE_ID');
  });

  it('flags WhatsApp/Telegram, no-interview and urgency separately', () => {
    expect(run('Message our HR on WhatsApp +91 90000 00000')).toEqual(['OFF_PLATFORM_CONTACT']);
    expect(run('This is a direct selection, no interview needed.')).toEqual(['NO_INTERVIEW_OFFER']);
    expect(run('Please confirm within 2 hours.')).toEqual(['EXTREME_URGENCY']);
    expect(run('This offer is valid today only.')).toEqual(['EXTREME_URGENCY']);
  });

  it('does not flag negated fraud warnings', () => {
    expect(run('We never ask candidates for any registration fee or deposit. Do not share your OTP with anyone.')).toEqual([]);
  });

  it('does not flag an ordinary interview invitation', () => {
    expect(run('Thanks for applying. We would like to schedule a 45 minute interview next week, within business hours.')).toEqual([]);
  });
});
