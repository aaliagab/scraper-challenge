/**
 * Persistence layer.
 *
 * Responsible for everything that touches disk:
 *   - the structured dataset (JSON) merged by stable id,
 *   - a derived CSV view,
 *   - the failed-documents ledger (for a retry pass),
 *   - the last-completed page cursor (for resuming),
 *   - saving downloaded PDF bytes,
 *   - filesystem-safe descriptive filenames.
 *
 * The whole output tree lives under `config.outputDir` and is git-ignored.
 */

import * as fs from "fs";
import * as path from "path";

import type { DocumentRecord, FailedDocument } from "../types";
import type { ScraperConfig } from "../config";
import { logger } from "./logger";

interface CrawlState {
  /** Zero-based index of the last fully processed page. */
  lastCompletedPage: number;
}

export class Persistence {
  private readonly dataDir: string;
  private readonly pdfDir: string;
  private readonly documentsJsonPath: string;
  private readonly documentsCsvPath: string;
  private readonly failedPath: string;
  private readonly statePath: string;

  constructor(config: ScraperConfig) {
    const root = config.outputDir;
    this.dataDir = path.join(root, "data");
    this.pdfDir = path.join(root, "pdfs");
    this.documentsJsonPath = path.join(this.dataDir, "documents.json");
    this.documentsCsvPath = path.join(this.dataDir, "documents.csv");
    this.failedPath = path.join(root, "failed.json");
    this.statePath = path.join(root, "state.json");

    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.pdfDir, { recursive: true });
  }

  // ---------------------------------------------------------------------------
  // Document dataset (JSON + CSV), merged by stable id.
  // ---------------------------------------------------------------------------

  /** Load previously saved records, keyed by id, for merge/resume. */
  loadDocuments(): Map<string, DocumentRecord> {
    const map = new Map<string, DocumentRecord>();
    if (!fs.existsSync(this.documentsJsonPath)) return map;
    try {
      const raw = fs.readFileSync(this.documentsJsonPath, "utf8");
      const parsed = JSON.parse(raw) as DocumentRecord[];
      for (const record of parsed) {
        if (record && typeof record.id === "string") map.set(record.id, record);
      }
    } catch (err) {
      logger.warn(
        `Could not parse existing documents.json; starting fresh: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    return map;
  }

  /** Write the full dataset to JSON and its derived CSV view. */
  saveDocuments(records: Map<string, DocumentRecord> | DocumentRecord[]): void {
    const list = Array.isArray(records) ? records : [...records.values()];
    fs.writeFileSync(
      this.documentsJsonPath,
      JSON.stringify(list, null, 2),
      "utf8",
    );
    fs.writeFileSync(this.documentsCsvPath, toCsv(list), "utf8");
  }

  // ---------------------------------------------------------------------------
  // Failed-documents ledger.
  // ---------------------------------------------------------------------------

  /** Load the failed-documents ledger (empty if none). */
  loadFailed(): FailedDocument[] {
    if (!fs.existsSync(this.failedPath)) return [];
    try {
      const raw = fs.readFileSync(this.failedPath, "utf8");
      return JSON.parse(raw) as FailedDocument[];
    } catch {
      return [];
    }
  }

  /** Persist the failed-documents ledger, de-duplicated by id. */
  saveFailed(failed: FailedDocument[]): void {
    const byId = new Map<string, FailedDocument>();
    for (const entry of failed) byId.set(entry.id, entry);
    fs.writeFileSync(
      this.failedPath,
      JSON.stringify([...byId.values()], null, 2),
      "utf8",
    );
  }

  // ---------------------------------------------------------------------------
  // Resume cursor.
  // ---------------------------------------------------------------------------

  /** Read the last-completed page index, or -1 if there is no saved state. */
  loadLastCompletedPage(): number {
    if (!fs.existsSync(this.statePath)) return -1;
    try {
      const raw = fs.readFileSync(this.statePath, "utf8");
      const state = JSON.parse(raw) as CrawlState;
      return Number.isInteger(state.lastCompletedPage)
        ? state.lastCompletedPage
        : -1;
    } catch {
      return -1;
    }
  }

  /** Persist the last-completed page index for resuming. */
  saveLastCompletedPage(pageIndex: number): void {
    const state: CrawlState = { lastCompletedPage: pageIndex };
    fs.writeFileSync(this.statePath, JSON.stringify(state, null, 2), "utf8");
  }

  // ---------------------------------------------------------------------------
  // PDF files.
  // ---------------------------------------------------------------------------

  /** Absolute path where a document's PDF would be stored. */
  pdfPathFor(fileName: string): string {
    return path.join(this.pdfDir, fileName);
  }

  /** True if a PDF with the given filename already exists on disk. */
  pdfExists(fileName: string): boolean {
    return fs.existsSync(this.pdfPathFor(fileName));
  }

  /** Write PDF bytes to disk under the organized PDF folder. */
  savePdf(fileName: string, bytes: Buffer): void {
    fs.writeFileSync(this.pdfPathFor(fileName), bytes);
  }

  /** Save an offending HTML page for later inspection when parsing fails. */
  saveDebugHtml(name: string, html: string): string {
    const debugDir = path.join(this.dataDir, "debug");
    fs.mkdirSync(debugDir, { recursive: true });
    const target = path.join(debugDir, `${sanitizeFileName(name)}.html`);
    fs.writeFileSync(target, html, "utf8");
    return target;
  }
}

// -----------------------------------------------------------------------------
// Standalone helpers.
// -----------------------------------------------------------------------------

/** Matches characters that are illegal in filenames on Windows/POSIX. */
const ILLEGAL_FILENAME_CHARS = /[/\\?%*:|"<>]/g;
/** Matches ASCII control characters (0x00-0x1F and 0x7F). */
const CONTROL_CHARS = new RegExp("[\x00-\x1f\x7f]", "g");

/**
 * Sanitize an arbitrary string into a filesystem-safe slug.
 * Removes illegal and control characters and collapses whitespace to `_`.
 */
export function sanitizeFileName(input: string): string {
  return input
    .normalize("NFKD")
    .replace(ILLEGAL_FILENAME_CHARS, " ")
    .replace(CONTROL_CHARS, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\s/g, "_")
    .slice(0, 120);
}

/**
 * Build a descriptive, collision-free PDF filename from a document's metadata.
 * Falls back gracefully when descriptive fields are missing, always suffixing
 * with the stable id.
 */
export function buildPdfFileName(doc: DocumentRecord): string {
  const descriptiveParts = [doc.date, doc.title ?? doc.subject]
    .filter((part): part is string => Boolean(part && part.trim()))
    .map((part) => part.trim());
  const descriptive = descriptiveParts.join("_");
  const base = descriptive ? `${descriptive}_${doc.id}` : doc.id;
  return `${sanitizeFileName(base)}.pdf`;
}

/** Escape a single CSV field per RFC 4180 (quote if it contains , " or newline). */
function csvField(value: unknown): string {
  const str = value === undefined || value === null ? "" : String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/** Serialize document records to a flat CSV string with a header row. */
export function toCsv(records: DocumentRecord[]): string {
  const columns: Array<keyof DocumentRecord> = [
    "id",
    "title",
    "date",
    "organization",
    "subject",
    "detailUrl",
    "pdfUrl",
    "pdfFileName",
  ];
  const header = columns.join(",");
  const rows = records.map((record) =>
    columns.map((col) => csvField(record[col])).join(","),
  );
  return [header, ...rows].join("\r\n") + "\r\n";
}
