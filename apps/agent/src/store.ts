import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export type AppStatus = 'applied' | 'unconfirmed' | 'needs_human' | 'skipped' | 'failed' | 'dry_run';

export interface AppRecord {
  id: string;
  company: string;
  companyDomain: string;
  role: string;
  url: string;
  status: AppStatus;
  reason?: string;
  mode: 'auto' | 'review' | 'dry-run';
  appliedAt?: string;
  updatedAt: string;
  screenshots: string[];
}

/** Same job, same key: tracking parameters and fragments do not make a different job. */
export function normalizeUrl(raw: string): string {
  try {
    const u = new URL(raw);
    u.hash = '';
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|gh_src|source|ref|src|lever-)/i.test(k)) u.searchParams.delete(k);
    u.searchParams.sort();
    return `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, '')}${u.search}`;
  } catch {
    return raw.trim();
  }
}

export const recordId = (url: string): string => createHash('sha1').update(normalizeUrl(url)).digest('hex').slice(0, 10);

/** A small JSON file on this machine. No database, no network. */
export class Store {
  private records: AppRecord[] = [];
  readonly file: string;
  readonly screenshotDir: string;

  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true });
    this.screenshotDir = path.join(dir, 'screenshots');
    mkdirSync(this.screenshotDir, { recursive: true });
    this.file = path.join(dir, 'applications.json');
    if (existsSync(this.file)) this.records = JSON.parse(readFileSync(this.file, 'utf8')) as AppRecord[];
  }

  list(): AppRecord[] {
    return [...this.records].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  get(url: string): AppRecord | undefined {
    const id = recordId(url);
    return this.records.find((r) => r.id === id);
  }

  upsert(rec: Omit<AppRecord, 'id' | 'updatedAt'> & { updatedAt?: string }): AppRecord {
    const id = recordId(rec.url);
    const next: AppRecord = { ...rec, id, updatedAt: rec.updatedAt ?? new Date().toISOString() };
    const at = this.records.findIndex((r) => r.id === id);
    if (at >= 0) this.records[at] = next;
    else this.records.push(next);
    this.save();
    return next;
  }

  /** Applications that count against today's cap: anything actually sent, or sent but not confirmed. */
  countToday(now = new Date()): number {
    const day = now.toDateString();
    return this.records.filter((r) => (r.status === 'applied' || r.status === 'unconfirmed') && r.appliedAt && new Date(r.appliedAt).toDateString() === day).length;
  }

  private save(): void {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.records, null, 2));
    renameSync(tmp, this.file);
  }
}
