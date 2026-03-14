import { createCursor } from 'ghost-cursor';
import { launchBrowser, USER_AGENT } from './browser.js';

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

const GATE_SELECTORS = [
  ...CAPTCHA_SELECTORS,
  'form[action*="consent.google"]',
  '#L2AGLb',
  'button[aria-label*="Accept"]',
];

async function isBlockedByGoogle(page) {
  for (const sel of GATE_SELECTORS) {
    if (await page.$(sel)) return { blocked: true, sel };
  }
  return { blocked: false };
}

async function handleConsentForm(page, cursor) {
  const btn = await page.$('#L2AGLb') ?? await page.$('button[aria-label*="Accept"]');
  if (!btn) return false;
  // Try the primary selector first; fall back silently.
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

/**
 * Extracts organic results from the current SERP page.
 * Anchors to <h3> (stable across Google redesigns) and walks the DOM outward.
 * Returns up to 10 results. Does NOT deduplicate — the caller owns that.
 */
async function extractResults(page) {
  return page.evaluate(() => {
    const results = [];

    const h3List = [
      ...document.querySelectorAll('#rso h3'),
      ...document.querySelectorAll('#search h3'),
    ];

    for (const h3 of h3List) {
      // ── Ad detection: walk ancestors for ad markers ──────────────────────
      let node = h3.parentElement;
      let isAd = false;
      while (node && node.id !== 'rso' && node.id !== 'search') {
        if (node.hasAttribute('data-text-ad') || node.classList.contains('ads-visurl')) {
          isAd = true;
          break;
        }
        node = node.parentElement;
      }
      if (isAd) continue;

      // ── Title ────────────────────────────────────────────────────────────
      const title = h3.innerText?.trim();
      if (!title) continue;

      // ── URL ──────────────────────────────────────────────────────────────
      const anchor =
        h3.closest('a[href]') ??
        h3.parentElement?.closest('a[href]') ??
        h3.parentElement?.querySelector('a[href]');

      const rawUrl = anchor?.href;
      if (!rawUrl?.startsWith('http')) continue;
      // Filter out in-SERP navigation links (but allow external URLs that
      // happen to mention google.com as a query parameter, etc.)
      try {
        const parsed = new URL(rawUrl);
        if (parsed.hostname.endsWith('google.com') && parsed.pathname.startsWith('/search')) continue;
      } catch {
        continue;
      }

      // Unwrap Google redirect URLs (/url?q=...)
      let resolvedUrl = rawUrl;
      try {
        const p = new URL(rawUrl);
        if (p.pathname === '/url') resolvedUrl = p.searchParams.get('q') ?? rawUrl;
      } catch { /* keep rawUrl */ }

      // ── Snippet ──────────────────────────────────────────────────────────
      const block =
        h3.closest('[data-hveid]') ??
        h3.closest('div.g') ??
        h3.parentElement?.parentElement?.parentElement;

      let snippet = null;
      if (block) {
        const snippetEl =
          block.querySelector('[data-sncf="1"]') ??
          block.querySelector('[data-sncf]') ??
          block.querySelector('.VwiC3b') ??
          block.querySelector('.s3v9rd') ??
          block.querySelector('div[style*="-webkit-line-clamp"]') ??
          block.querySelector('span[style*="-webkit-line-clamp"]');

        if (snippetEl) {
          snippet = snippetEl.innerText?.trim() || null;
        } else {
          // Heuristic: longest text block that isn't a heading or link.
          const candidates = [...block.querySelectorAll('span, div')].filter((el) => {
            const t = el.innerText?.trim();
            return t && t.length > 40 && !el.querySelector('h3') && !el.querySelector('a');
          });
          candidates.sort((a, b) => b.innerText.length - a.innerText.length);
          snippet = candidates[0]?.innerText?.trim() ?? null;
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

  // Register the navigation listener BEFORE the click to avoid the race where
  // navigation fires before waitForNavigation starts listening.
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30_000 }),
    cursor.click(nextSelector),
  ]);

  return true;
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * @param {object}   opts
 * @param {string}   opts.query
 * @param {number}  [opts.pages=1]       Pages to crawl (clamped to 10).
 * @param {string}  [opts.proxy]
 * @param {boolean} [opts.headless=false]
 * @param {Function}[opts.onLog]
 * @param {Function}[opts.onCaptcha]
 *
 * @returns {Promise<Array<{page:number, title:string, url:string, snippet:string|null}>>}
 */
export async function search({
  query,
  pages = 1,
  proxy,
  headless = false,
  onLog,
  onCaptcha,
} = {}) {
  const log = (msg) => onLog?.(msg);
  const totalPages = Math.min(pages, MAX_PAGES);

  let browser;
  try {
    browser = await launchBrowser({ proxy, headless });
    const page = await browser.newPage();
    await page.setUserAgent(USER_AGENT);
    const cursor = createCursor(page);

    // ── Navigate ─────────────────────────────────────────────────────────
    log('Navigating to Google...');
    await page.goto('https://www.google.com', {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    }).catch((err) => { throw new Error(`Failed to load Google: ${err.message}`); });

    // ── Landing page gate ────────────────────────────────────────────────
    if ((await isBlockedByGoogle(page)).blocked) {
      if (!await handleConsentForm(page, cursor)) {
        await waitForCaptchaSolution(page, onCaptcha);
      }
    }

    await randomMouseWander(cursor, page, randomInt(2, 5));

    // ── Type query ───────────────────────────────────────────────────────
    const inputSel = 'textarea[name="q"], input[name="q"]';
    await page.waitForSelector(inputSel, { timeout: 10_000 })
      .catch(() => { throw new Error('Search input not found on Google homepage.'); });

    await cursor.click(inputSel);
    await randomDelay(300, 700);
    log(`Typing query: "${query}"`);
    await humanType(page, query);
    await randomDelay(400, 900);
    await page.keyboard.press('Enter');

    await page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30_000 })
      .catch((err) => { throw new Error(`SERP did not load after search: ${err.message}`); });

    // ── Post-search gate ─────────────────────────────────────────────────
    if ((await isBlockedByGoogle(page)).blocked) {
      if (!await handleConsentForm(page, cursor)) {
        await waitForCaptchaSolution(page, onCaptcha);
        // If CAPTCHA resolution left us off the results page, re-navigate.
        if (!page.url().includes('/search?')) {
          await page.goto(
            `https://www.google.com/search?q=${encodeURIComponent(query)}`,
            { waitUntil: 'domcontentloaded', timeout: 30_000 }
          );
        }
      }
    }

    // ── Paginate ─────────────────────────────────────────────────────────
    const allResults = [];
    // Global deduplication across all pages.
    const seenUrls = new Set();

    for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
      log(`Extracting page ${pageNum} of ${totalPages}...`);

      await page.waitForSelector('#search, #rso', { timeout: 15_000 })
        .catch(() => { throw new Error(`Results container not found on page ${pageNum}.`); });

      const scrollPx = randomInt(300, 600);
      await page.evaluate((px) => window.scrollBy({ top: px, behavior: 'smooth' }), scrollPx);
      await randomDelay(600, 1200);

      const pageResults = await extractResults(page);

      for (const r of pageResults) {
        if (!seenUrls.has(r.url)) {
          seenUrls.add(r.url);
          allResults.push({ page: pageNum, ...r });
        }
      }

      if (pageNum < totalPages) {
        await randomDelay(2000, 5000);
        const advanced = await navigateToNextPage(page, cursor);
        if (!advanced) { log('No further pages available.'); break; }

        if ((await isBlockedByGoogle(page)).blocked) {
          if (!await handleConsentForm(page, cursor)) {
            await waitForCaptchaSolution(page, onCaptcha);
          }
        }
      }
    }

    return allResults;
  } finally {
    // Suppress errors from closing an already-crashed browser.
    await browser?.close().catch(() => {});
  }
}
