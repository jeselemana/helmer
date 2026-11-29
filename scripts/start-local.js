// Capture provider mode before loading dotenv. Local models use the existing
// explicit paid-test opt-in and a credential distinct from the deployment key.
import "../src/services/security/paid-api-tests.js";
import "dotenv/config";
import { config } from "dotenv";
import { configureLocalRuntime } from "../src/services/security/local-runtime.js";

const env = config({ path: ".env.local", processEnv: {}, quiet: true });
if (env.error && env.error.code !== "ENOENT") throw new Error("Unable to read .env.local.");
for (const [name, value] of Object.entries(env.parsed || {})) {
  if (name.startsWith("HELMER_LOCAL_") || name.startsWith("PAID_API_") || name === "ALLOW_PAID_API_TESTS" ||
      name === "HELMER_SPLIT_VIEW" || /^(GOOGLE_CLIENT_(ID|SECRET)|MICROSOFT_CLIENT_(ID|SECRET)|MICROSOFT_TENANT_ID)$/.test(name)) {
    process.env[name] = value;
  }
}
configureLocalRuntime(process.env);
await import("../server.js");
