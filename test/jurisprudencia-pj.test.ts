/**
 * Tests for the Poder Judicial adapter's pure helper: unescaping the
 * double-escaped values found in the RichFaces onclick JSON.
 *
 * In the raw HTML these values are escaped twice — as an HTML attribute and as
 * a JS string — so dashes arrive as `-` (with doubled backslashes) and
 * slashes as `\/`. Getting this wrong left artifacts like `48720d72\-233f` and
 * `26\/06\/2026` in the output, which these tests lock down.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { unescapeJsfValue } from "../src/sites/jurisprudencia-pj/adapter";

test("decodes \\u002D escaped dashes in a UUID", () => {
  // As seen in the raw HTML after HTML-entity decoding: doubled backslashes.
  const raw = "48720d72\\u002D233f\\u002D42fa";
  assert.equal(unescapeJsfValue(raw), "48720d72-233f-42fa");
});

test("decodes escaped slashes in a date", () => {
  const raw = "26\\/06\\/2026";
  assert.equal(unescapeJsfValue(raw), "26/06/2026");
});

test("handles an odd number of leading backslashes before a slash", () => {
  // Real payloads showed sequences like 26\\\/06 that broke a naive replace.
  assert.equal(unescapeJsfValue("26\\\\\\/06"), "26/06");
});

test("leaves clean text untouched (just trims)", () => {
  assert.equal(unescapeJsfValue("  Ejecutoria Suprema  "), "Ejecutoria Suprema");
});

test("decodes a mixed real-world value", () => {
  assert.equal(unescapeJsfValue("Casaci\\u00F3n 040806\\u002D2023"), "Casación 040806-2023");
});
