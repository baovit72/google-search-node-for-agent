import { fetchPage } from './lib/fetcher.js';

// ─── CLI Argument Parsing ──────────────────────────────────────────────────────

const args = process.argv.slice(2);

if (args.length === 0 || args[0].startsWith('--')) {
  console.error('Usage: node fetch.js <url> [options]');
  console.error('');
  console.error('Options:');
  console.error('  --extract <format>     Output format: markdown (default), text, html');
  console.error('  --wait-for <selector>  CSS selector to wait for before extracting');
  console.error('  --scroll               Scroll to trigger lazy-loaded content');
  console.error('  --proxy <url>          Route traffic through a proxy');
  console.error('  --headless             Run without opening a browser window');
  console.error('  --debug                Save raw HTML to debug-fetch.html');
  console.error('');
  console.error('Examples:');
  console.error('  node fetch.js https://example.com');
  console.error('  node fetch.js https://example.com --extract text');
  console.error('  node fetch.js https://app.example.com --wait-for "#main-content" --scroll');
  process.exit(1);
}

const url = args[0];

// Validate URL — only allow http/https.
try {
  const parsed = new URL(url);
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    console.error(`Error: Only http:// and https:// URLs are supported. Got: ${parsed.protocol}`);
    process.exit(1);
  }
} catch {
  console.error(`Error: "${url}" is not a valid URL.`);
  process.exit(1);
}

// --extract
const VALID_FORMATS = ['markdown', 'text', 'html'];
const extractIndex = args.indexOf('--extract');
const extract = extractIndex !== -1 ? args[extractIndex + 1] : 'markdown';
if (!VALID_FORMATS.includes(extract)) {
  console.error(`Error: --extract must be one of: ${VALID_FORMATS.join(', ')}`);
  process.exit(1);
}

// --wait-for
const waitForIndex = args.indexOf('--wait-for');
const waitForRaw = waitForIndex !== -1 ? args[waitForIndex + 1] : undefined;
if (waitForIndex !== -1 && !waitForRaw?.trim()) {
  console.error('Error: --wait-for requires a non-empty CSS selector argument.');
  process.exit(1);
}
const waitFor = waitForRaw?.trim();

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

const scroll   = args.includes('--scroll');
const headless = args.includes('--headless');
const debug    = args.includes('--debug');

// ─── Run ──────────────────────────────────────────────────────────────────────

try {
  const result = await fetchPage({
    url,
    extract,
    waitFor,
    scroll,
    proxy,
    headless,
    debug,
    onLog: (msg) => console.error(`[i] ${msg}`),
  });

  console.log(JSON.stringify(result, null, 2));
} catch (err) {
  console.error('[✗] Fatal error:', err.message);
  process.exit(1);
}
