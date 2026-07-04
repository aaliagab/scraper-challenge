/**
 * Central configuration for the scraper.
 *
 * Values come from built-in defaults, overridable by environment variables and
 * command-line flags. Keeping every tunable here makes throttling and retry
 * behavior easy to adjust without touching the crawl logic.
 */

import * as path from "path";
import type { CrawlOptions } from "./types";

/** Which target site adapter to run. */
export type SiteKey = "jurisprudencia-pj" | "oefa";

export interface ScraperConfig {
  /** Selected site adapter. */
  site: SiteKey;
  /** Base URL of the target results page. */
  baseUrl: string;
  /** User-Agent sent with every request. */
  userAgent: string;
  /** Minimum delay (ms) enforced between outbound requests. */
  minRequestDelayMs: number;
  /** Maximum number of concurrent in-flight requests. */
  maxConcurrency: number;
  /** Maximum retry attempts for a rate-limited (429) request. */
  maxRetries: number;
  /** Base delay (ms) for exponential backoff. */
  baseBackoffMs: number;
  /** Upper bound (ms) for a single backoff wait. */
  maxBackoffMs: number;
  /** Per-request timeout (ms). */
  requestTimeoutMs: number;
  /** Root folder for all output (data + PDFs + ledger). */
  outputDir: string;
  /** Crawl options resolved from CLI flags. */
  crawl: CrawlOptions;
}

/** Known base URLs per site. */
const SITE_BASE_URLS: Record<SiteKey, string> = {
  "jurisprudencia-pj":
    "https://jurisprudencia.pj.gob.pe/jurisprudenciaweb/faces/page/resultado.xhtml",
  "oefa": "https://publico.oefa.gob.pe/repdig/consulta/consultaTfa.xhtml",
};

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

/** Parse an integer flag/env value, falling back to a default. */
function toInt(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** Boolean flags take no value; everything else expects a following value. */
const BOOLEAN_FLAGS = new Set(["retry", "skip-pdfs", "help"]);

/** Known value flags (used to validate input and catch mistakes early). */
const VALUE_FLAGS = new Set([
  "site",
  "base-url",
  "max-pages",
  "limit",
  "min-delay",
  "max-retries",
]);

/**
 * Minimal but defensive command-line flag parser.
 *
 * Supports:
 *   --site <jurisprudencia-pj|oefa>
 *   --max-pages <n>
 *   --limit <n>
 *   --min-delay <ms>
 *   --max-retries <n>
 *   --retry            (run the failed-documents retry pass)
 *   --skip-pdfs        (extract metadata only)
 *
 * IMPORTANT: this parser is strict on purpose. If it sees a bare positional
 * token (one not attached to a `--flag`), it throws. That guards against a
 * well-known npm-on-PowerShell quirk where `npm run scrape -- --max-pages 2`
 * silently drops the `--` and passes `2` as a positional, which would otherwise
 * make the scraper ignore the flag and run an unbounded full crawl. A `--`
 * separator token is accepted and ignored.
 */
function parseFlags(argv: string[]): Record<string, string | boolean> {
  const flags: Record<string, string | boolean> = {};
  const stray: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") continue; // tolerate an explicit separator token

    if (!arg.startsWith("--")) {
      stray.push(arg);
      continue;
    }

    // Support --flag=value as well as --flag value.
    const eq = arg.indexOf("=");
    if (eq !== -1) {
      flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      continue;
    }

    const key = arg.slice(2);
    if (!BOOLEAN_FLAGS.has(key) && !VALUE_FLAGS.has(key)) {
      throw new Error(
        `Unknown flag: --${key}\n` +
          `Valid flags: ${[...VALUE_FLAGS]
            .map((f) => `--${f}`)
            .join(", ")}, ${[...BOOLEAN_FLAGS].map((f) => `--${f}`).join(", ")}.`,
      );
    }
    if (BOOLEAN_FLAGS.has(key)) {
      flags[key] = true;
      continue;
    }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      flags[key] = true;
    } else {
      flags[key] = next;
      i++;
    }
  }

  if (stray.length > 0) {
    throw new Error(
      `Unrecognized argument(s): ${stray.join(" ")}\n` +
        `Flags must be passed by name (e.g. --max-pages 2 --limit 3).\n` +
        `On Windows PowerShell, npm can drop the leading "--" of your flags; ` +
        `run the scraper directly instead:\n` +
        `  npx ts-node src/index.ts --site oefa --max-pages 2 --limit 3\n` +
        `(or use Git Bash / cmd for the "npm run scrape -- ..." form).`,
    );
  }

  return flags;
}

/**
 * Build the effective configuration from defaults, environment variables, and
 * process CLI arguments.
 */
export function loadConfig(argv: string[] = process.argv.slice(2)): ScraperConfig {
  const flags = parseFlags(argv);

  const site = ((flags.site as string) ??
    process.env.SCRAPER_SITE ??
    "jurisprudencia-pj") as SiteKey;

  const baseUrl =
    (flags["base-url"] as string) ??
    process.env.SCRAPER_BASE_URL ??
    SITE_BASE_URLS[site] ??
    SITE_BASE_URLS["jurisprudencia-pj"];

  const maxPages = flags["max-pages"]
    ? toInt(flags["max-pages"] as string, 0)
    : process.env.SCRAPER_MAX_PAGES
      ? toInt(process.env.SCRAPER_MAX_PAGES, 0)
      : undefined;

  const limit = flags.limit
    ? toInt(flags.limit as string, 0)
    : process.env.SCRAPER_LIMIT
      ? toInt(process.env.SCRAPER_LIMIT, 0)
      : undefined;

  return {
    site,
    baseUrl,
    userAgent: process.env.SCRAPER_USER_AGENT ?? DEFAULT_USER_AGENT,
    minRequestDelayMs: toInt(
      (flags["min-delay"] as string) ?? process.env.SCRAPER_MIN_DELAY_MS,
      1000,
    ),
    maxConcurrency: toInt(process.env.SCRAPER_MAX_CONCURRENCY, 1),
    maxRetries: toInt(
      (flags["max-retries"] as string) ?? process.env.SCRAPER_MAX_RETRIES,
      5,
    ),
    baseBackoffMs: toInt(process.env.SCRAPER_BASE_BACKOFF_MS, 1000),
    maxBackoffMs: toInt(process.env.SCRAPER_MAX_BACKOFF_MS, 60000),
    requestTimeoutMs: toInt(process.env.SCRAPER_REQUEST_TIMEOUT_MS, 30000),
    outputDir: process.env.SCRAPER_OUTPUT_DIR ?? path.resolve("output"),
    crawl: {
      maxPages: maxPages && maxPages > 0 ? maxPages : undefined,
      limit: limit && limit > 0 ? limit : undefined,
      retry: Boolean(flags.retry),
      skipPdfs: Boolean(flags["skip-pdfs"]),
    },
  };
}
