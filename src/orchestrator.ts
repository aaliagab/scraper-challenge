/**
 * Crawl orchestrator.
 *
 * Ties the resilient core and a site adapter together into the end-to-end flow:
 *   bootstrap -> for each page: parse rows -> persist records -> download PDFs
 *   -> advance the resume cursor.
 *
 * Cross-cutting concerns handled here:
 *   - 429 exhaustion: a skipped document is recorded in the failed ledger and
 *     the crawl continues.
 *   - Expired JSF view: the affected page is retried once after the adapter
 *     re-initializes the session.
 *   - Resumability: the last completed page is persisted; already-downloaded
 *     PDFs are skipped.
 *   - Retry mode: only the documents in the failed ledger are reattempted.
 */

import type { DocumentRecord, FailedDocument, SiteAdapter } from "./types";
import type { ScraperConfig } from "./config";
import { Persistence, buildPdfFileName } from "./core/persistence";
import { RateLimitExhaustedError } from "./core/retry";
import { ViewExpiredError } from "./sites/oefa/adapter";
import { logger } from "./core/logger";

interface CrawlStats {
  pagesProcessed: number;
  recordsExtracted: number;
  pdfsDownloaded: number;
  pdfsSkipped: number;
  failures: number;
}

export class Orchestrator {
  private readonly adapter: SiteAdapter;
  private readonly persistence: Persistence;
  private readonly config: ScraperConfig;

  private readonly documents: Map<string, DocumentRecord>;
  private readonly failed: Map<string, FailedDocument>;

  constructor(
    adapter: SiteAdapter,
    persistence: Persistence,
    config: ScraperConfig,
  ) {
    this.adapter = adapter;
    this.persistence = persistence;
    this.config = config;
    this.documents = persistence.loadDocuments();
    this.failed = new Map(
      persistence.loadFailed().map((f) => [f.id, f]),
    );
  }

  /** Entry point: dispatches to a full crawl or a retry pass. */
  async run(): Promise<void> {
    if (this.config.crawl.retry) {
      await this.runRetryPass();
    } else {
      await this.runCrawl();
    }
  }

  // ---------------------------------------------------------------------------
  // Full crawl.
  // ---------------------------------------------------------------------------

  private async runCrawl(): Promise<void> {
    const stats: CrawlStats = {
      pagesProcessed: 0,
      recordsExtracted: 0,
      pdfsDownloaded: 0,
      pdfsSkipped: 0,
      failures: 0,
    };

    await this.adapter.init();

    const resumeFrom = this.persistence.loadLastCompletedPage() + 1;
    if (resumeFrom > 0) {
      logger.info(`Resuming crawl from page ${resumeFrom}`);
    }

    let pageIndex = resumeFrom;
    let hasNext = true;

    while (hasNext) {
      if (
        this.config.crawl.maxPages !== undefined &&
        stats.pagesProcessed >= this.config.crawl.maxPages
      ) {
        logger.info(`Reached max-pages limit (${this.config.crawl.maxPages})`);
        break;
      }

      const page = await this.loadPageWithRecovery(pageIndex);
      if (!page) {
        // Unrecoverable page-level failure already logged; stop the crawl to
        // avoid silently missing a whole page of documents.
        break;
      }

      logger.info(
        `Page ${pageIndex}: ${page.records.length} records ` +
          `(hasNext=${page.hasNextPage})`,
      );

      for (const record of page.records) {
        this.mergeRecord(record);
        stats.recordsExtracted++;

        if (!this.config.crawl.skipPdfs) {
          await this.downloadPdf(record, stats);
        }

        if (
          this.config.crawl.limit !== undefined &&
          this.documents.size >= this.config.crawl.limit
        ) {
          logger.info(`Reached document limit (${this.config.crawl.limit})`);
          hasNext = false;
          break;
        }
      }

      // Persist after each page so progress is durable.
      this.flush();
      this.persistence.saveLastCompletedPage(pageIndex);
      stats.pagesProcessed++;

      if (hasNext) hasNext = page.hasNextPage;
      pageIndex++;
    }

    this.flush();
    this.logSummary(stats);
  }

  /**
   * Load a page, retrying once if the JSF view expired (the adapter refreshes
   * the session before throwing {@link ViewExpiredError}). A rate-limit
   * exhaustion at page level is treated as unrecoverable for that page.
   */
  private async loadPageWithRecovery(pageIndex: number) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await this.adapter.listPage(pageIndex);
      } catch (err) {
        if (err instanceof ViewExpiredError && attempt === 0) {
          logger.warn(`Page ${pageIndex}: retrying after view refresh`);
          continue;
        }
        if (err instanceof RateLimitExhaustedError) {
          logger.error(
            `Page ${pageIndex}: rate-limit exhausted while listing; stopping`,
          );
          return null;
        }
        throw err;
      }
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Retry pass over the failed ledger.
  // ---------------------------------------------------------------------------

  private async runRetryPass(): Promise<void> {
    const pending = [...this.failed.values()];
    if (pending.length === 0) {
      logger.info("Retry mode: failed ledger is empty, nothing to do");
      return;
    }
    logger.info(`Retry mode: reattempting ${pending.length} failed document(s)`);

    await this.adapter.init();
    const stats: CrawlStats = {
      pagesProcessed: 0,
      recordsExtracted: 0,
      pdfsDownloaded: 0,
      pdfsSkipped: 0,
      failures: 0,
    };

    for (const entry of pending) {
      const record = this.documents.get(entry.id);
      if (!record) {
        logger.warn(
          `Retry: no stored metadata for ${entry.id}; cannot reattempt`,
        );
        continue;
      }
      await this.downloadPdf(record, stats, /* isRetry */ true);
    }

    this.flush();
    this.logSummary(stats);
  }

  // ---------------------------------------------------------------------------
  // Shared helpers.
  // ---------------------------------------------------------------------------

  /** Merge a record into the in-memory dataset by stable id. */
  private mergeRecord(record: DocumentRecord): void {
    const existing = this.documents.get(record.id);
    this.documents.set(record.id, existing ? { ...existing, ...record } : record);
  }

  /**
   * Download a document's PDF, skipping if already on disk. On rate-limit
   * exhaustion the document is recorded in the failed ledger and the crawl
   * continues; on success a prior failed entry is cleared.
   */
  private async downloadPdf(
    record: DocumentRecord,
    stats: CrawlStats,
    isRetry = false,
  ): Promise<void> {
    const fileName = buildPdfFileName(record);
    record.pdfFileName = fileName;

    if (this.persistence.pdfExists(fileName)) {
      stats.pdfsSkipped++;
      logger.debug(`PDF already present, skipping: ${fileName}`);
      if (isRetry) this.clearFailure(record.id);
      return;
    }

    try {
      const bytes = await this.adapter.resolvePdf(record);
      if (!bytes) {
        logger.debug(`No PDF for document ${record.id}`);
        this.clearFailure(record.id);
        return;
      }
      this.persistence.savePdf(fileName, bytes);
      stats.pdfsDownloaded++;
      logger.info(`Downloaded PDF (${bytes.length} bytes): ${fileName}`);
      this.clearFailure(record.id);
    } catch (err) {
      if (err instanceof RateLimitExhaustedError) {
        this.recordFailure(record, "rate-limit-exhausted", err);
        stats.failures++;
        logger.warn(
          `Document ${record.id}: rate-limit exhausted; recorded for retry`,
        );
        return;
      }
      // Unexpected error: record it too, but keep going.
      this.recordFailure(
        record,
        "download-error",
        err instanceof Error ? err : new Error(String(err)),
      );
      stats.failures++;
      logger.error(
        `Document ${record.id}: download error: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private recordFailure(
    record: DocumentRecord,
    reason: string,
    error: Error & { attempts?: number },
  ): void {
    const prior = this.failed.get(record.id);
    this.failed.set(record.id, {
      id: record.id,
      url: record.pdfUrl,
      reason,
      attempts: (prior?.attempts ?? 0) + (error.attempts ?? 1),
      lastError: error.message,
      failedAt: new Date().toISOString(),
    });
  }

  private clearFailure(id: string): void {
    if (this.failed.delete(id)) {
      logger.debug(`Cleared prior failure for ${id}`);
    }
  }

  /** Persist the dataset and the failed ledger to disk. */
  private flush(): void {
    this.persistence.saveDocuments(this.documents);
    this.persistence.saveFailed([...this.failed.values()]);
  }

  private logSummary(stats: CrawlStats): void {
    logger.info(
      "Summary: " +
        `pages=${stats.pagesProcessed} ` +
        `records=${this.documents.size} ` +
        `pdfsDownloaded=${stats.pdfsDownloaded} ` +
        `pdfsSkipped=${stats.pdfsSkipped} ` +
        `failures=${this.failed.size}`,
    );
  }
}
