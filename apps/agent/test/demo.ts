import { startMockSite } from './mock-site';

/** A practice careers site on your own computer. Nothing here is real, so nothing you "apply" to goes anywhere. */
const site = await startMockSite(4010, (path, body) => {
  console.log(`\n>>> The practice site received an application at ${path}:`);
  for (const [k, v] of Object.entries(body)) console.log(`    ${k.padEnd(11)} ${v.length > 70 ? `${v.slice(0, 70)}...` : v}`);
});
console.log(`Practice careers page: ${site.url}/careers`);
console.log('Leave this window open. Press Ctrl+C to stop.');
