import { parentPort, workerData } from "node:worker_threads";
import { applyPaidApiTestCharge } from "../../src/services/security/paid-api-tests.js";

try {
  applyPaidApiTestCharge(new Int32Array(workerData.budget), [2, 100, 100], [1, 1, 1]);
  parentPort.postMessage("reserved");
} catch (error) {
  parentPort.postMessage(error.code);
}
