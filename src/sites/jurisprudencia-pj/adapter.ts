/**
 * Site adapter for the Poder Judicial del Perú jurisprudence portal
 * (`jurisprudencia.pj.gob.pe/jurisprudenciaweb/faces/page/resultado.xhtml`).
 *
 * This portal is a JSF 2 / **RichFaces 4.2.2** (Mojarra) application and behaves
 * very differently from the OEFA one. Reverse-engineered flow (verified
 * end-to-end against the live site):
 *
 *   1. GET inicio.xhtml            -> session cookie (JSESSIONID) + ViewState.
 *   2. POST inicio.xhtml (search)  -> the "General" tab Buscar button submits a
 *      full-page postback. The fields that actually trigger the search are the
 *      button id `formBuscador:j_idt31`, plus `forward=buscar`,
 *      `busqueda=especializada`, ordering fields, and `j_idt37=<page>`. The
 *      server responds with a 302 redirect to resultado.xhtml; following it
 *      returns the rendered results (10 per page).
 *   3. Pagination                  -> re-POST resultado.xhtml with all the
 *      results-form fields, overriding the page spinner and adding the IR
 *      button `formBuscador:j_idt447`.
 *   4. Each result exposes a direct download link
 *      `GET /jurisprudenciaweb/ServletDescarga?uuid=<UUID>` that streams the PDF
 *      using the active session. All the item metadata is carried in the item's
 *      "Ver ficha" (`j_idt491`) onclick JSON.
 *
 * Everything specific to this portal (JSF field names, selectors, the servlet
 * path) lives here; the core and orchestrator depend only on `SiteAdapter`.
 */

import * as cheerio from "cheerio";

import type { DocumentRecord, PageResult, SiteAdapter } from "../../types";
import type { ScraperConfig } from "../../config";
import type { HttpClient } from "../../core/http-client";
import { logger } from "../../core/logger";
import { extractViewState, isViewExpired } from "../jsf-utils";

const ORIGIN = "https://jurisprudencia.pj.gob.pe";
const INICIO_URL = `${ORIGIN}/jurisprudenciaweb/faces/page/inicio.xhtml`;
const RESULTADO_URL = `${ORIGIN}/jurisprudenciaweb/faces/page/resultado.xhtml`;
const SERVLET_URL = `${ORIGIN}/jurisprudenciaweb/ServletDescarga`;

const FORM = "formBuscador";
const RESULTS_PER_PAGE = 10;

/** Default search that returns the full corpus for the Supreme Court. */
interface SearchCriteria {
  /** Free-text query (empty is accepted by the portal). */
  text: string;
  /** buCorte: 1 = Corte Suprema. */
  corte: string;
}

/** Metadata carried in each result's "Ver ficha" onclick JSON. */
interface ItemParams {
  uuid: string;
  recurso?: string;
  nroexp?: string;
  pretensiones?: string;
  normaDI?: string;
  tipoResolucion?: string;
  fechaResolucion?: string;
  sala?: string;
  sumilla?: string;
  palabras?: string;
}

export class JurisprudenciaPjAdapter implements SiteAdapter {
  readonly name = "jurisprudencia-pj";

  private readonly http: HttpClient;
  private readonly criteria: SearchCriteria;

  private viewState = "";
  private totalResults = 0;
  private searched = false;
  /** HTML of the most recent results page, used to serialize the form when paginating. */
  private lastResultsHtml = "";

  constructor(http: HttpClient, config: ScraperConfig) {
    this.http = http;
    // The portal requires picking a court; default to Corte Suprema. The text
    // query can be overridden via SCRAPER_PJ_QUERY (empty returns everything
    // the portal will list for the selected court).
    this.criteria = {
      text: process.env.SCRAPER_PJ_QUERY ?? "recurso",
      corte: process.env.SCRAPER_PJ_CORTE ?? "1",
    };
    void config;
  }

  /** Total pages inferred from the last known result count. */
  get pageCount(): number {
    return Math.ceil(this.totalResults / RESULTS_PER_PAGE);
  }

  /** GET inicio.xhtml to establish the session and capture the ViewState. */
  async init(): Promise<void> {
    const res = await this.http.get<string>(INICIO_URL, { responseType: "text" });
    const vs = extractViewState(res.data);
    if (!vs) {
      throw new Error(
        `PJ init: could not find ViewState at ${INICIO_URL} ` +
          `(status ${res.status}); page structure not recognized`,
      );
    }
    this.viewState = vs;
    logger.info("PJ session initialized (ViewState acquired)");
  }

  /**
   * Fetch one page of results. Page 0 runs the initial search (POST inicio);
   * later pages re-submit the results form with the page spinner + IR button.
   */
  async listPage(pageIndex: number): Promise<PageResult> {
    const html = !this.searched
      ? await this.runSearch(pageIndex)
      : await this.paginate(pageIndex);

    const records = this.parseResults(html);
    const hasNextPage = pageIndex + 1 < this.pageCount;
    return { pageIndex, records, hasNextPage };
  }

  /** Build the inicio.xhtml search postback body for a given 1-based page. */
  private buildSearchBody(pageIndex: number): URLSearchParams {
    const body = new URLSearchParams();
    body.set(FORM, FORM);
    body.set(`${FORM}:tabpanel-value`, "general");
    body.set(`${FORM}:txtBusqueda`, this.criteria.text);
    body.set(`${FORM}:buCorte`, this.criteria.corte);
    body.set(`${FORM}:buDistrito`, "0");
    body.set(`${FORM}:buEspecialidad`, "0");
    body.set(`${FORM}:buSala`, "0");
    body.set(`${FORM}:buPretensionDelitoSupValue`, "");
    body.set(`${FORM}:buPretensionDelitoSupInput`, "");
    body.set(`${FORM}:buPretensionValue`, "");
    body.set(`${FORM}:buPretensionInput`, "");
    body.set(`${FORM}:buPalabraClaveValue`, "");
    body.set(`${FORM}:buPalabraClaveInput`, "");
    body.set(`${FORM}:buNroExpediente`, "");
    body.set(`${FORM}:buAnio`, "");
    // Buscar (General) button + the params Mojarra injects to trigger search:
    body.set(`${FORM}:j_idt31`, `${FORM}:j_idt31`);
    body.set("forward", "buscar");
    body.set("busqueda", "especializada");
    body.set(`${FORM}:j_idt34`, "21"); // order: Fecha Resolución
    body.set(`${FORM}:j_idt35`, "DESC");
    body.set(`${FORM}:j_idt36`, "Principal");
    body.set(`${FORM}:j_idt37`, String(pageIndex + 1)); // 1-based page
    body.set("javax.faces.ViewState", this.viewState);
    return body;
  }

  /**
   * Run the initial search on inicio.xhtml. The response (after the 302 redirect)
   * is the results HTML.
   *
   * The portal occasionally answers the first search of a session with an empty
   * result set (server-side search state not yet settled). When that happens
   * unexpectedly, we re-initialize the session once and retry — a fresh
   * `GET inicio.xhtml` reliably yields the populated results.
   */
  private async runSearch(pageIndex: number): Promise<string> {
    const maxAttempts = 2;
    let data = "";
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const res = await this.postForm(
        INICIO_URL,
        this.buildSearchBody(pageIndex),
        `PJ search page ${pageIndex}`,
      );
      this.refreshViewState(res.data);
      this.totalResults = this.readTotalResults(res.data) ?? 0;
      data = res.data;

      if (this.totalResults > 0 || attempt === maxAttempts) break;

      logger.warn(
        `PJ search returned 0 results (attempt ${attempt}/${maxAttempts}); ` +
          `re-initializing session and retrying`,
      );
      await this.init();
    }

    this.searched = true;
    this.lastResultsHtml = data;
    logger.info(
      `PJ search complete: ${this.totalResults} results across ${this.pageCount} pages`,
    );
    return data;
  }

  /**
   * Navigate to a page from the results view.
   *
   * On the results page, paging is a plain postback of the whole results form
   * with the page number written into the `spinner` inputs and the IR button
   * (`j_idt447`) pressed. We serialize every field of the results form from the
   * last results HTML so the postback carries the exact server-side state, then
   * override the page. (Re-issuing the inicio search with a page number does
   * NOT paginate — the server ignores it — so this form replay is required.)
   */
  private async paginate(pageIndex: number): Promise<string> {
    const body = this.serializeResultsForm(this.lastResultsHtml);
    const page = String(pageIndex + 1);
    body.set(`${FORM}:spinner`, page);
    body.set(`${FORM}:spinner2`, page);
    body.set(`${FORM}:j_idt447`, "IR"); // page-jump submit button
    body.set("javax.faces.ViewState", this.viewState);

    const res = await this.postForm(RESULTADO_URL, body, `PJ page ${pageIndex}`);
    this.refreshViewState(res.data);
    this.lastResultsHtml = res.data;
    return res.data;
  }

  /**
   * Serialize all successful controls of the results form (`#formBuscador`)
   * from a results-page HTML, so a postback reproduces the server-side state.
   * Submit/button/image inputs are skipped (the caller adds the intended one).
   */
  private serializeResultsForm(html: string): URLSearchParams {
    const $ = cheerio.load(html);
    const body = new URLSearchParams();
    $(`#${FORM.replace(/:/g, "\\:")}`)
      .find("input, select, textarea")
      .each((_i, el) => {
        const name = $(el).attr("name");
        if (!name) return;
        const type = ($(el).attr("type") || "").toLowerCase();
        if (type === "submit" || type === "button" || type === "image") return;
        if ((type === "checkbox" || type === "radio") && $(el).attr("checked") === undefined) {
          return;
        }
        let value: string;
        if ((el as { tagName?: string }).tagName === "select") {
          value =
            $(el).find("option[selected]").attr("value") ??
            $(el).find("option").first().attr("value") ??
            "";
        } else {
          value = $(el).attr("value") ?? "";
        }
        body.set(name, value);
      });
    return body;
  }

  /**
   * Parse result items. Each item's full metadata lives in the "Ver ficha"
   * (`j_idt491`) onclick JSON, which is the most reliable source; the download
   * uuid also appears in a `ServletDescarga?uuid=` link.
   */
  private parseResults(html: string): DocumentRecord[] {
    const records: DocumentRecord[] = [];
    const seen = new Set<string>();

    // Each item exposes a RichFaces.ajax(...) call carrying a JSON parameter
    // object. In the raw HTML the JSON is double-escaped: quotes appear as
    // `\&quot;`. Decode HTML entities first so quotes become `\"`, then match
    // each "parameters":{...} block (up to the "incId" that follows it).
    const decodedHtml = html
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, "&");
    const paramRegex = /\\"parameters\\"\s*:\s*\{(.*?)\}\s*,\\"incId\\"/g;
    let match: RegExpExecArray | null;
    while ((match = paramRegex.exec(decodedHtml)) !== null) {
      const params = parseItemParams(match[1]);
      if (!params || !params.uuid || seen.has(params.uuid)) continue;
      seen.add(params.uuid);

      records.push({
        id: params.uuid,
        title: [params.recurso, params.nroexp].filter(Boolean).join(" ") || params.uuid,
        date: params.fechaResolucion,
        organization: params.sala,
        subject: params.pretensiones,
        pdfUrl: `${SERVLET_URL}?uuid=${params.uuid}`,
        extra: dropEmpty({
          tipoRecurso: params.recurso,
          nroExpediente: params.nroexp,
          pretensiones: params.pretensiones,
          tipoResolucion: params.tipoResolucion,
          sala: params.sala,
          normaDerechoInterno: params.normaDI,
          sumilla: params.sumilla,
          palabrasClave: params.palabras,
        }),
      });
    }

    if (records.length === 0) {
      // Fallback: at least capture uuids from the direct download links.
      const $ = cheerio.load(html);
      $(`a[href*="ServletDescarga?uuid="]`).each((_i, a) => {
        const href = $(a).attr("href") ?? "";
        const m = href.match(/uuid=([0-9a-fA-F-]{30,})/);
        if (m && !seen.has(m[1])) {
          seen.add(m[1]);
          records.push({ id: m[1], pdfUrl: `${SERVLET_URL}?uuid=${m[1]}` });
        }
      });
    }

    return records;
  }

  /**
   * Download a document's PDF via the direct servlet. Uses the active session
   * cookie jar maintained by the HTTP client.
   */
  async resolvePdf(doc: DocumentRecord): Promise<Buffer | null> {
    const url = doc.pdfUrl ?? `${SERVLET_URL}?uuid=${doc.id}`;
    const res = await this.http.get<Buffer>(url, {
      responseType: "arraybuffer",
      headers: {
        Accept: "application/pdf,application/octet-stream,*/*",
        Referer: RESULTADO_URL,
      },
    });

    const buffer = Buffer.from(res.data);
    if (!looksLikePdf(buffer)) {
      logger.warn(
        `PJ PDF for ${doc.id}: unexpected response ` +
          `(status ${res.status}, ${buffer.length} bytes)`,
      );
      return null;
    }
    return buffer;
  }

  // ---------------------------------------------------------------------------
  // Internal helpers.
  // ---------------------------------------------------------------------------

  /**
   * POST a form body and resolve the JSF redirect manually.
   *
   * The portal answers the search POST with a 302 whose `Location` uses the
   * `http://` scheme; letting axios auto-follow it triggers an ECONNRESET
   * (the server drops the plain-HTTP hop). So we disable auto-redirects, read
   * the `Location`, force it to HTTPS, and GET it with the same session.
   */
  private async postForm(
    url: string,
    body: URLSearchParams,
    describe: string,
  ) {
    let res = await this.http.post<string>(url, body.toString(), {
      responseType: "text",
      maxRedirects: 0,
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Origin: ORIGIN,
        Referer: url,
      },
    });

    // Follow JSF redirect(s) manually, forcing HTTPS.
    let hops = 0;
    while (
      res.status >= 300 &&
      res.status < 400 &&
      res.headers?.location &&
      hops < 5
    ) {
      const location = String(res.headers.location).replace(/^http:\/\//i, "https://");
      const next = location.startsWith("http") ? location : `${ORIGIN}${location}`;
      res = await this.http.get<string>(next, {
        responseType: "text",
        maxRedirects: 0,
        headers: { Referer: RESULTADO_URL },
      });
      hops++;
    }

    if (isViewExpired(res.data)) {
      logger.warn(`${describe}: JSF view expired; re-initializing session`);
      await this.init();
      this.searched = false;
      throw new PjViewExpiredError(describe);
    }
    return res;
  }

  private refreshViewState(html: string): void {
    const vs = extractViewState(html);
    if (vs) this.viewState = vs;
  }

  private readTotalResults(html: string): number | null {
    const m = html.match(
      /total\s+de\s+[\d.,]+\s+resoluciones[^<]*?([\d.,]+)\s+resultados/i,
    );
    if (!m) return null;
    const value = Number.parseInt(m[1].replace(/[.,]/g, ""), 10);
    return Number.isFinite(value) ? value : null;
  }
}

/** Thrown internally when the JSF view expired and the session was refreshed. */
export class PjViewExpiredError extends Error {
  constructor(context: string) {
    super(`JSF view expired during: ${context}`);
    this.name = "PjViewExpiredError";
  }
}

// -----------------------------------------------------------------------------
// Pure helpers.
// -----------------------------------------------------------------------------

/**
 * Parse the item parameter object embedded in the RichFaces.ajax onclick.
 *
 * By the time this runs, HTML entities have been decoded upstream, so the block
 * looks like `\"uuid\":\"48720d72-...\",\"recurso\":\"Apelación\",...`.
 * Values additionally use JSF escaping (`-` for '-', `\/` for '/').
 */
function parseItemParams(block: string): ItemParams | null {
  const readField = (key: string): string | undefined => {
    // Match \"key\":\"value\" — value may contain escaped quotes (\").
    const re = new RegExp(`\\\\"${key}\\\\"\\s*:\\s*\\\\"((?:[^"\\\\]|\\\\.)*?)\\\\"`);
    const m = block.match(re);
    if (!m) return undefined;
    return unescapeJsfValue(m[1]);
  };

  const uuid = readField("uuid");
  if (!uuid) return null;

  return {
    uuid,
    recurso: readField("recurso"),
    nroexp: readField("nroexp"),
    pretensiones: readField("pretensiones"),
    normaDI: readField("normaDI"),
    tipoResolucion: readField("tipoResolucion"),
    fechaResolucion: readField("fechaResolucion"),
    sala: readField("sala"),
    sumilla: readField("sumilla"),
    palabras: readField("palabras"),
  };
}

/**
 * Undo the JSF/Mojarra + JS string escaping found in the onclick JSON.
 *
 * In the raw HTML, backslashes are themselves doubled (e.g. `\\u002D`, `\\\/`),
 * so we first collapse `\\` to a single `\`, then decode the `\uXXXX` code
 * points (dashes come through as `-`) and the escaped slashes/quotes.
 */
export function unescapeJsfValue(value: string): string {
  return value
    .replace(/\\+u([0-9a-fA-F]{4})/g, (_m, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\+\//g, "/") // any run of backslashes before a slash -> slash
    .replace(/\\+"/g, '"') // any run of backslashes before a quote -> quote
    .replace(/\\+/g, "") // drop any remaining escape backslashes
    .trim();
}

/** Remove undefined/empty string values from a metadata record. */
function dropEmpty(obj: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined && v !== "") out[k] = v;
  }
  return out;
}

/** True if the buffer starts with the PDF magic number. */
function looksLikePdf(buffer: Buffer): boolean {
  return buffer.length >= 5 && buffer.subarray(0, 5).toString("latin1") === "%PDF-";
}
