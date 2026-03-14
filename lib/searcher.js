import puppeteer from 'puppeteer-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';
import { createCursor } from 'ghost-cursor';
import path from 'path';
import { fileURLToPath } from 'url';
import { writeFileSync } from 'fs';

puppeteer.use(StealthPlugin());

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROFILE_DIR = path.join(__dirname, '..', 'browser_profile');
const MAX_PAGES = 10;

// ─── Utilities ────────────────────────────────────────────────────────────────

const randomInt = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const randomDelay = (minMs, maxMs) =>
  new Promise((resolve) => setTimeout(resolve, randomInt(minMs, maxMs)));

async function humanType(page, text, minDelay = 50, maxDelay = 150) {
  for (const char of text) {
    await page.keyboard.type(char);
    await randomDelay(minDelay, maxDelay);
  }
}

async function randomMouseWander(cursor, page, steps = 3) {
  const { width, height } = await page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  for (let i = 0; i < steps; i++) {
    await cursor.moveTo({ x: randomInt(100, width - 100), y: randomInt(100, height - 100) });
    await randomDelay(200, 600);
  }
}

// ─── CAPTCHA / Consent ────────────────────────────────────────────────────────

const CAPTCHA_SELECTORS = [
  'iframe[src*="recaptcha"]',
  '#captcha-form',
  'form[action*="sorry"]',
];

async function isBlockedByGoogle(page) {
  const all = [
    ...CAPTCHA_SELECTORS,
    'form[action*="consent.google"]',
    '#L2AGLb',
    'button[aria-label*="Accept"]',
  ];
  for (const sel of all) {
    if (await page.$(sel)) return { blocked: true, sel };
  }
  return { blocked: false };
}

async function handleConsentForm(page, cursor) {
  const btn = await page.$('#L2AGLb') || await page.$('button[aria-label*="Accept"]');
  if (!btn) return false;
  await cursor.click('#L2AGLb').catch(() =>
    cursor.click('button[aria-label*="Accept"]').catch(() => {})
  );
  await page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 10_000 }).catch(() => {});
  return true;
}

async function waitForCaptchaSolution(page, onCaptcha) {
  onCaptcha?.();
  await page.waitForFunction(
    (sels) => sels.every((s) => !document.querySelector(s)),
    { polling: 1000, timeout: 300_000 },
    CAPTCHA_SELECTORS
  );
  await randomDelay(1000, 2000);
}

// ─── Extraction ───────────────────────────────────────────────────────────────

async function extractResults(page) {
  return page.evaluate(() => {
    const results = [];
    const seenUrls = new Set();
    const h3List = [
      ...document.querySelectorAll('#rso h3'),
      ...document.querySelectorAll('#search h3'),
    ];

    for (const h3 of h3List) {
      let cursor = h3.parentElement;
      let isAd = false;
      while (cursor && cursor.id !== 'rso' && cursor.id !== 'search') {
        if (
          cursor.hasAttribute('data-text-ad') ||
          cursor.classList.contains('ads-visurl') ||
          cursor.querySelector?.('.ads-visurl')
        ) { isAd = true; break; }
        cursor = cursor.parentElement;
      }
      if (isAd) continue;

      const title = h3.innerText?.trim();
      if (!title) continue;

      const anchor =
        h3.closest('a[href]') ||
        h3.parentElement?.closest('a[href]') ||
        h3.parentElement?.querySelector('a[href]');
      const url = anchor?.href;
      if (!url || !url.startsWith('http') || url.includes('google.com/search')) continue;

      let resolvedUrl = url;
      try {
        const p = new URL(url);
        if (p.pathname === '/url') resolvedUrl = p.searchParams.get('q') || url;
      } catch (_) {}

      if (seenUrls.has(resolvedUrl)) continue;
      seenUrls.add(resolvedUrl);

      const block =
        h3.closest('[data-hveid]') ||
        h3.closest('div.g') ||
        h3.parentElement?.parentElement?.parentElement;

      let snippet = null;
      if (block) {
        const el =
          block.querySelector('[data-sncf="1"]') ||
          block.querySelector('[data-sncf]') ||
          block.querySelector('.VwiC3b') ||
          block.querySelector('.s3v9rd') ||
          block.querySelector('div[style*="-webkit-line-clamp"]') ||
          block.querySelector('span[style*="-webkit-line-clamp"]');
        if (el) {
          snippet = el.innerText?.trim() || null;
        } else {
          const candidates = [...block.querySelectorAll('span, div')].filter((e) => {
            const t = e.innerText?.trim();
            return t && t.length > 40 && !e.querySelector('h3') && !e.querySelector('a');
          });
          candidates.sort((a, b) => b.innerText.length - a.innerText.length);
          snippet = candidates[0]?.innerText?.trim() || null;
        }
      }

      results.push({ title, url: resolvedUrl, snippet });
      if (results.length >= 10) break;
    }
    return results;
  });
}

// ─── Pagination ───────────────────────────────────────────────────────────────

async function navigateToNextPage(page, cursor) {
  await page.evaluate(() =>
    window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' })
  );
  await randomDelay(800, 1400);

  const NEXT_SELECTORS = [
    '#pnnext',
    'a[aria-label="Next page"]',
    'a[aria-label="Next"]',
    'td#nav a:last-of-type',
  ];

  let nextSelector = null;
  for (const sel of NEXT_SELECTORS) {
    if (await page.$(sel)) { nextSelector = sel; break; }
  }

  if (!nextSelector) return false;

  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30_000 }),
    cursor.click(nextSelector),
  ]);
  return true;
}

// ─── Debug ────────────────────────────────────────────────────────────────────

async function debugDump(page) {
  writeFileSync('debug-serp.html', await page.content(), 'utf8');
  const rsoText = await page.evaluate(() => {
    const el = document.querySelector('#rso') || document.querySelector('#search');
    return el ? el.innerText.slice(0, 3000) : '(#rso not found)';
  });
  const h3s = await page.evaluate(() =>
    [...document.querySelectorAll('#rso h3, #search h3')].map((e) => e.innerText?.trim())
  );
  return { rsoText, h3s };
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Performs a Google search and returns organic results.
 *
 * @param {object} opts
 * @param {string}   opts.query        - Search query.
 * @param {number}  [opts.pages=1]     - Number of SERP pages to crawl (max 10).
 * @param {string}  [opts.proxy]       - Optional proxy URL.
 * @param {boolean} [opts.debug=false] - Dump page HTML to debug-serp.html.
 * @param {Function}[opts.onLog]       - Callback for progress messages (string).
 * @param {Function}[opts.onCaptcha]   - Callback invoked when a CAPTCHA is detected.
 *
 * @returns {Promise<Array<{page:number, title:string, url:string, snippet:string|null}>>}
 */
export async function search({ query, pages = 1, proxy, debug = false, onLog, onCaptcha } = {}) {
  const log = (msg) => onLog?.(msg);
  const totalPages = Math.min(pages, MAX_PAGES);

  const launchArgs = [
    '--disable-blink-features=AutomationControlled',
    '--disable-infobars',
    '--no-first-run',
    '--no-default-browser-check',
    '--ignore-certificate-errors',
    '--disable-popup-blocking',
    '--window-size=1366,768',
  ];
  if (proxy) launchArgs.push(`--proxy-server=${proxy}`);

  let browser;
  try {
    browser = await puppeteer.launch({
      headless: false,
      userDataDir: PROFILE_DIR,
      args: launchArgs,
      defaultViewport: { width: 1366, height: 768 },
    });

    const page = await browser.newPage();
    await page.setUserAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
    );

    const cursor = createCursor(page);

    log('Navigating to Google...');
    await page.goto('https://www.google.com', { waitUntil: 'domcontentloaded', timeout: 30_000 });

    const landingCheck = await isBlockedByGoogle(page);
    if (landingCheck.blocked) {
      const handled = await handleConsentForm(page, cursor);
      if (!handled) await waitForCaptchaSolution(page, onCaptcha);
    }

    await randomMouseWander(cursor, page, randomInt(2, 5));

    const inputSel = 'textarea[name="q"], input[name="q"]';
    await page.waitForSelector(inputSel, { timeout: 10_000 });
    await cursor.click(inputSel);
    await randomDelay(300, 700);

    log(`Typing query: "${query}"`);
    await humanType(page, query, 50, 150);
    await randomDelay(400, 900);
    await page.keyboard.press('Enter');
    await page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30_000 });

    const serpCheck = await isBlockedByGoogle(page);
    if (serpCheck.blocked) {
      const handled = await handleConsentForm(page, cursor);
      if (!handled) {
        await waitForCaptchaSolution(page, onCaptcha);
        if (!page.url().includes('q=')) {
          await page.goto(
            `https://www.google.com/search?q=${encodeURIComponent(query)}`,
            { waitUntil: 'domcontentloaded', timeout: 30_000 }
          );
        }
      }
    }

    const allResults = [];

    for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
      log(`Extracting page ${pageNum} of ${totalPages}...`);

      await page.waitForSelector('#search, #rso', { timeout: 15_000 });
      const scrollPx = randomInt(300, 600);
      await page.evaluate((px) => window.scrollBy({ top: px, behavior: 'smooth' }), scrollPx);
      await randomDelay(600, 1200);

      if (debug) {
        const { rsoText, h3s } = await debugDump(page);
        log(`[debug] #rso preview:\n${rsoText}`);
        log(`[debug] h3 elements found: ${JSON.stringify(h3s)}`);
      }

      const pageResults = await extractResults(page);
      for (const r of pageResults) allResults.push({ page: pageNum, ...r });

      if (pageNum < totalPages) {
        await randomDelay(2000, 5000);
        const advanced = await navigateToNextPage(page, cursor);
        if (!advanced) break;

        const check = await isBlockedByGoogle(page);
        if (check.blocked) {
          const handled = await handleConsentForm(page, cursor);
          if (!handled) await waitForCaptchaSolution(page, onCaptcha);
        }
      }
    }

    return allResults;
  } finally {
    await browser?.close();
  }
}
