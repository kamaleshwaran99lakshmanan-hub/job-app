import type { EmailSource } from '@job-assistant/shared';

export interface HeaderEntry {
  /** Lower-cased header name. */
  name: string;
  /** Unfolded header value. */
  value: string;
}

export interface Mailbox {
  name: string | null;
  address: string | null;
}

/**
 * Internal parse result. Never persisted and never returned verbatim:
 * raw bodies and headers stay in memory for the duration of one request.
 */
export interface ParsedEmail {
  source: EmailSource;
  degradedMode: boolean;
  contentHash: string;
  /** Header order is preserved (topmost first). Empty in degraded paste mode. */
  headers: HeaderEntry[];
  from: Mailbox;
  replyTo: Mailbox | null;
  returnPath: string | null;
  subject: string;
  date: Date | null;
  bodyText: string;
  urls: string[];
  attachmentsStripped: number;
  /** Set only for source GMAIL: the Gmail message id used for dedupe. */
  gmailMessageId?: string;
}
