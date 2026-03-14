import { fetchPage } from './lib/fetcher.js';

// ─── CLI Argument Parsing ──────────────────────────────────────────────────────

const args = process.argv.slice(2);

if (args.length === 0 || args[0].startsWith('--')) {
  console.error('Usage: node fetch.js <url> [options]');
  console.error('');
  console.error('Options:');
  console.error('  --extract <format>     Output format: markdown (default), text, html');
  console.error('  --wait-for <selector>  CSS selector to wait for before extracting (great for SPAs)');
  console.error('  --scroll               Scroll the full page to trigger lazy-loaded content');
  console.error('  --proxy <url>          Route traffic through a proxy');
  console.error('  --debug                Save raw HTML to debug-fetch.html');
  console.error('');
  console.error('Examples:');
  console.error('  node fetch.js https://example.com');
  console.error('  node fetch.js https://example.com --extract text');
  console.error('  node fetch.js https://app.example.com --wait-for "#main-content" --scroll');
  console.error('  node fetch.js https://example.com --proxy http://user:pass@host:port');
  process.exit(1);
}

const url = args[0];

// Validate URL
try {
  new URL(url);
} catch {
  console.error(`Error: "${url}" is not a valid URL.`);
  process.exit(1);
}

const extractIndex = args.indexOf('--extract');
const extract = extractIndex !== -1 ? args[extractIndex + 1] : 'markdown';
if (!['markdown', 'text', 'html'].includes(extract)) {
  console.error('Error: --extract must be one of: markdown, text, html');
  process.exit(1);
}

const waitForIndex = args.indexOf('--wait-for');
const waitFor = waitForIndex !== -1 ? args[waitForIndex + 1] : undefined;
if (waitForIndex !== -1 && !waitFor) {
  console.error('Error: --wait-for requires a CSS selector argument.');
  process.exit(1);
}

const proxyIndex = args.indexOf('--proxy');
const proxy = proxyIndex !== -1 ? args[proxyIndex + 1] : undefined;
if (proxyIndex !== -1 && !proxy) {
  console.error('Error: --proxy requires a URL argument.');
  process.exit(1);
}

const scroll = args.includes('--scroll');
const debug = args.includes('--debug');

// ─── Run ──────────────────────────────────────────────────────────────────────

try {
  const result = await fetchPage({
    url,
    extract,
    waitFor,
    scroll,
    proxy,
    debug,
    onLog: (msg) => console.error(`[i] ${msg}`),
  });

  // Emit clean JSON to stdout so it can be piped or consumed by agents.
  console.log(JSON.stringify(result, null, 2));
} catch (err) {
  console.error('[✗] Fatal error:', err.message);
  process.exit(1);
}
