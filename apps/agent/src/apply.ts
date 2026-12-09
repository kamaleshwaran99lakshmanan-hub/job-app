import { createInterface } from 'node:readline/promises';
import path from 'node:path';
import { existsSync } from 'node:fs';
import type { BrowserContext, Frame, Page } from 'playwright';
import type { AgentConfig } from './config';
import { answerQuestions, collectFields, fillField, plan, type Field } from './fields';
import type { LocalLlm } from './llm';
import { settle } from './discover';
import type { Store } from './store';
import { recordId } from './store';

export type Outcome = { status: 'applied' | 'unconfirmed' | 'needs_human' | 'skipped' | 'failed' | 'dry_run'; reason?: string; screenshots: string[] };

export interface ApplyOptions {
  mode: 'auto' | 'review' | 'dry-run';
  cfg: AgentConfig;
  llm: LocalLlm | null;
  store: Store;
  log: (msg: string) => void;
  /** Dry run only: keep the filled form open until the user presses Enter. */
  pauseForLook?: boolean;
}

const SUBMIT = /^(submit( application)?|send application|apply( now)?|finish|complete application|submit & apply)$/i;
const NEXT = /^(next|continue|save (and|&) continue|proceed)$/i;
const SUCCESS = /(thank you for applying|thanks for applying|application (has been |was )?(received|submitted|sent)|successfully (submitted|applied)|we('ve| have) received your application|your application (has been|was) (received|submitted))/i;
const ERRORS = /(this field is required|please (fill|enter|select|complete)|is required|invalid)/i;
const CAPTCHA_FRAME = /recaptcha|hcaptcha|turnstile|arkoselabs|funcaptcha/i;

async function bodyText(frame: Frame): Promise<string> {
  return frame.evaluate(() => document.body?.innerText ?? '').catch(() => '');
}

async function pageText(page: Page): Promise<string> {
  const parts = await Promise.all(page.frames().map(bodyText));
  return parts.join('\n');
}

/** Things a program must not get past: human checks and logins. */
export async function findBlockers(page: Page): Promise<string[]> {
  const found: string[] = [];
  if (page.frames().some((f) => CAPTCHA_FRAME.test(f.url()))) found.push('a CAPTCHA is on the page');
  for (const frame of page.frames()) {
    const hit = await frame
      .evaluate(() => {
        const q = (s: string) => document.querySelector(s);
        return { captcha: !!(q('.g-recaptcha, .h-captcha, [data-sitekey], .cf-turnstile')), password: !!q('input[type="password"]') };
      })
      .catch((err: Error) => {
        if (!/context was destroyed|frame was detached|closed|navigat/i.test(err.message)) throw err;
        return { captcha: false, password: false };
      });
    if (hit.captcha && !found.includes('a CAPTCHA is on the page')) found.push('a CAPTCHA is on the page');
    if (hit.password) found.push('the page asks you to log in or create an account');
  }
  return [...new Set(found)];
}

async function firstVisible(page: Page, name: RegExp): Promise<{ frame: Frame; click: () => Promise<void> } | null> {
  for (const frame of page.frames()) {
    const loc = frame.getByRole('button', { name }).or(frame.getByRole('link', { name }));
    const first = loc.first();
    if (await first.isVisible().catch(() => false)) return { frame, click: () => first.click({ force: true, timeout: 8000 }) };
  }
  return null;
}

async function submitButton(page: Page): Promise<{ click: () => Promise<void> } | null> {
  for (const frame of page.frames()) {
    const byRole = frame.getByRole('button', { name: SUBMIT }).first();
    if (await byRole.isVisible().catch(() => false)) return { click: () => byRole.click({ force: true, timeout: 8000 }) };
    const input = frame.locator('input[type="submit"]').first();
    if (await input.isVisible().catch(() => false)) return { click: () => input.click({ force: true, timeout: 8000 }) };
  }
  return null;
}

async function nextButton(page: Page): Promise<{ click: () => Promise<void> } | null> {
  for (const frame of page.frames()) {
    const b = frame.getByRole('button', { name: NEXT }).first();
    if (await b.isVisible().catch(() => false)) return { click: () => b.click({ force: true, timeout: 8000 }) };
  }
  return null;
}

async function reachForm(ctx: BrowserContext, page: Page, log: (m: string) => void): Promise<Page | null> {
  const hasForm = async (p: Page): Promise<boolean> => (await collectFields(p)).filter((f) => f.kind !== 'file').length >= 3;
  if (await hasForm(page)) return page;
  const apply = await firstVisible(page, /^(apply( now| here| for this (job|role|position))?|start (your )?application|apply to this job)$/i);
  if (!apply) return null;
  const popup = ctx.waitForEvent('page', { timeout: 4000 }).catch(() => null);
  await apply.click().catch((e: Error) => log(`    could not click Apply: ${e.message.split('\n')[0]}`));
  const opened = await popup;
  const target = opened ?? page;
  await target.waitForLoadState('domcontentloaded').catch(() => undefined);
  await settle(target);
  return (await hasForm(target)) ? target : null;
}

async function shot(page: Page, store: Store, url: string, tag: string, screenshots: string[]): Promise<void> {
  const file = path.join(store.screenshotDir, `${recordId(url)}-${tag}.png`);
  await page.screenshot({ path: file, fullPage: true }).catch(() => undefined);
  screenshots.push(file);
}

async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim().toLowerCase();
  } finally {
    rl.close();
  }
}

async function confirmSent(page: Page, before: number): Promise<{ ok: boolean; reason?: string }> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const text = await pageText(page);
    if (SUCCESS.test(text)) return { ok: true };
    await page.waitForTimeout(700);
  }
  const text = await pageText(page);
  if (ERRORS.test(text)) return { ok: false, reason: 'the form showed validation errors after Submit' };
  const stillThere = (await collectFields(page)).length;
  return stillThere < Math.max(2, Math.floor(before / 2)) ? { ok: true } : { ok: false, reason: 'could not confirm the application was sent' };
}

export async function applyToJob(ctx: BrowserContext, job: { company: string; title: string; url: string }, o: ApplyOptions): Promise<Outcome> {
  const screenshots: string[] = [];
  const page = await ctx.newPage();
  let form: Page | null = null;
  const hasResume = existsSync(o.cfg.resumePath);
  try {
    await page.bringToFront().catch(() => undefined);
    await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await settle(page);
    form = await reachForm(ctx, page, o.log);
    if (!form) return { status: 'needs_human', reason: 'no application form found on the page', screenshots };

    for (let step = 1; step <= 6; step++) {
      const fields = await collectFields(form);
      const blockers = await findBlockers(form);
      const p = plan(fields, o.cfg, hasResume);

      let answers = new Map<number, string>();
      if (p.questions.length) {
        try {
          answers = await answerQuestions(o.llm, p.questions, { profile: o.cfg.profile, company: job.company, role: job.title });
        } catch (err) {
          o.log(`    local model could not answer: ${(err as Error).message}`);
        }
      }
      const unanswered = p.questions.filter((q) => q.required && !answers.has(q.idx)).map((q) => `no answer for: "${q.label.slice(0, 80)}"`);
      const stop = [...blockers, ...p.blockers, ...unanswered];

      if (stop.length && o.mode === 'auto') return { status: 'needs_human', reason: stop[0], screenshots };

      for (const a of p.assignments) await fillField(form, a.field, a.value, o.cfg.resumePath).catch((e: Error) => o.log(`    could not fill "${a.field.label.slice(0, 40)}": ${e.message.split('\n')[0]}`));
      for (const [idx, value] of answers) {
        const f = p.questions.find((q) => q.idx === idx) as Field;
        await fillField(form, f, value, o.cfg.resumePath).catch((e: Error) => o.log(`    could not fill "${f.label.slice(0, 40)}": ${e.message.split('\n')[0]}`));
      }
      await shot(form, o.store, job.url, `step${step}`, screenshots);
      await form.bringToFront().catch(() => undefined);

      if (o.mode === 'dry-run') {
        if (o.pauseForLook) await ask('    The form is filled in Chrome and NOT submitted. Take a look, then press Enter for the next job: ');
        return { status: 'dry_run', reason: stop.length ? stop.join('; ') : 'form filled, not submitted', screenshots };
      }

      if (o.mode === 'review') {
        if (stop.length) o.log(`    needs you: ${stop.join('; ')}`);
        const reply = await ask(`    The form is filled in Chrome. Check it, solve anything left, submit it yourself, then type y here (n to skip): `);
        return reply === 'y' ? { status: 'applied', reason: 'you submitted it', screenshots } : { status: 'skipped', reason: 'you skipped it', screenshots };
      }

      const submit = await submitButton(form);
      const next = submit ? null : await nextButton(form);
      if (!submit && !next) return { status: 'needs_human', reason: 'no Submit button found', screenshots };
      if (submit) {
        const before = fields.length;
        await submit.click();
        const sent = await confirmSent(form, before);
        await shot(form, o.store, job.url, 'after', screenshots);
        return sent.ok ? { status: 'applied', screenshots } : { status: 'unconfirmed', reason: sent.reason, screenshots };
      }
      await next?.click();
      await form.waitForLoadState('domcontentloaded').catch(() => undefined);
      await settle(form, 4000);
    }
    return { status: 'needs_human', reason: 'the form has more than 6 steps', screenshots };
  } catch (err) {
    return { status: 'failed', reason: (err as Error).message.split('\n')[0] ?? 'unknown error', screenshots };
  } finally {
    if (form && form !== page) await form.close().catch(() => undefined);
    await page.close().catch(() => undefined);
  }
}
