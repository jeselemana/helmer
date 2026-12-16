import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { prepareUploadedContext } from "../src/services/artifacts/upload-context.js";
import { askRequestSchema } from "../src/http/ask-request.js";

test("Ask can read uploaded Word and Excel files without calling a generation service", async () => {
  const docx = new JSZip();
  docx.file("[Content_Types].xml", "<Types/>");
  docx.file("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Bakı report</w:t></w:r></w:p></w:body></w:document>');
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Forecast");
  sheet.addRow(["Amount", 10]);
  sheet.addRow(["Total", { formula: "SUM(B1:B1)", result: 10 }]);

  const files = /** @type {const} */ ([
    ["report.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", await docx.generateAsync({ type: "nodebuffer" }), /Bakı report/],
    ["forecast.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", Buffer.from(await workbook.xlsx.writeBuffer()), /SUM\(B1:B1\).*10/],
  ]);
  for (const [name, type, buffer, expected] of files) {
    const file = { name, type, size: buffer.length, data: buffer.toString("base64") };
    assert.match((await prepareUploadedContext(file)).textContent, expected);
  }
});

test("Ask's strict schema accepts hosted search and rejects retired generation parameters", () => {
  const payload = { messages: [{ role: "user", content: "Check current public sources" }], requireWebSearch: true };
  assert.equal(askRequestSchema.safeParse(payload).success, true);
  assert.equal(askRequestSchema.safeParse({ ...payload, pluginIds: ["word"] }).success, false);
  assert.equal(askRequestSchema.safeParse({ ...payload, artifactId: "7b926646-c9c2-47e8-bc4d-ba957a27fce4" }).success, false);
});
