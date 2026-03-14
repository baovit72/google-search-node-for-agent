# google-search-node-for-agent

A resilient Google Search scraper for Node.js — usable as a **CLI tool** or an **MCP server** — built on top of Puppeteer with advanced bot-evasion techniques.

## Features

- Real Chromium browser via [Puppeteer](https://pptr.dev/) — no headless HTTP tricks
- [puppeteer-extra-plugin-stealth](https://github.com/berstend/puppeteer-extra/tree/master/packages/puppeteer-extra-plugin-stealth) to suppress all automation fingerprints
- [ghost-cursor](https://github.com/Xetera/ghost-cursor) for Bezier-curved, human-like mouse movement
- Persistent browser profile (`browser_profile/`) — cookies and session survive between runs, building trust with Google over time
- Randomised keystroke delays (50–150 ms) for natural typing rhythm
- CAPTCHA detection with automatic pause: the browser window stays open so you can solve it manually; the script resumes automatically when done
- EU consent form auto-accept
- Multi-page crawling with randomised inter-page delays
- Ad filtering — only organic results are returned
- Optional residential proxy support
- Debug mode that saves the full SERP HTML for selector troubleshooting
- **MCP server** — expose the search as a tool that any MCP-compatible AI agent can call

## Requirements

- Node.js ≥ 18
- A Chromium-compatible system (Puppeteer downloads its own)

## Installation

```bash
git clone https://github.com/your-username/google-search-node-for-agent.git
cd google-search-node-for-agent
npm install
```

## Usage

### CLI

```bash
node search.js "<query>" [--pages N] [--proxy <url>] [--debug]
```

| Flag | Description |
|------|-------------|
| `--pages N` | Crawl N pages of results (default: `1`, max: `10`) |
| `--proxy <url>` | Route traffic through a proxy, e.g. `http://user:pass@host:port` |
| `--debug` | Save full SERP HTML to `debug-serp.html` and print DOM diagnostics |

**Examples**

```bash
# Single page
node search.js "CQRS vs Event Sourcing"

# Three pages
node search.js "CQRS vs Event Sourcing" --pages 3

# With a residential proxy
node search.js "Node.js streams" --proxy http://user:pass@proxy.example.com:8080

# Debug mode when results are empty
node search.js "Node.js streams" --debug
```

**Output** — a JSON array printed to stdout (logs go to stderr so they can be separated):

```json
[
  {
    "page": 1,
    "title": "CQRS pattern - Azure Architecture Center",
    "url": "https://learn.microsoft.com/en-us/azure/architecture/patterns/cqrs",
    "snippet": "CQRS stands for Command and Query Responsibility Segregation..."
  }
]
```

### MCP Server

Start the server:

```bash
node mcp-server.js
# or
npm run mcp
```

#### Tool: `google_search`

| Parameter | Type | Required | Default | Description |
|-----------|------|----------|---------|-------------|
| `query` | string | yes | — | Search query |
| `pages` | number | no | `1` | Pages to crawl (1–10) |
| `proxy` | string | no | — | Proxy URL |

#### Register with Claude Code

Add to your MCP configuration (e.g. `~/.claude.json`):

```json
{
  "mcpServers": {
    "google-search": {
      "command": "node",
      "args": ["/absolute/path/to/google-search-node-for-agent/mcp-server.js"]
    }
  }
}
```

Then restart Claude Code. The `google_search` tool will be available to any model in your session.

## Project structure

```
├── lib/
│   └── searcher.js      Core browser/search logic (shared by CLI and MCP server)
├── search.js            CLI entry point
├── mcp-server.js        MCP server entry point
├── browser_profile/     Persistent Chromium profile (created on first run, gitignored)
└── package.json
```

## How bot evasion works

| Layer | Technique |
|-------|-----------|
| Fingerprinting | Stealth plugin patches `navigator`, WebGL, canvas, and 20+ other leak vectors |
| Mouse | Ghost-cursor generates Bezier-curved paths with randomised speed — indistinguishable from a real mouse |
| Typing | Per-character delays drawn from a 50–150 ms uniform distribution |
| Session | A persistent `browser_profile/` directory carries cookies, localStorage, and browsing history across runs |
| Pacing | Random 2–5 s delays between paginated requests |
| CAPTCHA | Headful mode keeps the browser visible; the script pauses on detection and resumes automatically after manual solve |

## Tips

- **Run it a few times on simple queries first** to build up session history before querying anything sensitive.
- **Prefer a residential proxy** over a datacenter IP if you are running it frequently or from a cloud server.
- **Don't go above 3–4 pages** per run unless you have a proxy — rapid deep pagination is the most reliable CAPTCHA trigger.
- If results come back empty, run with `--debug` and open `debug-serp.html` in your browser to inspect the live DOM.

## Contributing

Pull requests are welcome. For major changes, please open an issue first.

## License

[MIT](LICENSE)
