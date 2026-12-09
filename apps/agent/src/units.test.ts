import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { extractJson } from './llm';
import { bestOption, classifyStandard, isAvoided, matchesRole, pickJobs } from './match';
import { Store, normalizeUrl } from './store';

describe('role matching', () => {
  const roles = ['Frontend Developer', 'Full Stack Developer'];
  it('treats engineer/developer and front-end/frontend alike', () => {
    expect(matchesRole('Front-end Engineer - Bengaluru', roles)).toBe('Frontend Developer');
    expect(matchesRole('Full-Stack Software Engineer', roles)).toBe('Full Stack Developer');
  });
  it('rejects unrelated roles', () => {
    expect(matchesRole('Data Analyst', roles)).toBeNull();
    expect(matchesRole('Backend Developer', roles)).toBeNull();
  });
  it('skips seniority words as whole words only', () => {
    expect(isAvoided('Senior Frontend Developer', ['senior', 'lead'])).toBe('senior');
    expect(isAvoided('Frontend Developer (Leadership program intern)', ['lead'])).toBeNull();
  });
});

describe('job links', () => {
  it('ignores navigation, social and other-site links', () => {
    const links = [
      { href: 'https://acme.com/about', text: 'About us' },
      { href: 'https://twitter.com/acme', text: 'Frontend Developer news' },
      { href: 'https://acme.com/jobs/1', text: 'Frontend Developer' },
      { href: 'https://boards.greenhouse.io/acme/jobs/9', text: 'Frontend Developer, Chennai' },
      { href: 'https://unrelated.com/jobs/1', text: 'Frontend Developer' },
    ];
    const found = pickJobs(links, { targetRoles: ['Frontend Developer'], avoidKeywords: [] }, 'https://acme.com/careers');
    expect(found.map((j) => j.url)).toEqual(['https://acme.com/jobs/1', 'https://boards.greenhouse.io/acme/jobs/9']);
  });
});

describe('form field matching', () => {
  it('maps common labels to profile fields and never password/OTP', () => {
    expect(classifyStandard('Email *', 'text', '')).toBe('email');
    expect(classifyStandard('Mobile number', 'text', '')).toBe('phone');
    expect(classifyStandard('Current CTC', 'text', '')).toBe('expected_ctc');
    expect(classifyStandard('Why do you want to work here?', 'text', '')).toBeNull();
  });
  it('picks dropdown options without guessing between several', () => {
    expect(bestOption(['Yes', 'No'], 'yes')).toBe('Yes');
    expect(bestOption(['India', 'Indonesia'], 'Ind')).toBeNull();
  });
});

describe('model output and storage', () => {
  it('extracts JSON from fenced or <think> wrapped replies', () => {
    expect(extractJson('<think>hmm {"a":0}</think>```json\n{"answers":[{"id":1,"answer":"x}"}]}\n```')).toEqual({ answers: [{ id: 1, answer: 'x}' }] });
    expect(extractJson('no json here')).toBeNull();
  });
  it('treats tracking parameters as the same job and counts only sent applications today', () => {
    expect(normalizeUrl('https://a.com/jobs/1/?utm_source=x#top')).toBe(normalizeUrl('https://a.com/jobs/1'));
    const store = new Store(mkdtempSync(path.join(os.tmpdir(), 'agent-store-')));
    const base = { company: 'A', companyDomain: 'a.com', role: 'R', mode: 'auto' as const, screenshots: [] };
    store.upsert({ ...base, url: 'https://a.com/jobs/1', status: 'applied', appliedAt: new Date().toISOString() });
    store.upsert({ ...base, url: 'https://a.com/jobs/2', status: 'needs_human' });
    store.upsert({ ...base, url: 'https://a.com/jobs/1?utm_source=y', status: 'applied', appliedAt: new Date().toISOString() });
    expect(store.list()).toHaveLength(2);
    expect(store.countToday()).toBe(1);
  });
});
