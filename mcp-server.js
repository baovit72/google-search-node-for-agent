#!/usr/bin/env node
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

// Reusable schema for the optional proxy parameter.
const proxySchema = z
  .string()
  .url()
  .refine(
    (u) => { try { return ['http:', 'https:'].includes(new URL(u).protocol); } catch { return false; } },
    { message: 'Proxy must be an http:// or https:// URL.' }
  )
  .optional()
  .describe('Optional proxy URL (e.g. http://user:pass@host:port).');

// ─── Tool: google_search ──────────────────────────────────────────────────────

server.tool(
  'google_search',
  'Performs a Google search using a real Chromium browser with bot-evasion techniques (stealth plugin, ghost-cursor, randomised typing). Returns top organic results. Supports multi-page crawling.',
  {
    query: z.string().min(1).describe('The search query to submit to Google.'),
    pages: z
      .number().int().min(1).max(10).default(1)
      .describe('Number of result pages to crawl (1–10). Defaults to 1.'),
    proxy: proxySchema,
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
            'CAPTCHA detected — a browser window opened. Please solve it manually; the search will resume automatically.'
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
        content: [{
          type: 'text',
          text: 'No organic results were extracted. Google may have changed its DOM or the session was blocked.',
        }],
      };
    }

    const pageCount = results[results.length - 1].page;
    const summary = pageCount > 1
      ? `Found ${results.length} results across ${pageCount} pages for: "${query}"`
      : `Found ${results.length} results for: "${query}"`;

    return {
      content: [
        { type: 'text', text: summary },
        { type: 'text', text: JSON.stringify(results, null, 2) },
        ...(logs.length > 0
          ? [{ type: 'text', text: `\n--- Execution log ---\n${logs.join('\n')}` }]
          : []),
      ],
    };
  }
);

// ─── Tool: fetch_page ─────────────────────────────────────────────────────────

// Only allow http/https to prevent fetching local files or executing JS URLs.
const fetchUrlSchema = z
  .string()
  .url()
  .refine(
    (u) => { try { return ['http:', 'https:'].includes(new URL(u).protocol); } catch { return false; } },
    { message: 'Only http:// and https:// URLs are supported.' }
  )
  .describe('The URL to fetch. Must be http:// or https://.');

server.tool(
  'fetch_page',
  'Fetches a URL using a real Chromium browser and returns its fully rendered content. Ideal for SPAs and JS-heavy pages that return nothing useful to a plain HTTP request. Supports Markdown, plain-text, and raw HTML output.',
  {
    url: fetchUrlSchema,
    extract: z
      .enum(['markdown', 'text', 'html']).default('markdown')
      .describe('"markdown" (default) converts to readable Markdown. "text" returns plain innerText. "html" returns raw HTML.'),
    wait_for: z
      .string().min(1).optional()
      .describe('CSS selector to wait for before extracting (e.g. "#app-root", ".product-list"). Best signal that an SPA has finished rendering.'),
    scroll: z
      .boolean().default(false)
      .describe('Scroll the full page before extracting to trigger lazy-loaded images and deferred JS.'),
    proxy: proxySchema,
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
