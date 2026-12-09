import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

const text = z.string().trim();

export const ConfigSchema = z.object({
  profile: z.object({
    fullName: text.min(1),
    email: text.min(3),
    phone: text.default(''),
    linkedin: text.default(''),
    github: text.default(''),
    portfolio: text.default(''),
    location: text.default(''),
    noticePeriod: text.default(''),
    expectedCtc: text.default(''),
    /** A few sentences about you. The local model may only use facts written here or in savedAnswers. */
    about: text.default(''),
    /** Question -> answer. Matched by the local model, so wording does not have to be exact. */
    savedAnswers: z.record(z.string(), z.string()).default({}),
  }),
  resumePath: text.min(1),
  targetRoles: z.array(text.min(1)).min(1),
  /** A role whose title contains any of these words is skipped. */
  avoidKeywords: z.array(text.min(1)).default(['senior', 'sr', 'staff', 'principal', 'director', 'vp', 'head of', 'manager', 'lead']),
  companies: z.array(z.object({ name: text.min(1), careersUrl: z.url() })).min(1),
  dailyCap: z.number().int().min(1).max(100).default(10),
  /** review: fill the form, then you check it and submit. auto: submit by itself when everything is filled. */
  submitMode: z.enum(['review', 'auto']).default('review'),
  /** Ticking "I agree to the privacy policy" boxes is off unless you allow it. */
  allowConsentCheckboxes: z.boolean().default(false),
  llm: z
    .object({
      baseUrl: z.string().default('http://localhost:11434/v1'),
      model: z.string().default('qwen3:8b'),
      timeoutMs: z.number().int().min(5_000).default(120_000),
    })
    .default({ baseUrl: 'http://localhost:11434/v1', model: 'qwen3:8b', timeoutMs: 120_000 }),
  dataDir: z.string().default('~/.job-agent'),
});
export type AgentConfig = z.infer<typeof ConfigSchema>;

export function expandHome(p: string): string {
  return p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p;
}

export function parseConfig(raw: unknown): AgentConfig {
  const result = ConfigSchema.safeParse(raw);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new Error(`agent.config.json is not valid:\n${lines.join('\n')}`);
  }
  return { ...result.data, resumePath: expandHome(result.data.resumePath), dataDir: expandHome(result.data.dataDir) };
}

export function loadConfig(file: string): AgentConfig {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    throw new Error(`Cannot read ${file}. Run "pnpm agent init" to create one.`);
  }
  try {
    return parseConfig(JSON.parse(raw));
  } catch (err) {
    if (err instanceof SyntaxError) throw new Error(`${file} is not valid JSON: ${err.message}`);
    throw err;
  }
}

export const EXAMPLE_CONFIG = {
  profile: {
    fullName: 'Your Name',
    email: 'you@example.com',
    phone: '+91 90000 00000',
    linkedin: 'https://www.linkedin.com/in/your-handle',
    github: 'https://github.com/your-handle',
    portfolio: '',
    location: 'Chennai, India',
    noticePeriod: 'Immediate',
    expectedCtc: 'As per company standards',
    about: 'Final-year B.E. student. Built a full-stack job tracker with React, NestJS and PostgreSQL. Comfortable with TypeScript and REST APIs.',
    savedAnswers: {
      'Are you legally authorized to work in India?': 'Yes',
      'Are you willing to relocate?': 'Yes',
      'How did you hear about this job?': 'Company careers page',
    },
  },
  resumePath: '~/Documents/resume.pdf',
  targetRoles: ['Frontend Developer', 'Full Stack Developer', 'Software Engineer'],
  avoidKeywords: ['senior', 'sr', 'staff', 'principal', 'director', 'vp', 'head of', 'manager', 'lead'],
  companies: [{ name: 'Example Co', careersUrl: 'https://example.com/careers' }],
  dailyCap: 10,
  submitMode: 'review',
  allowConsentCheckboxes: false,
  llm: { baseUrl: 'http://localhost:11434/v1', model: 'qwen3:8b', timeoutMs: 120000 },
  dataDir: '~/.job-agent',
} as const;
