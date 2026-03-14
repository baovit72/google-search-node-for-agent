import { search } from './lib/searcher.js';

// ─── CLI Argument Parsing ──────────────────────────────────────────────────────

const args = process.argv.slice(2);

if (args.length === 0 || args[0].startsWith('--')) {
  console.error('Usage: node search.js "<query>" [--pages N] [--proxy <url>] [--debug]');
  console.error('  Examples:');
  console.error('    node search.js "CQRS vs Event Sourcing"');
  console.error('    node search.js "CQRS vs Event Sourcing" --pages 3');
  console.error('    node search.js "Node.js streams" --proxy http://user:pass@host:port');
  console.error('    node search.js "Node.js streams" --debug');
  process.exit(1);
}

const query = args[0];

const proxyIndex = args.indexOf('--proxy');
const proxy = proxyIndex !== -1 ? args[proxyIndex + 1] : undefined;
if (proxyIndex !== -1 && !proxy) {
  console.error('Error: --proxy requires a URL argument.');
  process.exit(1);
}

const pagesIndex = args.indexOf('--pages');
const pagesArg = pagesIndex !== -1 ? parseInt(args[pagesIndex + 1], 10) : 1;
if (pagesIndex !== -1 && (Number.isNaN(pagesArg) || pagesArg < 1)) {
  console.error('Error: --pages requires a positive integer.');
  process.exit(1);
}
if (pagesArg > 10) console.warn('[!] --pages capped at 10.');

const debug = args.includes('--debug');

// ─── Run ──────────────────────────────────────────────────────────────────────

try {
  const results = await search({
    query,
    pages: pagesArg,
    proxy,
    debug,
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
