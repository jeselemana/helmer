import assert from "node:assert/strict";
import test from "node:test";
import { PDFDocument, PDFName, PDFDict, PDFRawStream, PDFString, PDFHexString, decodePDFRawStream } from "pdf-lib";
import { LANGUAGES } from "../public/languages.js";
import { TRANSLATIONS } from "../public/i18n.js";
import { getPresetPrompts, PRESET_PROMPTS_BY_LOCALE } from "../public/preset-prompts.js";
import {
  EXPORT_STRINGS, createDocumentExport, createExcelExport, createSpreadsheetExport, createStrategyPdfRequest,
} from "../public/exporters.js";
import { strategyPdfCopy, StrategyPdfRequestSchema, strategyPdfReport } from "../src/services/artifacts/strategy-pdf.js";
import { renderArtifact } from "../src/services/artifacts/render.js";

function checkKeys(source, target, path) {
  if (typeof source === "string") {
    assert.equal(typeof target, "string", path);
    assert.ok(target.trim(), path);
    assert.deepEqual(source.match(/\{\w+\}/g), target.match(/\{\w+\}/g), path);
    return;
  }
  assert.equal(Array.isArray(target), Array.isArray(source), path);
  assert.deepEqual(Object.keys(source).sort(), Object.keys(target).sort(), path);
  for (const key of Object.keys(source)) checkKeys(source[key], target[key], path + "." + key);
}

test("every locale provides complete preset prompts and export labels", () => {
  for (const catalog of [PRESET_PROMPTS_BY_LOCALE, EXPORT_STRINGS, strategyPdfCopy]) {
    assert.deepEqual(Object.keys(catalog).sort(), [...LANGUAGES].sort());
    for (const lang of LANGUAGES) checkKeys(catalog.az, catalog[lang], lang);
  }
  for (const mode of ["ask", "build"]) {
    for (const lang of LANGUAGES) assert.equal(getPresetPrompts(mode, lang), PRESET_PROMPTS_BY_LOCALE[lang][mode]);
    assert.equal(getPresetPrompts(mode, "__proto__"), PRESET_PROMPTS_BY_LOCALE.az[mode]);
  }
});

const strategy = {
  title: "İş & стратегия", summary: "Məqsəd: <b>result</b>",
  priorities: [{ title: "=1+1", priority: "high", description: "A & B" }],
  nextSteps: ["Test"],
};

for (const language of LANGUAGES) {
  test(`${language}: localized HTML, CSV, Excel and tagged strategy PDF without altering user content`, async () => {
    const copy = EXPORT_STRINGS[language];
    const high = TRANSLATIONS[language].ui.highPriority;
    const html = createDocumentExport(strategy, language).content;
    assert.ok(html.includes(`lang="${language}"`));
    assert.ok(html.includes(`<h2>${copy.docHeadingStrategy}</h2>`));
    assert.match(html, /&lt;b&gt;result&lt;\/b&gt;/);
    const csv = createSpreadsheetExport(strategy, language).content;
    assert.ok(csv.includes(copy.csvHeaders[0]));
    assert.ok(csv.includes(high));
    assert.match(csv, /"'=1\+1"/);
    const xml = createExcelExport(strategy, language).content;
    assert.ok(xml.includes(`ss:Name="${copy.sheetStrategy}"`));
    assert.ok(xml.includes(high));
    assert.match(xml, /A &amp; B/);

    const payload = StrategyPdfRequestSchema.parse(createStrategyPdfRequest(strategy, language));
    assert.equal(payload.language, language);
    assert.equal(payload.strategy.priorities[0].priority, "high");
    const report = strategyPdfReport(payload);
    assert.equal(report.header, strategyPdfCopy[language].report);
    const table = report.blocks.find(block => block.kind === "table");
    assert.ok(table && "rows" in table);
    assert.equal(table.rows[0][1], high);
    const pdf = await PDFDocument.load(await renderArtifact("strategy-pdf", payload));
    assert.equal(pdf.catalog.lookup(PDFName.of("Lang"), PDFString, PDFHexString).decodeText(), language);
    assert.equal(pdf.getTitle(), strategy.title);
    const maps = pdf.context.enumerateIndirectObjects()
      .map(([, object]) => object)
      .filter(obj => obj instanceof PDFDict)
      .filter(obj => obj.has(PDFName.of("ToUnicode")))
      .map(obj => Buffer.from(decodePDFRawStream(/** @type {PDFRawStream} */ (obj.lookup(PDFName.of("ToUnicode")))).decode()).toString("ascii"))
      .join("\n");
    for (const letter of ["İ", "ş", "ə", "я", ...report.header.match(/[^\x00-\x7f]/gu) || []]) {
      assert.ok(maps.toLowerCase().includes(letter.codePointAt(0).toString(16).padStart(4, "0")), letter);
    }
  });
}

test("strategy PDF language validation remains strict", () => {
  const payload = createStrategyPdfRequest(strategy, "ru");
  for (const language of ["__proto__", "de", "RU", "ru-RU", "ru\" onclick=\"test", null]) {
    assert.equal(StrategyPdfRequestSchema.safeParse({ ...payload, language }).success, false);
  }
});
