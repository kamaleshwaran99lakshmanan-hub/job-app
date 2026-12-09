import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(path.join(root, 'manifest.json'), 'utf8')) as {
  manifest_version: number;
  permissions: string[];
  host_permissions: string[];
  background: { service_worker: string };
  action: { default_popup: string };
  content_scripts: Array<{ matches: string[]; js: string[]; all_frames?: boolean }>;
};

describe('manifest.json', () => {
  it('is Manifest V3 with the minimal permissions', () => {
    expect(manifest.manifest_version).toBe(3);
    expect([...manifest.permissions].sort()).toEqual(['activeTab', 'storage']);
  });

  it('only asks for the local and deployed API and the Greenhouse/Lever hosts', () => {
    expect(manifest.host_permissions).toEqual([
      'http://localhost:3001/*',
      'https://job-app-poef.onrender.com/*',
      'https://boards.greenhouse.io/*',
      'https://job-boards.greenhouse.io/*',
      'https://jobs.lever.co/*',
    ]);
  });

  it('scopes the content script strictly to Greenhouse and Lever', () => {
    expect(manifest.content_scripts).toHaveLength(1);
    expect(manifest.content_scripts[0]!.matches).toEqual(['https://boards.greenhouse.io/*', 'https://job-boards.greenhouse.io/*', 'https://jobs.lever.co/*']);
    expect(manifest.content_scripts[0]!.js).toEqual(['content.js']);
    expect(manifest.content_scripts[0]!.all_frames).toBe(false);
    expect(JSON.stringify(manifest)).not.toMatch(/<all_urls>|\*:\/\/\*\/\*/);
  });

  it('wires the background worker and popup', () => {
    expect(manifest.background.service_worker).toBe('background.js');
    expect(manifest.action.default_popup).toBe('popup.html');
  });
});
