import { chromium, type Browser, type BrowserContext } from 'playwright';

/**
 * Uses the Google Chrome already on this Mac, so nothing has to be downloaded. AGENT_BROWSER_PATH points to
 * another Chromium build; otherwise Playwright's own Chromium is used if Chrome is missing.
 */
export async function launchBrowser(headless: boolean): Promise<Browser> {
  const executablePath = process.env.AGENT_BROWSER_PATH;
  // Keep pages running even when their window is covered by another window.
  const args = ['--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-background-timer-throttling'];
  if (executablePath) return chromium.launch({ headless, executablePath, args });
  try {
    return await chromium.launch({ headless, channel: 'chrome', args });
  } catch {
    try {
      return await chromium.launch({ headless, args });
    } catch {
      throw new Error('No browser found. Install Google Chrome, or run: npx playwright install chromium');
    }
  }
}

/**
 * Every context goes through here. tsx (the runner behind `pnpm agent`) wraps named functions in a helper called
 * __name, and that helper does not exist inside web pages, so any code we send into a page would throw.
 * Defining it as a no-op in each page keeps both tsx and the tests working.
 */
export async function newContext(browser: Browser): Promise<BrowserContext> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript('window.__name = window.__name || function (f) { return f; };');
  return ctx;
}
