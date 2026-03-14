import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { search } from './lib/searcher.js';
import { fetchPage } from './lib/fetcher.js';

// ─── Server definition ────────────────────────────────────────────────────────

const server = new McpServer({
  name: 'google-search',
  version: '1.0.0',
});

// ─── Tool: google_search ──────────────────────────────────────────────────────

server.tool(
  'google_search',
  'Performs a Google search using a real browser with bot-evasion techniques and returns the top organic results. Supports multi-page crawling.',
  {
    query: z.string().min(1).describe('The search query to submit to Google.'),
    pages: z
      .number()
      .int()
      .min(1)
      .max(10)
      .default(1)
      .describe('Number of result pages to crawl (1–10). Defaults to 1.'),
    proxy: z
      .string()
      .url()
      .optional()
      .describe('Optional proxy URL (e.g. http://user:pass@host:port).'),
  },
  async ({ query, pages, proxy }) => {
    const logs = [];

    let results;
    try {
      results = await search({
        query,
        pages,
        proxy,
        onLog: (msg) => logs.push(msg),
        onCaptcha: () =>
          logs.push(
            'CAPTCHA detected — a browser window has opened. Please solve the CAPTCHA manually; the search will resume automatically.'
          ),
      });
    } catch (err) {
      return {
        isError: true,
        content: [{ type: 'text', text: `Search failed: ${err.message}` }],
      };
    }

    if (results.length === 0) {
      return {
        content: [
          {
            type: 'text',
            text: 'No organic results were extracted. Google may have changed its DOM structure, or the session may have been blocked.',
          },
        ],
      };
    }

    // Primary response: structured JSON of all results.
    const json = JSON.stringify(results, null, 2);

    // Summary line counts (useful in multi-page runs).
    const pageCount = Math.max(...results.map((r) => r.page));
    const summary =
      pageCount > 1
        ? `Found ${results.length} results across ${pageCount} pages for: "${query}"`
        : `Found ${results.length} results for: "${query}"`;

    return {
      content: [
        { type: 'text', text: summary },
        { type: 'text', text: json },
        ...(logs.length > 0
          ? [{ type: 'text', text: `\n--- Execution log ---\n${logs.join('\n')}` }]
          : []),
      ],
    };
  }
);

// ─── Tool: fetch_page ─────────────────────────────────────────────────────────

server.tool(
  'fetch_page',
  'Fetches a URL using a real browser and returns its fully rendered content. Ideal for SPAs and JS-heavy pages that return nothing useful to a plain HTTP request. Supports Markdown, plain-text, and raw HTML output.',
  {
    url: z.string().url().describe('The URL to fetch.'),
    extract: z
      .enum(['markdown', 'text', 'html'])
      .default('markdown')
      .describe(
        'Output format. "markdown" (default) converts the page to readable Markdown. "text" returns plain innerText. "html" returns the full raw HTML.'
      ),
    wait_for: z
      .string()
      .optional()
      .describe(
        'CSS selector to wait for before extracting content. Use this when you know a specific element that signals the SPA has finished rendering (e.g. "#app-root", ".product-list").'
      ),
    scroll: z
      .boolean()
      .default(false)
      .describe(
        'Scroll the full page before extracting to trigger lazy-loaded images, infinite scroll sections, and deferred JS chunks.'
      ),
    proxy: z
      .string()
      .url()
      .optional()
      .describe('Optional proxy URL (e.g. http://user:pass@host:port).'),
  },
  async ({ url, extract, wait_for, scroll, proxy }) => {
    const logs = [];

    let result;
    try {
      result = await fetchPage({
        url,
        extract,
        waitFor: wait_for,
        scroll,
        proxy,
        onLog: (msg) => logs.push(msg),
      });
    } catch (err) {
      return {
        isError: true,
        content: [{ type: 'text', text: `Fetch failed: ${err.message}` }],
      };
    }

    return {
      content: [
        { type: 'text', text: `**${result.title}**\n${result.url}` },
        { type: 'text', text: result.content },
        ...(logs.length > 0
          ? [{ type: 'text', text: `\n--- Execution log ---\n${logs.join('\n')}` }]
          : []),
      ],
    };
  }
);

// ─── Start ────────────────────────────────────────────────────────────────────

const transport = new StdioServerTransport();
await server.connect(transport);
