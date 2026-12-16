import { renderPdfReport } from "../src/services/artifacts/pdf-report.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFString, PDFHexString, decodePDFRawStream } from "pdf-lib";
import { createStrategyPdfRequest } from "../public/exporters.js";
import { createStrategyRouter } from "../src/http/strategy-router.js";
import { renderArtifact } from "../src/services/artifacts/render.js";
import { specs } from "./artifact-fixtures.js";

const PDF = PDFName.of;

test("Build PDF route returns a tagged PDF to guests and rejects unexpected fields and unsafe source links", async t => {
  const app = express();
  app.use(express.json());
  app.use("/api/strategy", createStrategyRouter({}));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const payload = createStrategyPdfRequest({
    title: "İnkişaf strategiyası", summary: "<script> does not run in PDF text.", nextSteps: ["Sınağı tamamlayın."],
    orchestration: {
      sources: [
        { title: "Mənbə", url: "https://example.org/market" },
        { title: "Archive", url: "http://example.org/archive" },
      ],
    },
  }, "az");
  const request = body => fetch(`http://127.0.0.1:${server.address().port}/api/strategy/export/pdf`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const invalid = await request({ ...payload, strategy: { ...payload.strategy, ownerId: "someone-else" } });
  assert.equal(invalid.status, 400);
  const unsafe = await request({ ...payload, sources: [{ index: 0, title: "Unsafe", url: "javascript:alert(1)" }] });
  assert.equal(unsafe.status, 400);
  const response = await request(payload);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/pdf");
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.match(response.headers.get("content-disposition"), /^attachment;.*\.pdf/);
  const pdf = await PDFDocument.load(await response.arrayBuffer());
  assert.equal(pdf.getTitle(), payload.strategy.title);
  assert.ok(pdf.catalog.lookup(PDF("StructTreeRoot")) instanceof PDFDict);
  const links = pdf.getPages().flatMap(page => page.node.lookupMaybe(PDF("Annots"), PDFArray)?.asArray() || [])
    .map(ref => pdf.context.lookup(ref, PDFDict).lookup(PDF("A"), PDFDict).lookup(PDF("URI"), PDFString, PDFHexString).decodeText());
  assert.deepEqual(links, ["https://example.org/market"]);
});

test("PDF renderer handles an oversized table row, paginates, embeds Unicode fonts, and renders a comparable series as vectors", async () => {
  const base = structuredClone(specs.pdf);
  base.units = [{
    heading: "Performance", level: 1, paragraphs: ["Ətraflı nəticələr və növbəti addımlar."], lists: [], pageBreak: false,
    tables: [
      { headers: ["Location", "Conversion"], rows: [["Bakı", "8%"], ["Gəncə", "5%"], ["Şəki", "11%"]] },
      { headers: ["Item", "Evidence"], rows: [["1", "Substantial detail. ".repeat(297)], ...Array.from({ length: 33 }, (_, i) => [String(i + 2), "Reference entry."])] },
      {
        headers: Array.from({ length: 12 }, (_, i) => `Detailed column heading ${i + 1}`.repeat(6)),
        rows: [Array.from({ length: 12 }, (_, i) => String(i + 1))],
      },
    ],
  }];
  const pdf = await PDFDocument.load(await renderPdfReport({
    title: base.title, header: base.header, footer: base.footer, fontSize: base.fontSize,
    blocks: base.units.flatMap(section => [
      { kind: "heading", value: section.heading, level: section.level },
      ...section.paragraphs.map(value => ({ kind: "text", value })),
      ...section.tables.map(table => ({ kind: "table", ...table, visualize: true })),
    ]),
  }));
  assert.ok(pdf.getPageCount() > 2);
  const objects = pdf.context.enumerateIndirectObjects().map(([, object]) => object);
  assert.ok(objects.some(object => object instanceof PDFDict && object.has(PDF("FontFile2"))));
  assert.ok(objects.some(object => object instanceof PDFDict && object.has(PDF("ToUnicode"))));
  const content = pdf.getPage(0).node.lookup(PDF("Contents"));
  const streams = content instanceof PDFArray ? content.asArray().map(ref => pdf.context.lookup(ref)) : [content];
  const operators = streams.filter(stream => stream instanceof PDFRawStream)
    .map(stream => Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1")).join("\n");
  assert.ok((operators.match(/ re\n(?:[^\n]+\n){0,2}f\n/g) || []).length >= 5, "table header fills and three vector bars");
  assert.doesNotMatch(operators, /\/\w+ Do\b/);
});
