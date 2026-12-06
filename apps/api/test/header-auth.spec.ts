import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { EmailParserService } from '../src/emails/email-parser.service';
import { HeaderAuthService, parseAuthenticationResults } from '../src/emails/header-auth.service';
import type { ParsedEmail } from '../src/emails/email.types';
import { fixture, triggeredCodes } from './helpers';

const parser = new EmailParserService();
const auth = new HeaderAuthService();

function eml(authResults: string[], from = 'a@acme.com', extra = ''): Buffer {
  return Buffer.from(
    [
      ...authResults.map((a) => `Authentication-Results: ${a}`),
      `From: A <${from}>`,
      'Subject: hi',
      extra,
      'Content-Type: text/plain',
      '',
      'body',
    ].join('\r\n'),
  );
}

describe('parseAuthenticationResults', () => {
  it('reads authserv-id and verdicts, including "mx.microsoft.com 1" style ids', () => {
    expect(parseAuthenticationResults('mx.microsoft.com 1; spf=pass x; dkim=pass; dmarc=fail')).toEqual({
      authservId: 'mx.microsoft.com', spf: 'pass', dkim: 'pass', dmarc: 'fail',
    });
    expect(parseAuthenticationResults('spf=pass smtp.mailfrom=a.com; dkim=pass').authservId).toBeNull();
  });
});

describe('HeaderAuthService', () => {
  it('is disabled in paste mode and says why', () => {
    const email = parser.parsePaste({ source: 'PASTE', content: 'hello' });
    const signals = auth.evaluate(email);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ code: 'HEADER_AUTH_DISABLED', triggered: false });
    expect(signals[0]?.evidence).toMatch(/degraded paste mode/i);
  });

  it('GMAIL source trusts only the topmost mx.google.com header', async () => {
    const email: ParsedEmail = { ...(await parser.parseEml(eml(['mx.google.com; spf=fail; dkim=pass; dmarc=fail']))), source: 'GMAIL' };
    expect(triggeredCodes(auth.evaluate(email))).toEqual(['AUTH_FAIL']);

    const foreign: ParsedEmail = { ...(await parser.parseEml(eml(['mx.example.net; spf=pass; dkim=pass; dmarc=pass']))), source: 'GMAIL' };
    expect(triggeredCodes(auth.evaluate(foreign))).toEqual(['AUTH_UNVERIFIED']);
  });

  it('EML: forged pass header from an unknown server is never trusted (UNVERIFIED_EXTERNAL)', async () => {
    const email = await parser.parseEml(eml(['attacker.example; spf=pass; dkim=pass; dmarc=pass']));
    const signals = auth.evaluate(email);
    expect(triggeredCodes(signals)).toEqual(['AUTH_UNVERIFIED']);
    expect(signals.find((s) => s.code === 'AUTH_UNVERIFIED')?.evidence).toContain('UNVERIFIED_EXTERNAL');
  });

  it('EML: missing Authentication-Results is UNVERIFIED_EXTERNAL, not a pass', async () => {
    expect(triggeredCodes(auth.evaluate(await parser.parseEml(eml([]))))).toEqual(['AUTH_UNVERIFIED']);
  });

  it.each([
    ['yahoo', 'mta1234.mail.yahoo.com'],
    ['zoho', 'mx.zohomail.com'],
    ['proton', 'mail.protonmail.ch'],
    ['fastmail', 'mx1.messagingengine.com'],
    ['outlook', 'mx.microsoft.com 1'],
  ])('EML: accepts %s MTA header', async (_p, id) => {
    const email = await parser.parseEml(eml([`${id}; spf=pass; dkim=pass; dmarc=pass`]));
    expect(triggeredCodes(auth.evaluate(email))).toEqual([]);
  });

  it('flags a lower header contradicting the topmost trusted verdict as forged', async () => {
    const email = await parser.parseEml(
      eml(['mx.google.com; spf=fail; dkim=none; dmarc=fail', 'mx.google.com; spf=pass; dkim=pass; dmarc=pass']),
    );
    expect(triggeredCodes(auth.evaluate(email))).toEqual(['AUTH_FAIL', 'FORGED_AUTH_HEADER']);
  });

  it('checks Reply-To alignment on registrable domains (eTLD+1)', async () => {
    const ok = await parser.parseEml(
      eml(['mx.google.com; spf=pass; dkim=pass; dmarc=pass'], 'a@mail.acme.co.uk', 'Reply-To: b@jobs.acme.co.uk'),
    );
    expect(triggeredCodes(auth.evaluate(ok))).toEqual([]);
    const bad = await parser.parseEml(
      eml(['mx.google.com; spf=pass; dkim=pass; dmarc=pass'], 'a@acme.com', 'Reply-To: b@evil-mail.net'),
    );
    expect(triggeredCodes(auth.evaluate(bad))).toEqual(['ALIGNMENT_MISMATCH']);
  });

  it('flags a Return-Path mismatch when DMARC did not pass', async () => {
    const email = await parser.parseEml(
      eml(['mx.google.com; spf=pass; dkim=pass; dmarc=fail'], 'a@acme.com', 'Return-Path: <x@other.net>'),
    );
    expect(triggeredCodes(auth.evaluate(email))).toEqual(['ALIGNMENT_MISMATCH', 'AUTH_FAIL']);
  });

  it('genuine fixtures pass header checks with zero signals', async () => {
    for (const name of [
      'genuine-1-northwind-google.eml',
      'genuine-2-bluepeak-outlook.eml',
      'genuine-3-fabrikam-greenhouse-esp.eml',
      'genuine-4-contoso-outlook-received-hint.eml',
      'genuine-5-adatum-google-replyto.eml',
    ]) {
      expect(triggeredCodes(auth.evaluate(await parser.parseEml(fixture(name))))).toEqual([]);
    }
  });
});
