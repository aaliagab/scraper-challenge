/**
 * Tests for CLI flag parsing / configuration (src/config.ts).
 *
 * These guard the behavior that broke in the field: flags must be honored when
 * passed by name, and bare positional arguments (the npm-on-PowerShell quirk
 * that drops the leading `--`) must fail loudly instead of silently running an
 * unbounded crawl.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { loadConfig } from "../src/config";

test("parses value flags passed by name", () => {
  const cfg = loadConfig(["--site", "oefa", "--max-pages", "2", "--limit", "3"]);
  assert.equal(cfg.site, "oefa");
  assert.equal(cfg.crawl.maxPages, 2);
  assert.equal(cfg.crawl.limit, 3);
});

test("parses --min-delay and --max-retries", () => {
  const cfg = loadConfig(["--min-delay", "700", "--max-retries", "8"]);
  assert.equal(cfg.minRequestDelayMs, 700);
  assert.equal(cfg.maxRetries, 8);
});

test("supports --flag=value form", () => {
  const cfg = loadConfig(["--site=oefa", "--max-pages=5"]);
  assert.equal(cfg.site, "oefa");
  assert.equal(cfg.crawl.maxPages, 5);
});

test("parses boolean flags", () => {
  const cfg = loadConfig(["--retry", "--skip-pdfs"]);
  assert.equal(cfg.crawl.retry, true);
  assert.equal(cfg.crawl.skipPdfs, true);
});

test("defaults: PJ site, no page/doc limits, retry off", () => {
  const cfg = loadConfig([]);
  assert.equal(cfg.site, "jurisprudencia-pj");
  assert.equal(cfg.crawl.maxPages, undefined);
  assert.equal(cfg.crawl.limit, undefined);
  assert.equal(cfg.crawl.retry, false);
});

test("tolerates an explicit -- separator token", () => {
  const cfg = loadConfig(["--", "--site", "oefa", "--max-pages", "1"]);
  assert.equal(cfg.site, "oefa");
  assert.equal(cfg.crawl.maxPages, 1);
});

test("THROWS on bare positional args (PowerShell dropped the --)", () => {
  // This is exactly what reached the process when `npm run scrape -- --site
  // jurisprudencia-pj --max-pages 2 --limit 3` was run in PowerShell.
  assert.throws(
    () => loadConfig(["jurisprudencia-pj", "2", "3", "700"]),
    /Unrecognized argument/,
  );
});

test("THROWS on an unknown flag (typo protection)", () => {
  assert.throws(() => loadConfig(["--max-page", "2"]), /Unknown flag/);
});

test("zero/invalid limits are treated as no limit", () => {
  const cfg = loadConfig(["--max-pages", "0", "--limit", "-5"]);
  assert.equal(cfg.crawl.maxPages, undefined);
  assert.equal(cfg.crawl.limit, undefined);
});
