import puppeteer from 'puppeteer-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';
import { createCursor } from 'ghost-cursor';
import path from 'path';
import { fileURLToPath } from 'url';
import { writeFileSync } from 'fs';

puppeteer.use(StealthPlugin());

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROFILE_DIR = path.join(__dirname, '..', 'browser_profile');

const randomInt = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const randomDelay = (minMs, maxMs) =>
  new Promise((resolve) => setTimeout(resolve, randomInt(minMs, maxMs)));

// ─── Scroll helpers ───────────────────────────────────────────────────────────

/**
 * Slowly scrolls the full page height in increments to trigger lazy-loaded
 * images, infinite scroll sections, and JS-rendered content blocks.
 */
async function scrollPageFully(page) {
  await page.evaluate(async () => {
    await new Promise((resolve) => {
      const distance = 300;
      const delay = 120;
      const timer = setInterval(() => {
        window.scrollBy(0, distance);
        if (window.scrollY + window.innerHeight >= document.body.scrollHeight) {
          clearInterval(timer);
          resolve();
        }
      }, delay);
    });
  });
  // Give any newly triggered network requests time to settle.
  await randomDelay(800, 1400);
}

// ─── Content extraction ───────────────────────────────────────────────────────

/**
 * Converts the visible DOM to clean Markdown entirely inside the browser
 * context — no extra dependencies. Handles headings, paragraphs, links,
 * lists, code blocks, bold, italic, and horizontal rules.
 */
async function extractMarkdown(page) {
  return page.evaluate(() => {
    function nodeToMd(node, listDepth = 0) {
      if (node.nodeType === Node.TEXT_NODE) {
        return node.textContent.replace(/\n+/g, ' ');
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return '';

      const tag = node.tagName.toLowerCase();
      const children = () =>
        [...node.childNodes].map((n) => nodeToMd(n, listDepth)).join('');

      // Skip invisible, script, style, nav, footer nodes.
      const style = window.getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden') return '';
      if (['script', 'style', 'noscript', 'nav', 'footer', 'aside', 'svg'].includes(tag)) return '';

      switch (tag) {
        case 'h1': return `\n\n# ${children().trim()}\n\n`;
        case 'h2': return `\n\n## ${children().trim()}\n\n`;
        case 'h3': return `\n\n### ${children().trim()}\n\n`;
        case 'h4': return `\n\n#### ${children().trim()}\n\n`;
        case 'h5': return `\n\n##### ${children().trim()}\n\n`;
        case 'h6': return `\n\n###### ${children().trim()}\n\n`;
        case 'p':  return `\n\n${children().trim()}\n\n`;
        case 'br': return '  \n';
        case 'hr': return '\n\n---\n\n';
        case 'strong':
        case 'b':  return `**${children()}**`;
        case 'em':
        case 'i':  return `*${children()}*`;
        case 'code': return node.closest('pre') ? children() : `\`${children()}\``;
        case 'pre': {
          const lang = node.querySelector('code')?.className?.match(/language-(\w+)/)?.[1] ?? '';
          return `\n\n\`\`\`${lang}\n${node.innerText.trim()}\n\`\`\`\n\n`;
        }
        case 'a': {
          const href = node.getAttribute('href');
          const text = children().trim();
          if (!href || href.startsWith('javascript:')) return text;
          const abs = href.startsWith('http') ? href : new URL(href, location.href).href;
          return text ? `[${text}](${abs})` : abs;
        }
        case 'img': {
          const alt = node.getAttribute('alt') || '';
          const src = node.getAttribute('src') || '';
          return src ? `![${alt}](${src})` : '';
        }
        case 'ul': return `\n\n${[...node.children]
          .map((li) => `${'  '.repeat(listDepth)}- ${nodeToMd(li, listDepth + 1).trim()}`)
          .join('\n')}\n\n`;
        case 'ol': return `\n\n${[...node.children]
          .map((li, i) => `${'  '.repeat(listDepth)}${i + 1}. ${nodeToMd(li, listDepth + 1).trim()}`)
          .join('\n')}\n\n`;
        case 'li': return children();
        case 'table': {
          const rows = [...node.querySelectorAll('tr')];
          if (!rows.length) return children();
          const toRow = (tr) =>
            `| ${[...tr.querySelectorAll('th,td')].map((c) => c.innerText.trim().replace(/\|/g, '\\|')).join(' | ')} |`;
          const header = toRow(rows[0]);
          const sep = header.replace(/[^|]/g, '-').replace(/--/g, '-');
          const body = rows.slice(1).map(toRow).join('\n');
          return `\n\n${header}\n${sep}\n${body}\n\n`;
        }
        case 'blockquote': return children().trim().split('\n').map((l) => `> ${l}`).join('\n') + '\n\n';
        default: return children();
      }
    }

    // Start from <main>, <article>, or <body> — in that order of preference.
    const root =
      document.querySelector('main') ||
      document.querySelector('article') ||
      document.querySelector('[role="main"]') ||
      document.body;

    return nodeToMd(root)
      .replace(/\n{3,}/g, '\n\n')   // collapse excessive blank lines
      .trim();
  });
}

async function extractText(page) {
  return page.evaluate(() => {
    const root =
      document.querySelector('main') ||
      document.querySelector('article') ||
      document.querySelector('[role="main"]') ||
      document.body;
    return root.innerText.replace(/\n{3,}/g, '\n\n').trim();
  });
}

async function extractHtml(page) {
  return page.evaluate(() => document.documentElement.outerHTML);
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Fetches a URL with a real browser and returns its rendered content.
 * Handles SPAs by waiting for network idle before extraction.
 *
 * @param {object}  opts
 * @param {string}  opts.url              - The URL to fetch.
 * @param {string} [opts.waitFor]         - CSS selector to wait for before extracting.
 * @param {'text'|'html'|'markdown'} [opts.extract='markdown'] - Output format.
 * @param {boolean} [opts.scroll=false]   - Scroll the full page to trigger lazy loading.
 * @param {string} [opts.proxy]           - Optional proxy URL.
 * @param {boolean} [opts.debug=false]    - Save raw HTML to debug-fetch.html.
 * @param {Function} [opts.onLog]         - Progress log callback.
 *
 * @returns {Promise<{ url: string, title: string, content: string }>}
 */
export async function fetchPage({
  url,
  waitFor,
  extract = 'markdown',
  scroll = false,
  proxy,
  debug = false,
  onLog,
} = {}) {
  const log = (msg) => onLog?.(msg);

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

    // Initialise ghost-cursor for realistic pointer presence.
    createCursor(page);

    log(`Navigating to ${url} ...`);

    // networkidle2 waits until there are ≤2 open connections for 500 ms,
    // which is the sweet spot for most SPAs finishing their initial data fetch.
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 60_000 });

    // If the caller knows a specific element that signals the app is ready,
    // wait for it. This is the most reliable SPA readiness signal.
    if (waitFor) {
      log(`Waiting for selector: "${waitFor}" ...`);
      await page.waitForSelector(waitFor, { timeout: 30_000 });
    }

    // Scroll the page to trigger lazy-loaded content (infinite scroll, images,
    // deferred JS chunks, etc.) before extraction.
    if (scroll) {
      log('Scrolling page to trigger lazy-loaded content...');
      await scrollPageFully(page);
      // Scroll back to top so screenshots / follow-up actions start from the top.
      await page.evaluate(() => window.scrollTo(0, 0));
    }

    // Brief human-like pause before extracting.
    await randomDelay(400, 800);

    const title = await page.title();
    log(`Page title: "${title}" — extracting as ${extract}...`);

    let content;
    if (extract === 'html') {
      content = await extractHtml(page);
    } else if (extract === 'text') {
      content = await extractText(page);
    } else {
      content = await extractMarkdown(page);
    }

    if (debug) {
      const raw = await page.content();
      writeFileSync('debug-fetch.html', raw, 'utf8');
      log('[debug] Raw HTML saved to debug-fetch.html');
    }

    return { url: page.url(), title, content };
  } finally {
    await browser?.close();
  }
}
