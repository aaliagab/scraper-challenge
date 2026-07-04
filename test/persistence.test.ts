/**
 * Tests for the pure persistence helpers (src/core/persistence.ts):
 * filesystem-safe filenames, descriptive PDF names, and CSV serialization.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  sanitizeFileName,
  buildPdfFileName,
  toCsv,
} from "../src/core/persistence";
import type { DocumentRecord } from "../src/types";

test("sanitizeFileName strips characters illegal on Windows/POSIX", () => {
  const out = sanitizeFileName('a/b\\c:d*e?f"g<h>i|j');
  assert.ok(!/[/\\?%*:|"<>]/.test(out), `still has illegal chars: ${out}`);
});

test("sanitizeFileName collapses whitespace to underscores", () => {
  assert.equal(sanitizeFileName("  hello   world  "), "hello_world");
});

test("sanitizeFileName preserves accented letters", () => {
  // "Apelación" must survive (it appears in real PJ filenames).
  assert.match(sanitizeFileName("Apelación 034414-2025"), /Apelaci..?n_034414-2025/);
});

test("sanitizeFileName caps length", () => {
  assert.ok(sanitizeFileName("x".repeat(500)).length <= 120);
});

test("buildPdfFileName is descriptive and id-suffixed", () => {
  const doc: DocumentRecord = {
    id: "48720d72-233f",
    title: "Apelación 034414-2025",
    date: "26/06/2026",
  };
  const name = buildPdfFileName(doc);
  assert.ok(name.endsWith(".pdf"));
  assert.ok(name.includes("48720d72-233f"), "must include the stable id");
  assert.ok(name.includes("26_06_2026"), "must include the date");
});

test("buildPdfFileName falls back to id when no descriptive fields", () => {
  const name = buildPdfFileName({ id: "abc-123" });
  assert.equal(name, "abc-123.pdf");
});

test("toCsv emits a header row and escapes commas/quotes", () => {
  const records: DocumentRecord[] = [
    {
      id: "1",
      title: "Sala, con coma",
      subject: 'texto con "comillas"',
      date: "26/06/2026",
    },
  ];
  const csv = toCsv(records);
  const lines = csv.trim().split("\r\n");
  assert.ok(lines[0].startsWith("id,title,date"), "header present");
  assert.ok(lines[1].includes('"Sala, con coma"'), "comma field quoted");
  assert.ok(lines[1].includes('"texto con ""comillas"""'), "quotes doubled");
});

test("toCsv handles an empty dataset (header only)", () => {
  const csv = toCsv([]);
  assert.ok(csv.startsWith("id,title,date"));
  assert.equal(csv.trim().split("\r\n").length, 1);
});
