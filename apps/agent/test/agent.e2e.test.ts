import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyToJob } from '../src/apply';
import { launchBrowser, newContext } from '../src/browser';
import { parseConfig, type AgentConfig } from '../src/config';
import { discoverJobs } from '../src/discover';
import { LocalLlm } from '../src/llm';
import { Store } from '../src/store';
import { startFakeLlm, startMockSite, type MockSite } from './mock-site';

let site: MockSite;
let llmServer: Awaited<ReturnType<typeof startFakeLlm>>;
let dir: string;
let cfg: AgentConfig;
let llm: LocalLlm;
let browserOk = true;

const mkCfg = (over: Record<string, unknown> = {}): AgentConfig =>
  parseConfig({
    profile: { fullName: 'Kamal Kumar', email: 'kamal@example.com', phone: '+91 90000 00000', linkedin: 'https://linkedin.com/in/kamal', noticePeriod: 'Immediate' },
    resumePath: path.join(dir, 'resume.pdf'),
    targetRoles: ['Frontend Developer'],
    companies: [{ name: 'Mock Co', careersUrl: `${site.url}/careers` }],
    allowConsentCheckboxes: true,
    llm: { baseUrl: llmServer.baseUrl, model: 'qwen3:8b', timeoutMs: 10_000 },
    dataDir: path.join(dir, 'data'),
    ...over,
  });

beforeAll(async () => {
  site = await startMockSite();
  llmServer = await startFakeLlm();
  dir = mkdtempSync(path.join(os.tmpdir(), 'agent-test-'));
  writeFileSync(path.join(dir, 'resume.pdf'), '%PDF-1.4\n%%EOF\n');
  cfg = mkCfg();
  llm = new LocalLlm(cfg.llm);
  try {
    (await launchBrowser(true)).close();
  } catch {
    browserOk = false;
  }
});

afterAll(async () => {
  await site.close();
  await llmServer.close();
});

describe('local agent against a fake careers site', () => {
  it('finds only the roles that match and skips senior and unrelated ones', async (t) => {
    if (!browserOk) return t.skip();
    const browser = await launchBrowser(true);
    const ctx = await newContext(browser);
    const jobs = await discoverJobs(ctx, `${site.url}/careers`, cfg, llm);
    await browser.close();
    expect(jobs.map((j) => j.title)).toEqual(['Front-end Engineer - Bengaluru', 'Frontend Developer Intern']);
    expect(jobs.every((j) => !j.skipped)).toBe(true);
  });

  it('fills the form from the profile and the local model, submits, and confirms', async (t) => {
    if (!browserOk) return t.skip();
    const browser = await launchBrowser(true);
    const ctx = await newContext(browser);
    const store = new Store(cfg.dataDir);
    const out = await applyToJob(ctx, { company: 'Mock Co', title: 'Front-end Engineer', url: `${site.url}/jobs/1` }, { mode: 'auto', cfg, llm, store, log: () => undefined });
    await browser.close();
    expect(out.status).toBe('applied');
    const sent = site.submissions.find((s) => s.path === '/jobs/1/apply');
    expect(sent?.body).toMatchObject({ first_name: 'Kamal', last_name: 'Kumar', email: 'kamal@example.com', notice: 'Immediate', auth: 'yes', consent: '1' });
    expect(sent?.body.why).toContain('accessible interfaces');
    expect(sent?.body.resume).toContain('%PDF');
    expect(out.screenshots.length).toBeGreaterThan(0);
  });

  it('stops at a CAPTCHA instead of submitting', async (t) => {
    if (!browserOk) return t.skip();
    const before = site.submissions.length;
    const browser = await launchBrowser(true);
    const ctx = await newContext(browser);
    const out = await applyToJob(ctx, { company: 'Mock Co', title: 'Frontend Developer Intern', url: `${site.url}/jobs/4` }, { mode: 'auto', cfg, llm, store: new Store(cfg.dataDir), log: () => undefined });
    await browser.close();
    expect(out.status).toBe('needs_human');
    expect(out.reason).toMatch(/captcha/i);
    expect(site.submissions.length).toBe(before);
  });

  it('does not tick a required consent box unless you allowed it', async (t) => {
    if (!browserOk) return t.skip();
    const before = site.submissions.length;
    const strict = mkCfg({ allowConsentCheckboxes: false });
    const browser = await launchBrowser(true);
    const ctx = await newContext(browser);
    const out = await applyToJob(ctx, { company: 'Mock Co', title: 'Front-end Engineer', url: `${site.url}/jobs/1` }, { mode: 'auto', cfg: strict, llm, store: new Store(strict.dataDir), log: () => undefined });
    await browser.close();
    expect(out.status).toBe('needs_human');
    expect(out.reason).toMatch(/consent/i);
    expect(site.submissions.length).toBe(before);
  });

  it('dry-run fills the form but never submits', async (t) => {
    if (!browserOk) return t.skip();
    const before = site.submissions.length;
    const browser = await launchBrowser(true);
    const ctx = await newContext(browser);
    const out = await applyToJob(ctx, { company: 'Mock Co', title: 'Front-end Engineer', url: `${site.url}/jobs/1` }, { mode: 'dry-run', cfg, llm, store: new Store(cfg.dataDir), log: () => undefined });
    await browser.close();
    expect(out.status).toBe('dry_run');
    expect(site.submissions.length).toBe(before);
  });

  it('without the local model it cannot answer free-text questions, so it leaves the job for a human', async (t) => {
    if (!browserOk) return t.skip();
    const before = site.submissions.length;
    const browser = await launchBrowser(true);
    const ctx = await newContext(browser);
    const out = await applyToJob(ctx, { company: 'Mock Co', title: 'Front-end Engineer', url: `${site.url}/jobs/1` }, { mode: 'auto', cfg, llm: null, store: new Store(cfg.dataDir), log: () => undefined });
    await browser.close();
    expect(out.status).toBe('needs_human');
    expect(out.reason).toMatch(/no answer for/i);
    expect(site.submissions.length).toBe(before);
  });

  // `pnpm agent` runs through tsx, which instruments functions in a way plain vitest does not. This runs the real command
  // so a regression there (all forms looking empty) is caught here and not on someone's laptop.
  it('works through the real command line, not only when imported by the tests', async (t) => {
    if (!browserOk) return t.skip();
    const before = site.submissions.filter((x) => x.path === '/jobs/1/apply').length;
    const file = path.join(dir, 'cli.config.json');
    writeFileSync(
      file,
      JSON.stringify({
        profile: { fullName: 'Kamal Kumar', email: 'kamal@example.com', phone: '+91 90000 00000', noticePeriod: 'Immediate' },
        resumePath: path.join(dir, 'resume.pdf'),
        targetRoles: ['Frontend Developer'],
        companies: [{ name: 'Mock Co', careersUrl: `${site.url}/careers` }],
        allowConsentCheckboxes: true,
        llm: { baseUrl: llmServer.baseUrl, model: 'qwen3:8b', timeoutMs: 10_000 },
        dataDir: path.join(dir, 'cli-data'),
      }),
    );
    const cwd = path.resolve(__dirname, '..');
    const run = promisify(execFile);
    const { stdout } = await run('npx', ['tsx', 'src/cli.ts', 'run', '--auto', '--headless', '--config', file], { cwd, timeout: 90_000 });
    expect(stdout).toMatch(/-> applied/);
    expect(stdout).toMatch(/a CAPTCHA is on the page/);
    expect(site.submissions.filter((x) => x.path === '/jobs/1/apply').length).toBe(before + 1);
  });
});
