/**
 * Site adapter for the OEFA "Repositorio Digital" — Resoluciones del Tribunal
 * de Fiscalización Ambiental (`publico.oefa.gob.pe/repdig/consulta/consultaTfa.xhtml`).
 *
 * This portal is a JSF 2 / PrimeFaces 6 (Mojarra) application. Discovered flow:
 *   1. GET the page   -> obtain JSESSIONID + ViewState. The table starts empty.
 *   2. POST "Buscar"  -> a PrimeFaces partial/ajax submit with empty filters
 *                        loads all records (thousands) and refreshes ViewState.
 *   3. POST paginate  -> a PrimeFaces DataTable pagination partial request
 *                        (source=dt, first, rows, page) returns the next page's
 *                        rows as re-rendered HTML inside the partial-response.
 *   4. Each row's "Archivo" cell holds a Mojarra link carrying `param_uuid`;
 *      POSTing that uuid (full form submit) streams the PDF back with a
 *      `Content-Disposition` filename.
 *
 * All JSF field names / selectors specific to this site live here; the core and
 * orchestrator depend only on the `SiteAdapter` interface.
 */

import * as cheerio from "cheerio";

import type { DocumentRecord, PageResult, SiteAdapter } from "../../types";
import type { ScraperConfig } from "../../config";
import type { HttpClient } from "../../core/http-client";
import { logger } from "../../core/logger";
import {
  extractViewState,
  isViewExpired,
  filenameFromContentDisposition,
} from "../jsf-utils";

/** JSF component ids and form field names for this view. */
const FORM = "listarDetalleInfraccionRAAForm";
const IDS = {
  form: FORM,
  search: `${FORM}:btnBuscar`,
  dataTable: `${FORM}:dt`,
  dataTableBody: `${FORM}:dt_data`,
  listContainer: `${FORM}:pgLista`,
  // Filter inputs (kept empty to return the full result set).
  filters: {
    nroExp: `${FORM}:txtNroexp`,
    administrado: `${FORM}:j_idt21`,
    unidad: `${FORM}:j_idt25`,
    sector: `${FORM}:idsector`,
    nroResolucion: `${FORM}:j_idt34`,
  },
} as const;

const ROWS_PER_PAGE = 10;

export class OefaAdapter implements SiteAdapter {
  readonly name = "oefa";

  private readonly http: HttpClient;
  private readonly baseUrl: string;
  private viewState = "";
  private totalRecords = 0;
  private searched = false;

  constructor(http: HttpClient, config: ScraperConfig) {
    this.http = http;
    this.baseUrl = config.baseUrl;
  }

  /** Number of pages inferred from the last known record count. */
  get pageCount(): number {
    return Math.ceil(this.totalRecords / ROWS_PER_PAGE);
  }

  /** GET the base page to establish the session and initial ViewState. */
  async init(): Promise<void> {
    const res = await this.http.get<string>(this.baseUrl, {
      responseType: "text",
    });
    const vs = extractViewState(res.data);
    if (!vs) {
      throw new Error(
        `OEFA init: could not find ViewState at ${this.baseUrl} ` +
          `(status ${res.status}); page structure not recognized`,
      );
    }
    this.viewState = vs;
    logger.info("OEFA session initialized (ViewState acquired)");
  }

  /** Shared filter fields (empty) included in every form submission. */
  private filterFields(): Record<string, string> {
    return {
      [IDS.filters.nroExp]: "",
      [IDS.filters.administrado]: "",
      [IDS.filters.unidad]: "",
      [IDS.filters.sector]: "",
      [IDS.filters.nroResolucion]: "",
    };
  }

  /**
   * Run the "Buscar" partial submit with empty filters to load all records.
   * Populates `totalRecords` and returns the first page's rendered HTML.
   */
  private async runSearch(): Promise<string> {
    const body = new URLSearchParams({
      "javax.faces.partial.ajax": "true",
      "javax.faces.source": IDS.search,
      "javax.faces.partial.execute": "@all",
      "javax.faces.partial.render": `${IDS.listContainer} ${IDS.filters.nroExp}`,
      [IDS.search]: IDS.search,
      [IDS.form]: IDS.form,
      ...this.filterFields(),
      "javax.faces.ViewState": this.viewState,
    });

    const res = await this.postForm(body, "OEFA search");
    this.refreshViewState(res.data);
    this.totalRecords = this.readTotalRecords(res.data) ?? 0;
    this.searched = true;
    logger.info(
      `OEFA search complete: ${this.totalRecords} records across ${this.pageCount} pages`,
    );
    return res.data;
  }

  /**
   * Request a specific DataTable page via a PrimeFaces pagination partial
   * submit. Returns the re-rendered table HTML from the partial-response.
   */
  private async paginate(pageIndex: number): Promise<string> {
    const first = pageIndex * ROWS_PER_PAGE;
    const body = new URLSearchParams({
      "javax.faces.partial.ajax": "true",
      "javax.faces.source": IDS.dataTable,
      "javax.faces.partial.execute": IDS.dataTable,
      "javax.faces.partial.render": IDS.dataTable,
      [`${IDS.dataTable}_pagination`]: "true",
      [`${IDS.dataTable}_first`]: String(first),
      [`${IDS.dataTable}_rows`]: String(ROWS_PER_PAGE),
      [`${IDS.dataTable}_encodeFeature`]: "true",
      [IDS.form]: IDS.form,
      ...this.filterFields(),
      "javax.faces.ViewState": this.viewState,
    });

    const res = await this.postForm(body, `OEFA page ${pageIndex}`);
    this.refreshViewState(res.data);
    return res.data;
  }

  /**
   * Fetch and parse one page of results. Page 0 triggers the initial search;
   * subsequent pages use DataTable pagination.
   */
  async listPage(pageIndex: number): Promise<PageResult> {
    const html = !this.searched
      ? await this.runSearch()
      : await this.paginate(pageIndex);

    const records = this.parseRows(html);
    const hasNextPage = pageIndex + 1 < this.pageCount;
    return { pageIndex, records, hasNextPage };
  }

  /**
   * Parse document rows out of either the full HTML page or a partial-response
   * containing the re-rendered DataTable body.
   */
  private parseRows(markup: string): DocumentRecord[] {
    const $ = cheerio.load(markup);
    const rows = $(`#${cssEscape(IDS.dataTableBody)} > tr[data-ri]`);
    const records: DocumentRecord[] = [];

    rows.each((_i, tr) => {
      const cells = $(tr).find("> td");
      if (cells.length < 7) return; // skip "empty message" rows

      const expediente = text($, cells.eq(1));
      const administrado = text($, cells.eq(2));
      const unidad = text($, cells.eq(3));
      const sector = text($, cells.eq(4));
      const resolucion = text($, cells.eq(5));

      const pdfLink = extractPdfLink($, cells.eq(6));
      const uuid = pdfLink?.uuid;
      // Stable id: prefer the PDF uuid, fall back to the resolution number.
      const id = uuid ?? slug(resolucion) ?? slug(expediente) ?? "";
      if (!id) return;

      records.push({
        id,
        title: resolucion || expediente,
        organization: sector,
        subject: unidad,
        detailUrl: undefined,
        pdfUrl: uuid, // resolved to bytes later via resolvePdf
        extra: {
          expediente,
          administrado,
          unidadFiscalizable: unidad,
          sector,
          nroResolucion: resolucion,
          ...(uuid ? { pdfUuid: uuid } : {}),
          ...(pdfLink?.componentId ? { pdfCompId: pdfLink.componentId } : {}),
        },
      });
    });

    return records;
  }

  /**
   * Download a document's PDF via a full (non-ajax) form submit carrying its
   * `param_uuid`. Returns the bytes, or `null` if the document has no PDF.
   */
  async resolvePdf(doc: DocumentRecord): Promise<Buffer | null> {
    const uuid = doc.extra?.pdfUuid ?? doc.pdfUrl;
    const compId = doc.extra?.pdfCompId;
    if (!uuid || !compId) return null;

    // The OEFA backend only streams the PDF when the row-specific Mojarra
    // command component id is present alongside param_uuid (verified: uuid
    // alone returns the HTML page, not the file). Both are captured per row.
    const body = new URLSearchParams({
      [IDS.form]: IDS.form,
      ...this.filterFields(),
      [compId]: compId,
      param_uuid: uuid,
      "javax.faces.ViewState": this.viewState,
    });

    const res = await this.http.post<Buffer>(this.baseUrl, body.toString(), {
      responseType: "arraybuffer",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/pdf,application/octet-stream,*/*",
      },
    });

    const buffer = Buffer.from(res.data);
    if (!looksLikePdf(buffer)) {
      const disposition = res.headers?.["content-disposition"] as
        | string
        | undefined;
      logger.warn(
        `OEFA PDF for ${doc.id}: unexpected response ` +
          `(status ${res.status}, ${buffer.length} bytes, ` +
          `disposition=${disposition ?? "none"})`,
      );
      return null;
    }

    // Prefer the server-provided filename when present.
    const serverName = filenameFromContentDisposition(
      res.headers?.["content-disposition"] as string | undefined,
    );
    if (serverName) doc.extra = { ...doc.extra, serverFileName: serverName };

    return buffer;
  }

  // ---------------------------------------------------------------------------
  // Internal helpers.
  // ---------------------------------------------------------------------------

  /** POST a form body, recovering once from an expired JSF view. */
  private async postForm(body: URLSearchParams, describe: string) {
    const res = await this.http.post<string>(this.baseUrl, body.toString(), {
      responseType: "text",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Faces-Request": "partial/ajax",
        "X-Requested-With": "XMLHttpRequest",
      },
    });

    if (isViewExpired(res.data)) {
      logger.warn(`${describe}: JSF view expired; re-initializing session`);
      await this.init();
      // Caller should retry; signal by throwing a typed marker.
      throw new ViewExpiredError(describe);
    }
    return res;
  }

  private refreshViewState(responseBody: string): void {
    const vs = extractViewState(responseBody);
    if (vs) this.viewState = vs;
  }

  private readTotalRecords(responseBody: string): number | null {
    const match = responseBody.match(/\(([\d.,]+)\s+registros?\)/i);
    if (!match) return null;
    const value = Number.parseInt(match[1].replace(/[.,]/g, ""), 10);
    return Number.isFinite(value) ? value : null;
  }
}

/** Thrown internally when a JSF view expired and the session was refreshed. */
export class ViewExpiredError extends Error {
  constructor(context: string) {
    super(`JSF view expired during: ${context}`);
    this.name = "ViewExpiredError";
  }
}

// -----------------------------------------------------------------------------
// Small pure helpers.
// -----------------------------------------------------------------------------

/** Collapse whitespace in a cell's text content. */
function text($: cheerio.CheerioAPI, cell: cheerio.Cheerio<any>): string {
  return $(cell).text().replace(/\s+/g, " ").trim();
}

/**
 * Extract both the Mojarra command component id and the `param_uuid` from the
 * "Archivo" cell's download link. Both are required to fetch the PDF.
 *
 * The onclick looks like:
 *   mojarra.jsfcljs(form,{'<compId>':'<compId>','param_uuid':'<uuid>'},'')
 */
function extractPdfLink(
  $: cheerio.CheerioAPI,
  cell: cheerio.Cheerio<any>,
): { componentId: string; uuid: string } | undefined {
  const onclick = $(cell).find("a[onclick]").attr("onclick") ?? "";
  const uuidMatch = onclick.match(/'param_uuid'\s*:\s*'([0-9a-fA-F-]+)'/);
  if (!uuidMatch) return undefined;
  const compMatch = onclick.match(
    /\{\s*'([^']+)'\s*:\s*'[^']*'\s*,\s*'param_uuid'/,
  );
  if (!compMatch) return undefined;
  return { componentId: compMatch[1], uuid: uuidMatch[1] };
}

/** Turn arbitrary text into a compact ascii-ish slug for use as an id. */
function slug(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const s = value
    .normalize("NFKD")
    .replace(/[^\w-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  return s || undefined;
}

/** Escape a JSF id (contains ':') for use inside a CSS selector. */
function cssEscape(id: string): string {
  return id.replace(/:/g, "\\:");
}

/** True if the buffer starts with the PDF magic number. */
function looksLikePdf(buffer: Buffer): boolean {
  return buffer.length >= 5 && buffer.subarray(0, 5).toString("latin1") === "%PDF-";
}
