/**
 * Shared type definitions used across the scraper.
 *
 * Keeping these contracts in one place lets the resilient core and the
 * per-site adapters evolve independently while agreeing on the same shapes.
 */

/**
 * A single normalized jurisprudence document extracted from a result page.
 *
 * Site adapters map raw HTML rows into this shape. `id` must be stable across
 * runs so records can be merged (deduplicated) and PDFs named without
 * collisions. Optional metadata fields vary per site and may be absent.
 */
export interface DocumentRecord {
  /** Stable, site-derived unique identifier (e.g. case/record number). */
  id: string;
  /** Human-readable title or case identifier, if available. */
  title?: string;
  /** Publication or resolution date as it appears on the site. */
  date?: string;
  /** Issuing court, chamber, or organization. */
  organization?: string;
  /** Subject, matter, or short description. */
  subject?: string;
  /** Absolute or relative URL of the document detail page, if any. */
  detailUrl?: string;
  /** Resolved reference used to download the PDF, if the site exposes one. */
  pdfUrl?: string;
  /** Filename under which the PDF was (or would be) saved. */
  pdfFileName?: string;
  /** Any extra site-specific fields that do not map to the above. */
  extra?: Record<string, string>;
}

/**
 * An entry in the failed-documents ledger. Persisted so that failures survive
 * process exit and can drive a dedicated retry pass.
 */
export interface FailedDocument {
  /** Identifier of the document that could not be completed. */
  id: string;
  /** URL that failed (result page, detail, or PDF). */
  url?: string;
  /** Human-readable reason (e.g. "rate-limit-exhausted", "parse-error"). */
  reason: string;
  /** Number of attempts made before giving up. */
  attempts: number;
  /** Last error message captured. */
  lastError?: string;
  /** ISO timestamp of when the failure was recorded. */
  failedAt: string;
}

/** Result of listing a single page of documents. */
export interface PageResult {
  /** Zero-based index of the page that was processed. */
  pageIndex: number;
  /** Records extracted from this page. */
  records: DocumentRecord[];
  /** True if the site indicates at least one more page is available. */
  hasNextPage: boolean;
}

/**
 * Contract every site adapter must implement. The adapter is the only place
 * that knows JSF form fields, PrimeFaces parameters, HTML selectors, and how
 * to resolve a document's PDF. The orchestrator and core depend only on this
 * interface.
 */
export interface SiteAdapter {
  /** Short identifier of the site (used for logs and output naming). */
  readonly name: string;

  /**
   * Establish the session: fetch the base page, store cookies, and capture any
   * server-side state (e.g. JSF ViewState) needed to paginate.
   */
  init(): Promise<void>;

  /**
   * Fetch and parse a single page of results.
   *
   * @param pageIndex Zero-based page index to load.
   */
  listPage(pageIndex: number): Promise<PageResult>;

  /**
   * Download the PDF for a document and return its bytes.
   * Implementations may need to POST or follow redirects using the session.
   * Returns `null` when the document has no associated PDF.
   */
  resolvePdf(doc: DocumentRecord): Promise<Buffer | null>;
}

/** Runtime options controlling a crawl, resolved from config + CLI flags. */
export interface CrawlOptions {
  /** Stop after processing this many pages (undefined = all pages). */
  maxPages?: number;
  /** Stop after collecting this many documents (undefined = no limit). */
  limit?: number;
  /** When true, run the retry pass over the failed-documents ledger. */
  retry: boolean;
  /** When true, skip PDF downloading and only extract metadata. */
  skipPdfs: boolean;
}
