#!/usr/bin/env node
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { applyToJob } from './apply';
import { launchBrowser, newContext } from './browser';
import { EXAMPLE_CONFIG, loadConfig, type AgentConfig } from './config';
import { discoverJobs } from './discover';
import { LocalLlm } from './llm';
import { Store, type AppRecord } from './store';

const HELP = `Local job application agent. Runs on this computer only.

  pnpm agent init                 create agent.config.json to edit
  pnpm agent check                check the browser, the local model and your resume
  pnpm agent run [options]        find matching jobs on each careers page and apply
  pnpm agent list [--csv]         show everything it has applied to, and what needs you

run options
  --review       fill the form, you check and submit it (default, from your config)
  --auto         submit by itself when every required field is filled
  --dry-run      fill the first page of each form and stop, nothing is submitted
  --company X    only this company (name from your config)
  --max N        at most N applications this run (also limited by dailyCap)
  --headless     hide the browser window (auto mode only)
  --config FILE  config file (default: agent.config.json)
`;

function flags(argv: string[]): { cmd: string; has: (f: string) => boolean; value: (f: string) => string | undefined } {
  const [cmd = 'help', ...rest] = argv;
  return {
    cmd,
    has: (f) => rest.includes(f),
    value: (f) => {
      const i = rest.indexOf(f);
      return i >= 0 ? rest[i + 1] : undefined;
    },
  };
}

const log = (m: string): void => console.log(m);

function table(rows: AppRecord[]): string {
  if (rows.length === 0) return 'Nothing yet. Run "pnpm agent run".';
  const icon: Record<string, string> = { applied: 'APPLIED    ', unconfirmed: 'UNCONFIRMED', needs_human: 'NEEDS YOU  ', skipped: 'skipped    ', failed: 'failed     ', dry_run: 'dry run    ' };
  return rows
    .map((r) => `${icon[r.status] ?? r.status}  ${r.updatedAt.slice(0, 16).replace('T', ' ')}  ${r.company} | ${r.role}${r.reason ? `\n             ${r.reason}` : ''}\n             ${r.url}`)
    .join('\n');
}

function csv(rows: AppRecord[]): string {
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
  return ['status,when,company,role,url,reason', ...rows.map((r) => [r.status, r.updatedAt, q(r.company), q(r.role), q(r.url), q(r.reason ?? '')].join(','))].join('\n');
}

async function check(cfg: AgentConfig): Promise<number> {
  let bad = 0;
  const say = (ok: boolean, msg: string) => {
    log(`${ok ? 'ok     ' : 'PROBLEM'}  ${msg}`);
    if (!ok) bad++;
  };
  say(existsSync(cfg.resumePath), `resume file: ${cfg.resumePath}`);
  const problem = await new LocalLlm(cfg.llm).problem();
  say(!problem, problem ?? `local model "${cfg.llm.model}" is ready`);
  try {
    const b = await launchBrowser(true);
    await b.close();
    say(true, 'browser can start');
  } catch (e) {
    say(false, (e as Error).message);
  }
  return bad;
}

async function run(cfg: AgentConfig, f: ReturnType<typeof flags>): Promise<void> {
  const mode: 'auto' | 'review' | 'dry-run' = f.has('--dry-run') ? 'dry-run' : f.has('--auto') ? 'auto' : f.has('--review') ? 'review' : cfg.submitMode;
  const store = new Store(cfg.dataDir);
  const maxThisRun = Number(f.value('--max') ?? Infinity);
  const only = f.value('--company')?.toLowerCase();
  const companies = cfg.companies.filter((c) => !only || c.name.toLowerCase() === only);
  if (companies.length === 0) throw new Error(`No company named "${f.value('--company')}" in your config.`);

  const llm = new LocalLlm(cfg.llm);
  const llmProblem = await llm.problem();
  if (llmProblem) log(`Warning: ${llmProblem}\n         Without the model, only standard fields (name, email, phone, links) are filled.\n`);
  if (!existsSync(cfg.resumePath)) log(`Warning: resume not found at ${cfg.resumePath}\n`);

  const browser = await launchBrowser(f.has('--headless') && mode === 'auto');
  const ctx = await newContext(browser);
  let done = 0;
  try {
    for (const company of companies) {
      log(`\n${company.name}  ${company.careersUrl}`);
      let jobs;
      try {
        jobs = await discoverJobs(ctx, company.careersUrl, cfg, llmProblem ? null : llm);
      } catch (e) {
        log(`  could not read the careers page: ${(e as Error).message.split('\n')[0]}`);
        continue;
      }
      if (jobs.length === 0) log('  no roles matching your targetRoles were found on this page');
      for (const job of jobs) {
        const host = new URL(job.url).host;
        const base = { company: company.name, companyDomain: host, role: job.title, url: job.url, mode, screenshots: [] as string[] };
        if (job.skipped) {
          log(`  skip      ${job.title}  (${job.skipped})`);
          continue;
        }
        const known = store.get(job.url);
        if (known && ['applied', 'unconfirmed', 'skipped'].includes(known.status)) {
          log(`  already   ${job.title}  (${known.status})`);
          continue;
        }
        if (mode !== 'dry-run' && (store.countToday() >= cfg.dailyCap || done >= maxThisRun)) {
          log(`  limit reached (dailyCap ${cfg.dailyCap}, applied today ${store.countToday()}). Stopping.`);
          return;
        }
        log(`  applying  ${job.title}`);
        const out = await applyToJob(ctx, { company: company.name, title: job.title, url: job.url }, { mode, cfg, llm: llmProblem ? null : llm, store, log, pauseForLook: mode === 'dry-run' && Boolean(process.stdin.isTTY) });
        const sent = out.status === 'applied' || out.status === 'unconfirmed';
        store.upsert({ ...base, status: out.status, reason: out.reason, screenshots: out.screenshots, appliedAt: sent ? new Date().toISOString() : undefined });
        log(`    -> ${out.status}${out.reason ? `: ${out.reason}` : ''}`);
        const lastShot = out.screenshots[out.screenshots.length - 1];
        if (lastShot) log(`       screenshot: ${lastShot}`);
        if (sent) done++;
        await new Promise((r) => setTimeout(r, 1500 + Math.random() * 1500));
      }
    }
  } finally {
    await browser.close();
  }
  log(`\nDone. ${done} application(s) sent this run. See them with: pnpm agent list`);
}

async function main(): Promise<void> {
  const f = flags(process.argv.slice(2));
  const configFile = path.resolve(f.value('--config') ?? 'agent.config.json');
  switch (f.cmd) {
    case 'init': {
      if (existsSync(configFile)) throw new Error(`${configFile} already exists. Edit it instead.`);
      writeFileSync(configFile, `${JSON.stringify(EXAMPLE_CONFIG, null, 2)}\n`);
      log(`Created ${configFile}. Fill in your details, then run: pnpm agent check`);
      return;
    }
    case 'check': {
      const bad = await check(loadConfig(configFile));
      process.exitCode = bad ? 1 : 0;
      return;
    }
    case 'run':
      return run(loadConfig(configFile), f);
    case 'list': {
      const cfg = loadConfig(configFile);
      const rows = new Store(cfg.dataDir).list();
      log(f.has('--csv') ? csv(rows) : table(rows));
      return;
    }
    default:
      log(HELP);
  }
}

main().catch((e: Error) => {
  console.error(`\n${e.message}`);
  process.exitCode = 1;
});
