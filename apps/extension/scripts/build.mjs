// Bundles the three extension entry points and copies the static files into dist/, then verifies the result.
import { build } from 'esbuild';
import { copyFile, mkdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });

await build({
  entryPoints: { background: 'src/background/index.ts', content: 'src/content/index.ts', popup: 'src/popup/index.ts' },
  outdir: dist,
  absWorkingDir: root,
  bundle: true,
  format: 'iife', // content scripts cannot be ES modules
  platform: 'browser',
  target: 'chrome114',
  // Bundle the shared package from source with tree-shaking, so the content script (which only needs the URL
  // parser) does not drag in every schema and zod.
  alias: { '@job-assistant/shared': path.resolve(root, '../../packages/shared/src/index.ts') },
  minify: true,
  legalComments: 'none',
  sourcemap: false,
  logLevel: 'warning',
});
await copyFile(path.join(root, 'manifest.json'), path.join(dist, 'manifest.json'));
await copyFile(path.join(root, 'popup.html'), path.join(dist, 'popup.html'));

// ---- verify dist/manifest.json ----
const manifest = JSON.parse(await readFile(path.join(dist, 'manifest.json'), 'utf8'));
const problems = [];
const need = (cond, msg) => cond || problems.push(msg);
need(manifest.manifest_version === 3, 'manifest_version must be 3');
need(JSON.stringify([...manifest.permissions].sort()) === JSON.stringify(['activeTab', 'storage']), 'permissions must be exactly storage + activeTab');
const hosts = manifest.host_permissions ?? [];
need(!hosts.some((h) => h === '<all_urls>' || h === '*://*/*' || h === 'https://*/*' || h === 'http://*/*'), 'host_permissions must not be broad');
const atsHosts = ['https://boards.greenhouse.io/*', 'https://job-boards.greenhouse.io/*', 'https://jobs.lever.co/*'];
for (const h of atsHosts) need(hosts.includes(h), `host_permissions missing ${h}`);
need(hosts.includes('http://localhost:3001/*'), 'host_permissions missing http://localhost:3001/*');
const scripts = manifest.content_scripts ?? [];
need(scripts.length === 1 && JSON.stringify(scripts[0].matches) === JSON.stringify(atsHosts), 'content script must match only Greenhouse and Lever');
const files = [manifest.background?.service_worker, manifest.action?.default_popup, ...scripts.flatMap((s) => s.js ?? [])];
for (const f of files) {
  try {
    need((await stat(path.join(dist, f))).size > 0, `${f} is empty`);
  } catch {
    problems.push(`manifest references missing file ${f}`);
  }
}
if (problems.length > 0) {
  console.error(`Extension build verification failed:\n - ${problems.join('\n - ')}`);
  process.exit(1);
}
console.log(`Extension built and verified: ${path.relative(process.cwd(), dist) || 'dist'}/manifest.json`);
