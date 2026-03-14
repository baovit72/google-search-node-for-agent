import { search } from './lib/searcher.js';

// ─── CLI Argument Parsing ──────────────────────────────────────────────────────

const args = process.argv.slice(2);

if (args.length === 0 || args[0].startsWith('--')) {
  console.error('Usage: node search.js "<query>" [--pages N] [--proxy <url>] [--headless] [--debug]');
  console.error('  Examples:');
  console.error('    node search.js "CQRS vs Event Sourcing"');
  console.error('    node search.js "CQRS vs Event Sourcing" --pages 3');
  console.error('    node search.js "Node.js streams" --proxy http://user:pass@host:port');
  console.error('    node search.js "Node.js streams" --headless --debug');
  process.exit(1);
}

const query = args[0];

// --proxy
const proxyIndex = args.indexOf('--proxy');
const proxy = proxyIndex !== -1 ? args[proxyIndex + 1] : undefined;
if (proxyIndex !== -1 && !proxy) {
  console.error('Error: --proxy requires a URL argument.');
  process.exit(1);
}
if (proxy) {
  try { new URL(proxy); } catch {
    console.error(`Error: "${proxy}" is not a valid proxy URL.`);
    process.exit(1);
  }
}

// --pages
const MAX_PAGES = 10;
const pagesIndex = args.indexOf('--pages');
const pagesRaw = pagesIndex !== -1 ? parseInt(args[pagesIndex + 1], 10) : 1;
if (pagesIndex !== -1 && (Number.isNaN(pagesRaw) || pagesRaw < 1)) {
  console.error('Error: --pages requires a positive integer.');
  process.exit(1);
}
const pages = Math.min(pagesRaw, MAX_PAGES);
if (pagesRaw > MAX_PAGES) {
  console.error(`[!] --pages ${pagesRaw} exceeds the maximum of ${MAX_PAGES}. Using ${MAX_PAGES}.`);
}

const headless = args.includes('--headless');
const debug = args.includes('--debug');

// ─── Run ──────────────────────────────────────────────────────────────────────

try {
  const results = await search({
    query,
    pages,
    proxy,
    headless,
    onLog: (msg) => console.error(`[i] ${msg}`),
    onCaptcha: () => {
      console.error('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
      console.error('⚠  CAPTCHA DETECTED — Please solve it in the browser.');
      console.error('   Paused. Script will resume automatically when done.');
      console.error('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    },
  });

  if (results.length === 0) {
    console.error('[!] No organic results extracted.');
    if (!debug) console.error('    Re-run with --debug to inspect the live DOM.');
  }

  console.log(JSON.stringify(results, null, 2));
} catch (err) {
  console.error('[✗] Fatal error:', err.message);
  process.exit(1);
}
