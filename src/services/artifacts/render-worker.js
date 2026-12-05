import { parentPort, workerData } from "node:worker_threads";
import { renderers, validateRenderedFile } from "./renderers.js";
import { renderStrategyPDF } from "./strategy-pdf.js";

try {
  const { kind, spec } = workerData;
  const isStrategyExport = kind === "strategy-pdf";
  const buffer = await (isStrategyExport ? renderStrategyPDF(spec) : renderers[kind](spec));
  await validateRenderedFile(buffer, isStrategyExport ? "pdf" : kind);
  parentPort.postMessage({ buffer });
} catch (error) { parentPort.postMessage({ error: error.message }); }
