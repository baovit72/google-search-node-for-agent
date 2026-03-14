import puppeteer from 'puppeteer-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';
import path from 'path';
import { fileURLToPath } from 'url';

puppeteer.use(StealthPlugin());

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const PROFILE_DIR = path.join(__dirname, '..', 'browser_profile');

// Kept in one place so both searcher and fetcher stay in sync.
export const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

/**
 * Launches a Puppeteer browser with consistent stealth settings.
 *
 * @param {object}  [opts]
 * @param {string}  [opts.proxy]          - Optional proxy URL.
 * @param {boolean} [opts.headless=false] - Run headless (useful for containers/CI).
 */
export async function launchBrowser({ proxy, headless = false } = {}) {
  const args = [
    '--disable-blink-features=AutomationControlled',
    '--disable-infobars',
    '--no-first-run',
    '--no-default-browser-check',
    '--ignore-certificate-errors',
    '--disable-popup-blocking',
    '--window-size=1366,768',
  ];
  if (proxy) args.push(`--proxy-server=${proxy}`);

  return puppeteer.launch({
    headless,
    userDataDir: PROFILE_DIR,
    args,
    defaultViewport: { width: 1366, height: 768 },
  });
}
