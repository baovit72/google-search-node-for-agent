import { createCursor } from 'ghost-cursor';
import { writeFileSync } from 'fs';
import { launchBrowser, USER_AGENT } from './browser.js';

// ─── Scroll ───────────────────────────────────────────────────────────────────

/**
 * Scrolls the full page in increments to trigger lazy-loaded content, then
 * waits for any resulting network activity to settle.
 */
async function scrollPageFully(page) {
  await page.evaluate(() =>
    new Promise((resolve) => {
      const distance = 300;
      const interval = 120;
      const timer = setInterval(() => {
        window.scrollBy(0, distance);
        if (window.scrollY + window.innerHeight >= document.body.scrollHeight) {
          clearInterval(timer);
          resolve();
        }
      }, interval);
    })
  );
  await new Promise((r) => setTimeout(r, 1000));
}

// ─── Markdown conversion ──────────────────────────────────────────────────────

/**
 * Converts the rendered DOM to Markdown inside the browser context.
 * Scoped to <main> / <article> / [role="main"] to skip chrome (nav/footer).
 * Table handling uses :scope selectors to avoid double-counting nested tables.
 */
async function extractMarkdown(page) {
  return page.evaluate(() => {
    const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'nav', 'footer', 'aside', 'svg', 'head']);

    function nodeToMd(node, ctx = {}) {
      if (node.nodeType === Node.TEXT_NODE) {
        return node.textContent.replace(/\n+/g, ' ');
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return '';

      const tag = node.tagName.toLowerCase();
      if (SKIP_TAGS.has(tag)) return '';

      const cs = window.getComputedStyle(node);
      if (cs.display === 'none' || cs.visibility === 'hidden') return '';

      // Render all child nodes at the current list depth.
      const children = (depth = ctx.listDepth ?? 0) =>
        [...node.childNodes].map((n) => nodeToMd(n, { ...ctx, listDepth: depth })).join('');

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
        case 'strong': case 'b': return `**${children()}**`;
        case 'em':     case 'i': return `*${children()}*`;
        case 'del': case 's':    return `~~${children()}~~`;
        case 'code':
          return node.closest('pre') ? children() : `\`${children()}\``;
        case 'pre': {
          const lang = node.querySelector('code')?.className?.match(/language-(\w+)/)?.[1] ?? '';
          return `\n\n\`\`\`${lang}\n${node.innerText.trim()}\n\`\`\`\n\n`;
        }
        case 'a': {
          const href = node.getAttribute('href');
          const text = children().trim();
          if (!href || href.startsWith('javascript:')) return text;
          let abs = href;
          if (!href.startsWith('http')) {
            try { abs = new URL(href, location.href).href; } catch { abs = href; }
          }
          return text ? `[${text}](${abs})` : abs;
        }
        case 'img': {
          const alt = node.getAttribute('alt') ?? '';
          const src = node.getAttribute('src') ?? '';
          return src ? `![${alt}](${src})` : '';
        }
        case 'ul': case 'ol': {
          const depth = ctx.listDepth ?? 0;
          const indent = '  '.repeat(depth);
          const items = [...node.children].map((li, i) => {
            const bullet = tag === 'ul' ? '-' : `${i + 1}.`;
            return `${indent}${bullet} ${nodeToMd(li, { ...ctx, listDepth: depth + 1 }).trim()}`;
          });
          return `\n\n${items.join('\n')}\n\n`;
        }
        case 'li': return children();
        case 'table': {
          // Use :scope to select only direct-child rows, preventing nested
          // tables from contributing extra rows to the parent table.
          const rows = [
            ...node.querySelectorAll(':scope > thead > tr, :scope > tbody > tr, :scope > tr'),
          ];
          if (!rows.length) return children();

          const cellText = (cell) =>
            cell.innerText.trim().replace(/\|/g, '\\|').replace(/\n+/g, ' ');

          const toRow = (tr) => {
            const cells = [...tr.querySelectorAll(':scope > th, :scope > td')];
            return `| ${cells.map(cellText).join(' | ')} |`;
          };

          const colCount = [...rows[0].querySelectorAll(':scope > th, :scope > td')].length;
          if (colCount === 0) return children();

          const header = toRow(rows[0]);
          // Fixed-width separator — not derived from content, avoids length bugs.
          const sep = `| ${Array(colCount).fill('---').join(' | ')} |`;
          const body = rows.slice(1).map(toRow).join('\n');
          return `\n\n${header}\n${sep}\n${body}\n\n`;
        }
        case 'blockquote':
          return children().trim().split('\n').map((l) => `> ${l}`).join('\n') + '\n\n';
        default:
          return children();
      }
    }

    const root =
      document.querySelector('main') ??
      document.querySelector('article') ??
      document.querySelector('[role="main"]') ??
      document.body;

    return nodeToMd(root).replace(/\n{3,}/g, '\n\n').trim();
  });
}

async function extractText(page) {
  return page.evaluate(() => {
    const root =
      document.querySelector('main') ??
      document.querySelector('article') ??
      document.querySelector('[role="main"]') ??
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
 *
 * @param {object}   opts
 * @param {string}   opts.url
 * @param {string}  [opts.waitFor]               CSS selector signalling SPA readiness.
 * @param {'text'|'html'|'markdown'} [opts.extract='markdown']
 * @param {boolean} [opts.scroll=false]          Scroll page to trigger lazy content.
 * @param {string}  [opts.proxy]
 * @param {boolean} [opts.headless=false]
 * @param {boolean} [opts.debug=false]           Save raw HTML to debug-fetch.html.
 * @param {Function}[opts.onLog]
 *
 * @returns {Promise<{ url: string, title: string, content: string }>}
 */
export async function fetchPage({
  url,
  waitFor,
  extract = 'markdown',
  scroll = false,
  proxy,
  headless = false,
  debug = false,
  onLog,
} = {}) {
  const log = (msg) => onLog?.(msg);

  let browser;
  try {
    browser = await launchBrowser({ proxy, headless });
    const page = await browser.newPage();
    await page.setUserAgent(USER_AGENT);
    createCursor(page); // establishes a human-like pointer presence

    log(`Navigating to ${url} ...`);
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 60_000 })
      .catch((err) => { throw new Error(`Navigation failed: ${err.message}`); });

    if (waitFor) {
      log(`Waiting for selector "${waitFor}" ...`);
      await page.waitForSelector(waitFor, { timeout: 30_000 })
        .catch(() => {
          throw new Error(`Selector "${waitFor}" not found within 30 s — the page may not have rendered the expected element.`);
        });
    }

    if (scroll) {
      log('Scrolling page to trigger lazy-loaded content...');
      await scrollPageFully(page);
      await page.evaluate(() => window.scrollTo(0, 0));
    }

    await new Promise((r) => setTimeout(r, randomInt(400, 800)));

    const title = await page.title();
    const finalUrl = page.url(); // capture after any redirects
    log(`Extracting as "${extract}" — "${title}"`);

    let content;
    try {
      if (extract === 'html') {
        content = await extractHtml(page);
      } else if (extract === 'text') {
        content = await extractText(page);
      } else {
        content = await extractMarkdown(page);
      }
    } catch (err) {
      throw new Error(`Content extraction failed: ${err.message}`);
    }

    if (debug) {
      writeFileSync('debug-fetch.html', await page.content(), 'utf8');
      log('[debug] Raw HTML saved to debug-fetch.html');
    }

    return { url: finalUrl, title, content };
  } finally {
    await browser?.close().catch(() => {});
  }
}

// ─── Internal helper (used by scrollPageFully) ─────────────────────────────────

function randomInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}
