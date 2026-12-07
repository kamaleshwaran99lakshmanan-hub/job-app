import { createHash } from 'node:crypto';
import { Injectable, PayloadTooLargeException } from '@nestjs/common';
import { convert } from 'html-to-text';
import { simpleParser, type AddressObject } from 'mailparser';
import type { CheckPasteEmailRequest, ParsedEmailFields } from '@job-assistant/shared';
import type { HeaderEntry, Mailbox, ParsedEmail } from './email.types';
import { domainOfAddress, registrableDomain } from './domain.util';

export const MAX_EML_BYTES = 5 * 1024 * 1024;

export interface ParseEmlOptions {
  source?: 'EML' | 'GMAIL';
  gmailMessageId?: string;
}

const HIDDEN_STYLE =
  /(display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?![.\d])|font-size\s*:\s*0(?:px|pt|em|rem|%)?\s*(?:;|"|'|$)|max-height\s*:\s*0|height\s*:\s*0(?:px)?\s*;[^"']*overflow\s*:\s*hidden|color\s*:\s*(?:#fff(?:fff)?|white)\b[^"']*font-size\s*:\s*[01]px)/i;

/** Role words stripped only from the END of a display name, e.g. "Talent First HR" -> "Talent First". */
const HR_SUFFIX =
  /(?:[\s,\-–—|/&]+(?:hr|human resources|recruitment|recruiting|recruiters?|talent acquisition|talent|careers?|hiring|jobs?|staffing|placement|team|department|dept))+\s*$/i;

@Injectable()
export class EmailParserService {
  /**
   * Parses raw RFC 2822 bytes. `source: 'GMAIL'` marks bytes fetched from the Gmail API, which makes
   * header authentication trust only a topmost `mx.google.com` Authentication-Results header.
   */
  async parseEml(buffer: Buffer, options: ParseEmlOptions = {}): Promise<ParsedEmail> {
    if (buffer.length > MAX_EML_BYTES) {
      throw new PayloadTooLargeException('EML exceeds the 5 MB limit');
    }
    const parsed = await simpleParser(buffer, { skipImageLinks: true });

    const headers: HeaderEntry[] = (parsed.headerLines ?? []).map((h) => ({
      name: h.key.toLowerCase(),
      value: unfold(h.line, h.key),
    }));
    const returnPathRaw = headers.find((h) => h.name === 'return-path')?.value ?? null;

    const html = typeof parsed.html === 'string' ? parsed.html : '';
    const visibleHtml = html ? stripHiddenHtml(html) : '';
    const htmlText = visibleHtml ? htmlToPlain(visibleHtml) : '';
    const plain = (parsed.text ?? '').trim();
    // mailparser derives `text` from HTML when no text part exists, which would resurrect hidden text.
    const bodyText = normalizeWhitespace(htmlText || plain);

    const urls = extractUrls(`${plain}\n${htmlText}`, html);

    const gmailMessageId = options.source === 'GMAIL' ? options.gmailMessageId : undefined;
    return {
      source: options.source ?? 'EML',
      ...(gmailMessageId ? { gmailMessageId } : {}),
      degradedMode: false,
      contentHash: sha256(buffer),
      headers,
      from: firstMailbox(parsed.from),
      replyTo: parsed.replyTo ? firstMailbox(parsed.replyTo) : null,
      returnPath: returnPathRaw ? (extractAddress(returnPathRaw) ?? null) : null,
      subject: parsed.subject ?? '',
      date: parsed.date ?? null,
      bodyText,
      urls,
      // Attachments are intentionally dropped: only the count is kept.
      attachmentsStripped: parsed.attachments?.length ?? 0,
    };
  }

  parsePaste(input: CheckPasteEmailRequest): ParsedEmail {
    const content = input.content.replace(/\r\n/g, '\n').trim();
    const senderRaw = input.sender ?? headerLine(content, 'from');
    const subject = input.subject ?? headerLine(content, 'subject') ?? '';
    const replyToRaw = headerLine(content, 'reply-to');

    return {
      source: 'PASTE',
      degradedMode: true,
      contentHash: sha256(Buffer.from(content, 'utf8')),
      headers: [],
      from: senderRaw ? splitMailbox(senderRaw) : { name: null, address: null },
      replyTo: replyToRaw ? splitMailbox(replyToRaw) : null,
      returnPath: null,
      subject,
      date: null,
      bodyText: normalizeWhitespace(content),
      urls: extractUrls(content, ''),
      attachmentsStripped: 0,
    };
  }

  toParsedFields(email: ParsedEmail): ParsedEmailFields {
    const urlDomains = [
      ...new Set(
        email.urls
          .map((u) => safeHostname(u))
          .map((h) => registrableDomain(h))
          .filter((d): d is string => !!d),
      ),
    ];
    return {
      senderEmail: email.from.address,
      senderDomain: domainOfAddress(email.from.address),
      replyToEmail: email.replyTo?.address ?? null,
      replyToDomain: domainOfAddress(email.replyTo?.address),
      subject: email.subject,
      urls: email.urls,
      urlDomains,
      claimedCompany: extractClaimedCompany(email.from.name),
    };
  }
}

// ---------- helpers ----------

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function unfold(line: string, key: string): string {
  return line
    .slice(line.indexOf(':') >= 0 ? line.indexOf(':') + 1 : key.length)
    .replace(/\r?\n[ \t]+/g, ' ')
    .trim();
}

function firstMailbox(obj: AddressObject | AddressObject[] | undefined): Mailbox {
  const single = Array.isArray(obj) ? obj[0] : obj;
  const first = single?.value?.[0];
  return {
    name: first?.name?.trim() || null,
    address: first?.address?.trim().toLowerCase() || null,
  };
}

function extractAddress(value: string): string | null {
  const m = /<([^>]*)>/.exec(value);
  const addr = (m ? m[1] : value)?.trim().toLowerCase();
  return addr && addr.includes('@') ? addr : null;
}

function splitMailbox(raw: string): Mailbox {
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(raw);
  if (m) return { name: m[1]?.trim() || null, address: m[2]?.trim().toLowerCase() ?? null };
  const addr = extractAddress(raw);
  return { name: addr ? null : raw.trim() || null, address: addr };
}

function headerLine(content: string, name: string): string | null {
  const m = new RegExp(`^${name}:[ \\t]*(.+)$`, 'im').exec(content);
  return m?.[1]?.trim() ?? null;
}

function normalizeWhitespace(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

/** Removes elements styled invisible (display:none, opacity:0, 0px font, ...). Best effort, non-nested. */
export function stripHiddenHtml(html: string): string {
  let out = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, '');
  const hiddenEl = /<([a-z][a-z0-9]*)\b[^>]*\bstyle\s*=\s*("[^"]*"|'[^']*')[^>]*>[\s\S]*?<\/\1>/gi;
  out = out.replace(hiddenEl, (match, _tag: string, style: string) =>
    HIDDEN_STYLE.test(style) ? '' : match,
  );
  return out.replace(/<([a-z][a-z0-9]*)\b[^>]*\bhidden\b[^>]*>[\s\S]*?<\/\1>/gi, '');
}

function htmlToPlain(html: string): string {
  return convert(html, {
    wordwrap: false,
    selectors: [
      { selector: 'a', options: { hideLinkHrefIfSameAsText: true, ignoreHref: false } },
      { selector: 'img', format: 'skip' },
    ],
  });
}

const URL_RE = /\bhttps?:\/\/[^\s<>"'`)\]}]+/gi;
const HREF_RE = /\bhref\s*=\s*["']\s*(https?:\/\/[^"'\s]+)/gi;

export function extractUrls(text: string, html: string): string[] {
  const found = new Set<string>();
  const add = (raw: string): void => {
    const cleaned = raw.replace(/[.,;:!?]+$/, '');
    try {
      const u = new URL(cleaned);
      if (u.protocol === 'http:' || u.protocol === 'https:') found.add(u.toString());
    } catch {
      /* ignore malformed URL */
    }
  };
  for (const m of text.matchAll(URL_RE)) add(m[0]);
  if (html) {
    for (const m of stripHiddenHtml(html).matchAll(HREF_RE)) if (m[1]) add(m[1]);
  }
  return [...found];
}

function safeHostname(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

const HR_LABEL = /^(?:hr|human|resources|recruitment|recruiting|recruiters?|talent|acquisition|careers?|hiring|jobs?|staffing|placement|team|department|dept)$/i;

export function extractClaimedCompany(displayName: string | null): string | null {
  if (!displayName) return null;
  const name = displayName.trim();
  const piped = /^[^|]+\|\s*(.+)$/.exec(name) ?? /\b(?:at|@)\s+(.+)$/i.exec(name);
  if (piped?.[1]) return piped[1].trim() || null;
  // Only a recognised HR/recruiting suffix signals that the rest is a company name.
  if (!HR_SUFFIX.test(name)) return null;
  const company = name.replace(HR_SUFFIX, '').trim();
  // "HR Team" strips down to "HR": a bare role label is not a company.
  if (!company || company.split(/\s+/).every((w) => HR_LABEL.test(w))) return null;
  return company;
}
