import { parentPort, workerData } from "node:worker_threads";
import { validateRenderedFile } from "./renderers.js";
import { renderStrategyPDF } from "./strategy-pdf.js";

try {
  const { kind, spec } = workerData;
  if (kind !== "strategy-pdf") throw new Error("Unsupported export format");
  const buffer = await renderStrategyPDF(spec);
  await validateRenderedFile(buffer, "pdf");
  parentPort.postMessage({ buffer });
} catch (error) { parentPort.postMessage({ error: error?.message || "PDF export failed" }); }
