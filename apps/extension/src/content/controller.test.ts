import { describe, expect, it, vi } from 'vitest';
import { bytesToBase64 } from '../shared/base64';
import type { PrefillBundle } from '../shared/messages';
import { GREENHOUSE_HTML, GREENHOUSE_URL, LEVER_HTML, LEVER_URL } from '../test/fixtures';
import type { BackgroundClient } from './bridge';
import { PageController } from './controller';

const bundle: PrefillBundle = {
  prefill: {
    job: { id: 'job_9', title: 'Backend Engineer', location: '', url: GREENHOUSE_URL, companyId: 'c', companyName: 'Acme', atsType: 'GREENHOUSE' },
    profile: { email: 'a@b.co', savedAnswers: { first_name: 'Alice' }, resume: null },
  },
  resume: { filename: 'cv.pdf', versionId: 'v7', base64: bytesToBase64(new TextEncoder().encode('%PDF-1.4')) },
};

function client(over: Partial<BackgroundClient> = {}): BackgroundClient & { events: unknown[] } {
  const events: unknown[] = [];
  return {
    events,
    getPrefill: vi.fn(async () => bundle),
    draftAnswer: vi.fn(async () => ({ answer: 'x', source: 'LLM' as const })),
    sendEvent: vi.fn(async (e: unknown) => { events.push(e); return {}; }),
    ...over,
  } as BackgroundClient & { events: unknown[] };
}

/** A page document plus its URL (jsdom documents cannot be re-pointed, so the controller reads the URL from here). */
function pageAt(url: string, html: string): { doc: Document; url: string } {
  const doc = document.implementation.createHTMLDocument('page');
  doc.body.innerHTML = html;
  return { doc, url };
}
const controllerFor = (page: { doc: Document; url: string }, c: BackgroundClient) => new PageController(page.doc, c, () => page.url);

describe('PageController', () => {
  it('emits OPENED once on an ATS page, with the ATS type', async () => {
    const c = client();
    const page = controllerFor(pageAt(GREENHOUSE_URL, GREENHOUSE_HTML), c);
    await page.reportOpened();
    await page.reportOpened();
    expect(c.events).toEqual([{ event: 'OPENED', url: GREENHOUSE_URL, atsType: 'GREENHOUSE' }]);
  });

  it('stays silent on non-ATS pages and when the user is not signed in', async () => {
    const c = client();
    await controllerFor(pageAt('https://example.com/', '<p>hi</p>'), c).reportOpened();
    expect(c.events).toEqual([]);
    const failing = client({ sendEvent: vi.fn().mockRejectedValue(new Error('no token')) });
    await expect(controllerFor(pageAt(LEVER_URL, LEVER_HTML), failing).reportOpened()).resolves.toBeUndefined();
  });

  it('PREFILLED is reported after a prefill, naming the fields (not values), the job and the resume version', async () => {
    const c = client();
    const page = pageAt(GREENHOUSE_URL, GREENHOUSE_HTML);
    const report = await controllerFor(page, c).prefill();
    expect(report.filled).toContain('first_name');
    expect(c.events).toHaveLength(1);
    expect(c.events[0]).toMatchObject({ event: 'PREFILLED', url: GREENHOUSE_URL, atsType: 'GREENHOUSE', jobId: 'job_9', resumeVersion: 'v7' });
    const names = (c.events[0] as { filledFields: string[] }).filledFields;
    expect(names).toEqual(expect.arrayContaining(['first_name', 'email', 'resume']));
    expect(JSON.stringify(c.events[0])).not.toContain('Alice');
  });

  it('reports nothing when nothing was filled, and refuses non-ATS pages', async () => {
    const c = client();
    await controllerFor(pageAt(GREENHOUSE_URL, '<div>no form</div>'), c).prefill();
    expect(c.events).toEqual([]);
    await expect(controllerFor(pageAt('https://example.com/', ''), client()).prefill()).rejects.toThrow(/not a Greenhouse or Lever/);
  });

  it('a failed prefill fetch surfaces as an error and changes nothing on the page', async () => {
    const c = client({ getPrefill: vi.fn().mockRejectedValue(new Error('The extension token is invalid or expired.')) });
    const page = pageAt(GREENHOUSE_URL, GREENHOUSE_HTML);
    await expect(controllerFor(page, c).prefill()).rejects.toThrow(/token/);
    expect((page.doc.querySelector('#first_name') as HTMLInputElement).value).toBe('');
    expect(c.events).toEqual([]);
  });
});
