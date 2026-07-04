/**
 * Shared helpers for scraping JSF / PrimeFaces (Mojarra) applications over
 * plain HTTP.
 *
 * These utilities encapsulate the mechanics common to such sites — extracting
 * the `javax.faces.ViewState`, reading values out of a PrimeFaces
 * partial-response XML, and detecting an expired view — so individual site
 * adapters stay focused on their own field names and selectors.
 */

/** Regex for the ViewState in a full HTML page. */
const VIEWSTATE_HTML =
  /name="javax\.faces\.ViewState"[^>]*value="([^"]+)"/;

/** Regex for the ViewState delivered inside a partial-response `<update>`. */
const VIEWSTATE_PARTIAL =
  /<update id="[^"]*javax\.faces\.ViewState[^"]*"><!\[CDATA\[([\s\S]*?)\]\]><\/update>/;

/** Marker text JSF emits when a view has expired. */
const VIEW_EXPIRED = /ViewExpiredException|View state could not be restored/i;

/**
 * Extract the ViewState token from either a full HTML page or a PrimeFaces
 * partial-response XML. Returns `null` if none is found.
 */
export function extractViewState(responseBody: string): string | null {
  const partial = responseBody.match(VIEWSTATE_PARTIAL);
  if (partial) return partial[1];
  const html = responseBody.match(VIEWSTATE_HTML);
  if (html) return html[1];
  return null;
}

/** True when the response indicates the JSF view/session expired. */
export function isViewExpired(responseBody: string): boolean {
  return VIEW_EXPIRED.test(responseBody);
}

/**
 * Pull the HTML payload of a specific `<update id="...">` block out of a
 * PrimeFaces partial-response. Useful to get the re-rendered DataTable markup
 * so it can be parsed with cheerio. Returns `null` if the id is absent.
 */
export function extractPartialUpdate(
  responseBody: string,
  updateId: string,
): string | null {
  const escaped = updateId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(
    `<update id="${escaped}"><!\\[CDATA\\[([\\s\\S]*?)\\]\\]></update>`,
  );
  const match = responseBody.match(re);
  return match ? match[1] : null;
}

/**
 * Parse the "(N registros)" record count PrimeFaces renders in the paginator.
 * Returns `null` if it cannot be found.
 */
export function extractTotalRecords(responseBody: string): number | null {
  const match = responseBody.match(/\(([\d.,]+)\s+registros?\)/i);
  if (!match) return null;
  const digits = match[1].replace(/[.,]/g, "");
  const value = Number.parseInt(digits, 10);
  return Number.isFinite(value) ? value : null;
}

/**
 * Decode the small set of numeric/named XML entities that appear in a
 * PrimeFaces partial-response outside of CDATA. Inside CDATA the markup is
 * already literal, so this is only needed for attribute-level values.
 */
export function decodeXmlEntities(input: string): string {
  return input
    .replace(/&#(\d+);/g, (_m, n: string) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, n: string) =>
      String.fromCharCode(parseInt(n, 16)),
    )
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/**
 * Parse a filename out of a `Content-Disposition` header, honoring both the
 * plain `filename="..."` and the RFC 5987 `filename*=UTF-8''...` forms.
 * Returns `null` when no filename is present.
 */
export function filenameFromContentDisposition(
  header: string | undefined,
): string | null {
  if (!header) return null;
  const extended = header.match(/filename\*\s*=\s*[^']*''([^;]+)/i);
  if (extended) {
    try {
      return decodeURIComponent(extended[1].trim());
    } catch {
      return extended[1].trim();
    }
  }
  const plain = header.match(/filename\s*=\s*"?([^";]+)"?/i);
  return plain ? plain[1].trim() : null;
}
