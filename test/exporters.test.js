import test from "node:test";
import assert from "node:assert/strict";
import { createDocumentExport, createExcelExport, createSpreadsheetExport, createStrategyPdfRequest } from "../public/exporters.js";

const strategy = {
  title: "Launch <script>alert(1)</script>",
  summary: "Safe summary",
  sections: [{ title: "Positioning", content: "Premium & useful", bullets: ["Clear promise"] }],
  priorities: [{ title: "Validate", description: "Test demand", priority: "high" }],
  actionPlan: [{ phase: "Week 1", actions: ["Launch test"], expectedOutcome: "Baseline" }],
  kpis: [{ name: "Qualified leads", reason: "Measures demand", target: "20" }],
  risks: [{ risk: "Low response", mitigation: "Test a second message" }],
  nextSteps: ["Approve the pilot"],
};

test("document export escapes untrusted strategy content", () => {
  const file = createDocumentExport(strategy);
  assert.equal(file.extension, "html");
  assert.doesNotMatch(file.content, /<script>alert/);
  assert.match(file.content, /&lt;script&gt;alert/);
  assert.match(file.content, /Premium &amp; useful/);
});

test("spreadsheet export keeps action-plan, priority, KPI, and risk rows separate", () => {
  const file = createSpreadsheetExport(strategy);
  assert.equal(file.extension, "csv");
  assert.match(file.content, /"Prioritet"/);
  assert.match(file.content, /"Fəaliyyət planı"/);
  assert.match(file.content, /"KPI"/);
  assert.match(file.content, /"Risk"/);
});

test("Excel export creates separate worksheets for strategy, execution, and metrics", () => {
  const file = createExcelExport(strategy);
  assert.equal(file.extension, "xls");
  assert.match(file.content, /Worksheet ss:Name="Strategiya"/);
  assert.match(file.content, /Worksheet ss:Name="İcra planı"/);
  assert.match(file.content, /Worksheet ss:Name="KPI və risklər"/);
  assert.doesNotMatch(file.content, /<script>alert/);
});

test("Build PDF export sends the strategy sections as plain data", () => {
  const request = createStrategyPdfRequest(strategy, "az");
  assert.equal(request.language, "az");
  assert.equal(request.strategy.title, strategy.title);
  for (const key of ["sections", "priorities", "actionPlan", "kpis", "risks", "nextSteps"]) {
    assert.deepEqual(JSON.parse(JSON.stringify(request.strategy[key])), strategy[key]);
  }
});

test("exporters include sanitized verified web sources when present and block unsafe URLs or raw redirect strings", () => {
  const groundedStrategy = {
    ...strategy,
    orchestration: {
      searchGrounded: true,
      sources: [
        { title: "reuters.com", url: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZIYQE12345" },
        { title: "Central Bank Report <script>", url: "https://cbar.az/report-2026" },
        { title: "Evil XSS", url: "javascript:alert(1)" },
        { title: "Credential Leak", url: "https://user:pass@example.com/secret" },
      ],
    },
  };

  const request = createStrategyPdfRequest(groundedStrategy);
  assert.deepEqual(request.sources, [
    { index: 0, title: "reuters.com", url: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZIYQE12345" },
    { index: 1, title: "Central Bank Report <script>", url: "https://cbar.az/report-2026" },
  ]);

  const doc = createDocumentExport(groundedStrategy);
  assert.match(doc.content, /İstifadə olunan mənbələr/);
  assert.match(doc.content, /reuters\.com/);
  assert.match(doc.content, /Central Bank Report &lt;script&gt;<\/a> \(cbar\.az\)/);
  assert.doesNotMatch(doc.content, /javascript:alert|user:pass/);
});

test("web evidence keeps its own safe source across export formats", () => {
  const report = {
    ...strategy,
    orchestration: {
      sources: [{ title: "Discarded", url: "javascript:alert(1)" }, { title: "Official", url: "https://example.org/report" }],
      evidence: [
        { text: "<img> verified segment", sourceIndices: [1] },
        { text: "Discard this unsupported statement", sourceIndices: [0] },
      ],
    },
  };
  const pdf = createStrategyPdfRequest(report);
  assert.deepEqual(pdf.evidence, [{ text: "<img> verified segment", sourceIndices: [1] }]);
  assert.deepEqual(pdf.sources, [{ index: 1, title: "Official", url: "https://example.org/report" }]);
  for (const content of [
    createDocumentExport(report).content,
    createSpreadsheetExport(report).content, createExcelExport(report).content,
  ]) {
    assert.match(content, /verified segment/);
    assert.match(content, /https:\/\/example\.org\/report/);
    assert.doesNotMatch(content, /Discard this|javascript:alert/);
  }
});
