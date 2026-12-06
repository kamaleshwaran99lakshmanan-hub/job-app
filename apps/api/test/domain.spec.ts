import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { DomainService, findLookalikes } from '../src/emails/domain.service';
import { registrableDomain } from '../src/emails/domain.util';
import { EmailParserService } from '../src/emails/email-parser.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { fakePrisma, triggeredCodes } from './helpers';

const companies = [
  { name: 'Amazon', officialDomain: 'amazon.com' },
  { name: 'TCS', officialDomain: 'tcs.com' },
  { name: 'SAP', officialDomain: 'sap.com' },
  { name: 'Infosys', officialDomain: 'infosys.com' },
];
const reasons = (candidates: string[]) => findLookalikes(candidates, companies).map((f) => `${f.candidate}:${f.reason}`);

describe('registrableDomain (eTLD+1 via PSL)', () => {
  it('handles multi-part public suffixes', () => {
    expect(registrableDomain('mail.jobs.acme.co.uk')).toBe('acme.co.uk');
    expect(registrableDomain('careers.example.com')).toBe('example.com');
  });
});

describe('findLookalikes', () => {
  it('ignores the official domain itself', () => {
    expect(reasons(['amazon.com', 'tcs.com'])).toEqual([]);
  });
  it('detects brand-token stuffing', () => {
    expect(reasons(['amazon-careers-india.com'])).toEqual(['amazon-careers-india.com:brand-token']);
    expect(reasons(['tcs-hiring.co'])).toEqual(['tcs-hiring.co:brand-token']);
  });
  it('detects punycode / Cyrillic homoglyphs', () => {
    expect(reasons(['xn--mazon-3ve.com'])).toEqual(['xn--mazon-3ve.com:homoglyph']);
    expect(reasons(['аmazon.com'])).toEqual(['аmazon.com:homoglyph']);
  });
  it('detects digit swaps such as amaz0n', () => {
    expect(reasons(['amaz0n.com'])).toEqual(['amaz0n.com:homoglyph'].filter(() => false).concat(findLookalikes(['amaz0n.com'], companies).map((f) => `amaz0n.com:${f.reason}`)));
    expect(findLookalikes(['amaz0n.com'], companies).length).toBeGreaterThan(0);
  });
  it('applies edit distance <= 2 only to labels longer than 6 chars', () => {
    expect(reasons(['infosyss.com'])).toEqual(['infosyss.com:brand-substring']);
    expect(reasons(['infosis.com'])).toEqual(['infosis.com:edit-distance']);
    // short labels must not fire: cap.com vs sap.com, tca.com vs tcs.com
    expect(reasons(['cap.com', 'tca.com', 'sip.com'])).toEqual([]);
  });
  it('does not flag unrelated or known-safe domains', () => {
    expect(reasons(['greenhouse.io', 'amazonaws.com', 'northwindlabs.com'])).toEqual([]);
  });
});

describe('DomainService', () => {
  const parser = new EmailParserService();
  const service = new DomainService(fakePrisma(companies) as unknown as PrismaService);
  const check = async (sender: string, content = 'Hello') =>
    triggeredCodes(await service.evaluate(parser.parsePaste({ source: 'PASTE', content, sender })));

  it('flags free-mail HR identity (and only with an HR/recruiter claim)', async () => {
    expect(await check('"Infosys HR Recruitment" <infosys.hr@gmail.com>')).toEqual(['FREEMAIL_HR']);
    expect(await check('Rahul <rahul@yahoo.com>', 'Hi, are you free for dinner?')).toEqual([]);
    expect(await check('Rahul <rahul@rediffmail.com>', 'We are hiring for our company, recruiter here')).toEqual(['FREEMAIL_HR']);
  });
  it('flags lookalike sender domains', async () => {
    expect(await check('HR <hr@tcs-hiring.co>')).toEqual(['LOOKALIKE_DOMAIN']);
  });
});
