/**
 * CLI entry point.
 *
 * Loads configuration (defaults + env + flags), builds the resilient HTTP
 * client and persistence layer, selects the site adapter, and runs the crawl
 * (or the retry pass).
 *
 * Usage examples:
 *   npm run scrape -- --site oefa --max-pages 2
 *   npm run scrape -- --site oefa --min-delay 1500
 *   npm run retry  -- --site oefa
 */

import { loadConfig, type ScraperConfig } from "./config";
import { HttpClient } from "./core/http-client";
import { Persistence } from "./core/persistence";
import { Orchestrator } from "./orchestrator";
import { OefaAdapter } from "./sites/oefa/adapter";
import { JurisprudenciaPjAdapter } from "./sites/jurisprudencia-pj/adapter";
import type { SiteAdapter } from "./types";
import { logger } from "./core/logger";

/** Instantiate the adapter selected by configuration. */
function createAdapter(
  config: ScraperConfig,
  http: HttpClient,
): SiteAdapter {
  switch (config.site) {
    case "oefa":
      return new OefaAdapter(http, config);
    case "jurisprudencia-pj":
      return new JurisprudenciaPjAdapter(http, config);
    default:
      throw new Error(`Unknown site: ${config.site}`);
  }
}

async function main(): Promise<void> {
  const config = loadConfig();
  logger.info(
    `Starting scraper: site=${config.site} ` +
      `minDelay=${config.minRequestDelayMs}ms maxRetries=${config.maxRetries} ` +
      `${config.crawl.retry ? "(retry mode)" : ""}`,
  );
  logger.debug(`Target URL: ${config.baseUrl}`);

  const http = new HttpClient(config);
  const persistence = new Persistence(config);
  const adapter = createAdapter(config, http);
  const orchestrator = new Orchestrator(adapter, persistence, config);

  await orchestrator.run();
  logger.info("Done.");
}

main().catch((err) => {
  logger.error(
    `Fatal: ${err instanceof Error ? err.stack ?? err.message : String(err)}`,
  );
  process.exit(1);
});
