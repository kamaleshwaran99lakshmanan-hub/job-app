import { chromium, type Browser } from 'playwright';

/**
 * Uses the Google Chrome already on this Mac, so nothing has to be downloaded. AGENT_BROWSER_PATH points to
 * another Chromium build; otherwise Playwright's own Chromium is used if Chrome is missing.
 */
export async function launchBrowser(headless: boolean): Promise<Browser> {
  const executablePath = process.env.AGENT_BROWSER_PATH;
  if (executablePath) return chromium.launch({ headless, executablePath });
  try {
    return await chromium.launch({ headless, channel: 'chrome' });
  } catch {
    try {
      return await chromium.launch({ headless });
    } catch {
      throw new Error('No browser found. Install Google Chrome, or run: npx playwright install chromium');
    }
  }
}
