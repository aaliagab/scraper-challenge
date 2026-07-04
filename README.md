# scraper-challenge

**English** | [Español](README.es.md)

A TypeScript HTTP scraper for Peruvian public jurisprudence portals. It crawls
every page of results, extracts each document's metadata, downloads the
associated PDFs, and handles server-side rate limiting (HTTP 429) with
exponential backoff — all over plain HTTP, **without any browser automation**.

The scraper is built around a site-agnostic core and pluggable **site adapters**.
Two targets are supported:

- **`jurisprudencia-pj`** (default) — Poder Judicial del Perú
  (`https://jurisprudencia.pj.gob.pe/jurisprudenciaweb/faces/page/resultado.xhtml`).
  This is the challenge's primary target. It is a JSF 2 / **RichFaces** app and
  **requires a Peru VPN** to be reachable. Fully implemented and verified
  end-to-end (search → pagination across all pages → PDF download).
- **`oefa`** — OEFA Repositorio Digital, Resoluciones del Tribunal de
  Fiscalización Ambiental
  (`https://publico.oefa.gob.pe/repdig/consulta/consultaTfa.xhtml`). A public,
  **no-VPN** portal on a JSF/PrimeFaces stack. Also fully implemented; handy for
  running the pipeline end-to-end without a VPN.

> 📄 A detailed write-up of the reverse-engineering challenges for both portals
> — how they were discovered, the scraping techniques applied, and the
> alternatives considered — is available in Spanish:
> **[DESAFIOS-TECNICOS.md](DESAFIOS-TECNICOS.md)**.

---

## The challenge

> Build a scraper **in TypeScript from scratch** that navigates all result
> pages, extracts every document's data, and downloads the associated PDFs,
> correctly handling rate-limiting (429) errors.

Key rules and requirements:

- **TypeScript is mandatory.**
- **No browser automation / WebDriver** (Puppeteer, Playwright, Selenium are not
  allowed). Solve it with HTTP requests (`axios`) and HTML parsing (`cheerio`).
- Navigate the whole site and extract all available information per document.
- Download each document's PDF with a descriptive filename into an organized
  folder. It is not necessary to download everything in a single run for the
  submission — only to demonstrate the scraper can.
- **Handle HTTP 429**: detect it, retry with exponential backoff, skip a
  document after repeated failures, and record failed documents so they can be
  retried later.
- Ship a well-structured, documented repository with `package.json`, this
  `README.md`, and an appropriate `.gitignore`.

> **Note (from the challenge):** the data is already owned by the team; this
> scraper exists solely as a scraping exercise.

---

## Requirements

- **Node.js >= 18**
- npm

## Installation

```bash
# from the project root
npm install
```

## Usage

Pick the target with `--site`: **`jurisprudencia-pj`** (the challenge's target,
**requires a Peru VPN**) or **`oefa`** (public, no VPN). Every command below is
shown for both.

> On Windows PowerShell, invoke the CLI directly (`npx ts-node src/index.ts ...`)
> instead of `npm run` — see the [PowerShell note](#windows-powershell) below.

**Small run** (first 2 pages, at most 3 PDFs, 0.7 s between requests) — handy to
see it end to end:

```bash
# Poder Judicial (VPN)
npm run scrape -- --site jurisprudencia-pj --max-pages 2 --limit 3 --min-delay 700
# OEFA (no VPN)
npm run scrape -- --site oefa --max-pages 2 --limit 3 --min-delay 700
```

**Full crawl** — walks **every** result page and downloads all PDFs (resumable:
safe to stop with Ctrl-C and re-run; it continues from the last completed page):

```bash
# Poder Judicial (VPN)
npm run scrape -- --site jurisprudencia-pj
# OEFA (no VPN)
npm run scrape -- --site oefa
```

**Retry** only the documents that previously failed (reads the failed ledger):

```bash
# Poder Judicial (VPN)
npm run retry -- --site jurisprudencia-pj
# OEFA (no VPN)
npm run retry -- --site oefa
```

**Metadata only** (no PDF downloads):

```bash
npm run scrape -- --site jurisprudencia-pj --skip-pdfs
npm run scrape -- --site oefa --skip-pdfs
```

**Build and run** the compiled JavaScript instead of `ts-node`:

```bash
npm run build
npm start -- --site jurisprudencia-pj --max-pages 2
npm start -- --site oefa --max-pages 2
```

> The `--` separates npm's own arguments from the scraper's flags.

### Windows PowerShell

`npm run` on PowerShell can strip the leading `--` from your flags, so they
arrive as bare positional args. The scraper detects this and aborts with a clear
message rather than running an unbounded crawl. On PowerShell, run the CLI
directly:

```powershell
# Poder Judicial (VPN)
npx ts-node src/index.ts --site jurisprudencia-pj --max-pages 2 --limit 3 --min-delay 700
# OEFA (no VPN)
npx ts-node src/index.ts --site oefa --max-pages 2 --limit 3 --min-delay 700
```

(Git Bash and cmd handle the `npm run scrape -- ...` form correctly.)

### Command-line flags

| Flag | Description | Default |
| --- | --- | --- |
| `--site <key>` | Target adapter: `oefa` or `jurisprudencia-pj` | `jurisprudencia-pj` |
| `--max-pages <n>` | Stop after processing `n` pages | all pages |
| `--limit <n>` | Stop after collecting `n` documents | no limit |
| `--min-delay <ms>` | Minimum delay between requests (throttle) | `1000` |
| `--max-retries <n>` | Max attempts for a rate-limited request | `5` |
| `--retry` | Reattempt only the failed-documents ledger | off |
| `--skip-pdfs` | Extract metadata only; do not download PDFs | off |

### Environment variables

All flags have environment-variable equivalents, plus a few extra knobs:

| Variable | Description | Default |
| --- | --- | --- |
| `SCRAPER_SITE` | Target adapter | `jurisprudencia-pj` |
| `SCRAPER_BASE_URL` | Override the target URL | per-site default |
| `SCRAPER_MIN_DELAY_MS` | Minimum delay between requests | `1000` |
| `SCRAPER_MAX_CONCURRENCY` | Max concurrent in-flight requests | `1` |
| `SCRAPER_MAX_RETRIES` | Max attempts for a rate-limited request | `5` |
| `SCRAPER_BASE_BACKOFF_MS` | Base delay for exponential backoff | `1000` |
| `SCRAPER_MAX_BACKOFF_MS` | Ceiling for a single backoff wait | `60000` |
| `SCRAPER_REQUEST_TIMEOUT_MS` | Per-request timeout | `30000` |
| `SCRAPER_OUTPUT_DIR` | Root output directory | `./output` |
| `SCRAPER_USER_AGENT` | User-Agent header | Chrome UA string |
| `SCRAPER_PJ_QUERY` | (PJ only) free-text search query | `recurso` |
| `SCRAPER_PJ_CORTE` | (PJ only) court filter `buCorte` (1 = Corte Suprema) | `1` |
| `LOG_LEVEL` | `DEBUG` \| `INFO` \| `WARN` \| `ERROR` | `INFO` |

## Output layout

Everything is written under the output directory (`./output` by default, which
is git-ignored):

```
output/
├── data/
│   ├── documents.json   # normalized records, merged by stable id
│   └── documents.csv    # flat CSV view of the same records
├── pdfs/                # downloaded PDFs, descriptively named
│   └── <resolution>_<id>.pdf
├── failed.json          # ledger of documents to retry (id, url, reason, attempts)
└── state.json           # last completed page (used to resume)
```

- **Resumable:** progress is saved after each page. Re-running continues from the
  last completed page and skips PDFs already present on disk.
- **Deduplicated:** records are merged by a stable id, so re-runs never create
  duplicates.

## Architecture

```
src/
├── index.ts            # CLI entry point: load config, pick adapter, run
├── config.ts           # defaults + env + CLI flag parsing
├── types.ts            # shared contracts (DocumentRecord, SiteAdapter, ...)
├── orchestrator.ts     # crawl loop; 429 skip-and-record; resume; retry mode
├── core/               # site-agnostic, reusable building blocks
│   ├── http-client.ts  # axios + cookie jar (JSF session) + retry-on-429
│   ├── retry.ts        # exponential backoff + jitter; honors Retry-After
│   ├── rate-limiter.ts # min-delay throttle + concurrency cap
│   ├── persistence.ts  # JSON/CSV, failed ledger, cursor, filenames
│   └── logger.ts       # leveled, timestamped logging
└── sites/
    ├── jsf-utils.ts                # shared JSF helpers (ViewState, view-expiry)
    ├── jurisprudencia-pj/adapter.ts # Poder Judicial adapter (RichFaces)
    └── oefa/adapter.ts             # OEFA adapter (PrimeFaces)

test/                   # unit tests (node:test) for the pure logic
```

The **core** knows nothing about any specific site. Each **site adapter** is the
only place that knows the target's JSF field names, HTML selectors, pagination
mechanics, and how to resolve a PDF. This keeps rate-limit resilience and session
handling uniform, and makes adding a new portal a matter of writing one adapter.

### How the JSF crawl works

Both portals are JSF (Mojarra) apps that keep state server-side and don't expose
a simple paginated GET API. Each adapter reproduces the exact postbacks its
portal expects.

**Poder Judicial (`jurisprudencia-pj`, RichFaces):**

1. **`init`** — GET `inicio.xhtml` for the session cookie + `ViewState`.
2. **Search** — POST the General-tab Buscar submit (`j_idt31` + `forward=buscar`,
   `busqueda=especializada`, ordering fields). The server 302-redirects to
   `resultado.xhtml`, which renders the results (10 per page). *(The 302's
   `Location` uses `http://`; the adapter follows it forced to HTTPS, since
   auto-following the plain-HTTP hop is reset by the server.)*
3. **Paginate** — re-POST `resultado.xhtml` with the full results form, the page
   number written into the `spinner` inputs, and the IR button (`j_idt447`).
4. **Download** — each result carries a `ServletDescarga?uuid=<UUID>` link; a
   plain GET with the session cookie streams the PDF.

**OEFA (`oefa`, PrimeFaces):**

1. **`init`** — GET the page for the session + `ViewState` (table starts empty).
2. **Search** — a PrimeFaces partial (AJAX) POST loads the full result set.
3. **Paginate** — a PrimeFaces DataTable pagination POST advances page by page.
4. **Download** — each row's "Archivo" cell holds a Mojarra command link; posting
   its component id together with `param_uuid` streams the PDF (the server
   requires **both**, not just the uuid).

### Rate-limit handling (HTTP 429)

Every request goes through a single client that:

- throttles outbound requests (`--min-delay`) to avoid tripping the limit,
- on **429/503** retries with **exponential backoff + jitter**, always honoring a
  `Retry-After` header as a floor,
- after `--max-retries` gives up, throwing a typed `RateLimitExhaustedError`.

The orchestrator catches that error, **records the document in `failed.json`**,
and moves on. Running with `--retry` later reattempts just those documents.

## Tests

Unit tests cover the pure, deterministic logic (no network): CLI flag parsing,
retry/backoff behavior, filename sanitization, CSV serialization, and the
RichFaces value un-escaping. They use Node's built-in test runner — **no extra
dependencies**.

```bash
npm test              # run the unit tests
npm run typecheck     # type-check src
npm run typecheck:test # type-check src + tests
```

## Site adapters

| Adapter | Stack | Status | Notes |
| --- | --- | --- | --- |
| `jurisprudencia-pj` | JSF / RichFaces | ✅ Implemented & verified end to end | The challenge's target. **Requires a Peru VPN.** Search, pagination across all pages, and PDF download all verified against the live site. |
| `oefa` | JSF / PrimeFaces | ✅ Implemented & verified end to end | Public, **no VPN** required. Useful to exercise the pipeline without a VPN. |

## Technology

- **Language:** TypeScript
- **Runtime deps:** `axios`, `cheerio`, `tough-cookie`, `axios-cookiejar-support`
- **Dev deps:** `typescript`, `ts-node`, `@types/node`
- **No** browser-automation or WebDriver libraries, by design and per the
  challenge rules.
