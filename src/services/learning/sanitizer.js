const RULES = Object.freeze([
  { type: "pem_private_key", pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, replacement: "[REDACTED_PRIVATE_KEY]" },
  { type: "email", pattern: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, replacement: "[REDACTED_EMAIL]" },
  { type: "bearer_token", pattern: /\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, replacement: "Bearer [REDACTED_TOKEN]" },
  { type: "jwt_token", pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, replacement: "[REDACTED_TOKEN]" },
  { type: "openai_key", pattern: /\bsk-[A-Za-z0-9_-]{16,}\b/g, replacement: "[REDACTED_API_KEY]" },
  { type: "google_api_key", pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g, replacement: "[REDACTED_API_KEY]" },
  { type: "google_access_token", pattern: /\bya29\.[A-Za-z0-9._-]{20,}\b/g, replacement: "[REDACTED_TOKEN]" },
  { type: "google_refresh_token", pattern: /\b1\/\/[A-Za-z0-9._-]{20,}\b/g, replacement: "[REDACTED_TOKEN]" },
  { type: "github_token", pattern: /\b(?:gh[pousr]_[A-Za-z0-9_]{30,}|github_pat_[A-Za-z0-9_]{50,})\b/g, replacement: "[REDACTED_API_KEY]" },
  { type: "aws_access_key", pattern: /\bAKIA[0-9A-Z]{16}\b/g, replacement: "[REDACTED_API_KEY]" },
  { type: "slack_token", pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, replacement: "[REDACTED_API_KEY]" },
  { type: "api_key", pattern: /\b(?:api[_-]?key|access[_-]?token|auth(?:orization)?[_-]?token|secret[_-]?key)\s*[:=]\s*["']?[^\s,"']{8,}["']?/gi, replacement: "[REDACTED_SECRET]" },
  { type: "credential", pattern: /\b(?:password|passwd|pwd|parol|şifrə)\s*[:=]\s*["']?[^\s,"']{4,}["']?/gi, replacement: "[REDACTED_CREDENTIAL]" },
  { type: "azerbaijan_iban", pattern: /\bAZ\d{2}[A-Z0-9]{24}\b/gi, replacement: "[REDACTED_IBAN]" },
  { type: "payment_card", pattern: /\b(?:\d[ -]*?){13,19}\b/g, replacement: "[REDACTED_PAYMENT_CARD]" },
  { type: "azerbaijan_fin", pattern: /\b(?:FİN|FIN)\s*(?:kod(?:u)?\s*)?[:=]?\s*[A-Z0-9]{7}\b/gi, replacement: "[REDACTED_PERSONAL_ID]" },
  { type: "azerbaijan_id_card", pattern: /\b(?:AZE|AA)\s*[0-9]{7,8}\b/gi, replacement: "[REDACTED_PERSONAL_ID]" },
  { type: "phone", pattern: /(?<!\w)(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{2,4}\)?[\s.-]?)?\d{3}[\s.-]?\d{2}[\s.-]?\d{2,4}(?!\w)/g, replacement: "[REDACTED_PHONE]" },
]);

export function sanitizeTrainingText(value) {
  let text = typeof value === "string" ? value : JSON.stringify(value ?? "");
  const detections = [];
  for (const rule of RULES) {
    let count = 0;
    text = text.replace(rule.pattern, () => {
      count += 1;
      return rule.replacement;
    });
    if (count) detections.push({ type: rule.type, count });
  }
  return {
    text,
    containsSensitiveData: detections.length > 0,
    status: detections.length ? "redacted" : "clean",
    detections,
  };
}

export function sanitizeRelevantContext(context) {
  if (!context || typeof context !== "object") return {};
  const allowlist = ["strategyId", "briefId", "taskId", "chatId", "hasStrategyContext", "hasBriefContext", "hasTaskContext", "personalizationApplied", "resourceId"];
  return Object.fromEntries(allowlist.filter((key) => context[key] !== undefined).map((key) => [key, context[key]]));
}
