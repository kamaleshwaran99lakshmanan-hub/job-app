import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { createHash } from 'node:crypto';
import { PayloadTooLargeException } from '@nestjs/common';
import { EmailParserService, MAX_EML_BYTES, stripHiddenHtml } from '../src/emails/email-parser.service';
import { fixture } from './helpers';

const parser = new EmailParserService();

describe('claimed company extraction (HR suffix only at the end)', () => {
  const company = (sender: string) =>
    parser.toParsedFields(parser.parsePaste({ source: 'PASTE', content: 'hello', sender })).claimedCompany;

  it('keeps company names that start with an HR-ish word', () => {
    expect(company('"Talent First HR" <hr@talentfirst.in>')).toBe('Talent First');
    expect(company('Careers Unlimited Recruiting <x@careers-unlimited.com>')).toBe('Careers Unlimited');
  });
  it('strips stacked trailing suffixes', () => {
    expect(company('"Amazon HR Recruitment" <a@gmail.com>')).toBe('Amazon');
    expect(company('Acme Talent Acquisition <a@acme.com>')).toBe('Acme');
    expect(company('Acme Careers <a@acme.com>')).toBe('Acme');
  });
  it('handles "X | Company" and "X at Company"', () => {
    expect(company('Priya | Acme Corp <p@acme.com>')).toBe('Acme Corp');
    expect(company('Recruiter at Globex <r@globex.com>')).toBe('Globex');
  });
  it('returns null for people names and bare HR labels', () => {
    expect(company('Priya Sharma <p@acme.com>')).toBeNull();
    expect(company('HR Team <hr@acme.com>')).toBeNull();
  });
});

describe('EmailParserService', () => {
  it('parses headers, mailboxes, body, urls and a SHA-256 content hash from .eml', async () => {
    const buf = fixture('genuine-5-adatum-google-replyto.eml');
    const email = await parser.parseEml(buf);
    expect(email).toMatchObject({
      source: 'EML',
      degradedMode: false,
      from: { name: 'Karthik Rao', address: 'careers@adatumcorp.com' },
      replyTo: { address: 'karthik.rao@adatumcorp.com' },
      returnPath: 'careers@adatumcorp.com',
      subject: 'Your application for Product Designer - Adatum Corp',
    });
    expect(email.contentHash).toBe(createHash('sha256').update(buf).digest('hex'));
    expect(email.date?.toISOString()).toBe('2026-12-07T12:00:00.000Z');
    expect(email.urls).toContain('https://jobs.ashbyhq.com/adatumcorp/7a1b2c3d-aaaa-bbbb-cccc-ddddeeeeffff');
    expect(email.headers.filter((h) => h.name === 'authentication-results')).toHaveLength(1);

    const fields = parser.toParsedFields(email);
    expect(fields).toMatchObject({
      senderDomain: 'adatumcorp.com',
      replyToDomain: 'adatumcorp.com',
      claimedCompany: null,
    });
    expect(fields.urlDomains).toEqual(expect.arrayContaining(['ashbyhq.com', 'adatumcorp.com']));
  });

  it('rejects .eml larger than 5 MB', async () => {
    await expect(parser.parseEml(Buffer.alloc(MAX_EML_BYTES + 1, 'a'))).rejects.toBeInstanceOf(PayloadTooLargeException);
  });

  it('strips attachments (and ignores their content)', async () => {
    const eml = [
      'From: HR <hr@acme.com>', 'To: c@x.com', 'Subject: Docs', 'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="B"', '',
      '--B', 'Content-Type: text/plain', '', 'See attached. https://acme.com/careers', '',
      '--B', 'Content-Type: text/plain; name="secret.txt"', 'Content-Disposition: attachment; filename="secret.txt"',
      'Content-Transfer-Encoding: base64', '', Buffer.from('pay registration fee https://evil.example/x').toString('base64'), '',
      '--B--', '',
    ].join('\r\n');
    const email = await parser.parseEml(Buffer.from(eml));
    expect(email.attachmentsStripped).toBe(1);
    expect(email).not.toHaveProperty('attachments');
    expect(JSON.stringify(email)).not.toContain('registration fee');
    expect(email.urls).toEqual(['https://acme.com/careers']);
  });

  it('converts HTML to text and drops hidden / zero-opacity text', async () => {
    const eml = [
      'From: HR <hr@acme.com>', 'Subject: Hi', 'MIME-Version: 1.0', 'Content-Type: text/html; charset=utf-8', '',
      '<p>Visible <a href="https://acme.com/a">link</a></p>',
      '<span style="opacity:0">HIDDEN-OPACITY</span><div style="display: none">HIDDEN-DISPLAY</div>',
      '<p style="font-size:0px">HIDDEN-FONT</p><p>Tail</p>',
    ].join('\r\n');
    const email = await parser.parseEml(Buffer.from(eml));
    expect(email.bodyText).toContain('Visible');
    expect(email.bodyText).toContain('Tail');
    expect(email.bodyText).not.toMatch(/HIDDEN/);
    expect(email.urls).toContain('https://acme.com/a');
  });

  it('stripHiddenHtml keeps visible elements', () => {
    expect(stripHiddenHtml('<p style="color:red">ok</p><i style="visibility:hidden">no</i>')).toBe('<p style="color:red">ok</p>');
  });

  it('paste mode is degraded, hashes the text and reads From/Subject lines', () => {
    const content = 'From: Recruiter <hr@acme.com>\nSubject: Offer\n\nVisit https://acme.com/x.';
    const email = parser.parsePaste({ source: 'PASTE', content });
    expect(email).toMatchObject({ source: 'PASTE', degradedMode: true, headers: [], subject: 'Offer', from: { name: 'Recruiter', address: 'hr@acme.com' } });
    expect(email.contentHash).toBe(createHash('sha256').update(content).digest('hex'));
    expect(email.urls).toEqual(['https://acme.com/x']);
    expect(parser.parsePaste({ source: 'PASTE', content: 'hi', sender: 'x@y.com', subject: 'S' })).toMatchObject({ subject: 'S', from: { address: 'x@y.com' } });
  });
});
