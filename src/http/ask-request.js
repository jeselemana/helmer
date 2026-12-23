import { z } from "zod";
import { splitReferenceSchema } from "../services/ai/split-view.js";
import { validUploadMetadata } from "../services/artifacts/upload-context.js";

const uuid = z.guid();
const upload = z.object({
  fileId: z.string().max(100).optional(), name: z.string().min(1).max(255).refine(name => !/[\/\\\x00-\x1f]/.test(name)),
  size: z.number().min(0).max(20 * 1024 * 1024), type: z.string().max(100), mimeType: z.string().max(100).optional(),
  data: z.string().max(28 * 1024 * 1024).optional(), textContent: z.string().max(200000).optional(),
  ownerId: z.string().max(100).optional(),
}).strict().refine(validUploadMetadata, "Invalid upload MIME or extension");
const historyText = z.string().max(2000);
const groundingHistory = z.object({
  groundingChunks: z.array(z.object({
    web: z.object({ uri: historyText, title: historyText.optional(), domain: historyText.optional() }).strict(),
  }).strict()).max(64).optional(),
  citations: z.array(z.object({ url: historyText, title: historyText.optional() }).strict()).max(64).optional(),
  webSearchQueries: z.array(historyText).max(64).optional(),
  searchSuggestions: z.array(z.object({ query: historyText, url: historyText }).strict()).max(64).optional(),
  searchEntryPoint: z.object({ renderedContent: z.string().max(50000) }).strict().optional(),
}).strict();
const researchStepHistory = z.object({
  key: historyText, label: historyText, status: historyText, timestamp: historyText.optional(),
  detail: historyText.optional(), query: z.string().max(10000).optional(),
}).strict();
const researchSourceHistory = z.object({
  url: historyText, title: historyText.optional(), domain: historyText.optional(),
  snippet: historyText.optional(), verified: z.boolean().optional(),
  isHighSignal: z.boolean().optional(), score: z.number().finite().optional(),
}).strict();
const agentHandoffHistory = z.object({
  prompt: z.string().min(1).max(10000),
  reason: z.enum(["planner", "build", "research", "workspace"]),
}).strict();


// Persisted source provenance always comes from the server.
export const askRequestSchema = z.object({
  messages: z.array(z.object({
    role: z.enum(["user", "assistant", "model"]), content: z.string().max(40000), file: upload.optional(),
    strategyTitle: z.string().max(1000).optional(), briefTitle: z.string().max(1000).optional(), taskTitle: z.string().max(1000).optional(), model: z.string().max(100).optional(), fallbackFromModel: z.string().max(100).optional(),
    interactionId: uuid.optional(), createdAt: z.string().max(100).optional(), feedback: z.enum(["positive", "negative"]).nullable().optional(),
    isStreaming: z.boolean().optional(), status: z.string().max(100).optional(), statusText: z.string().max(500).optional(),
    thinkingLevel: z.enum(["low", "medium", "high", "xhigh", "off", "auto"]).optional(), thinkingEnabled: z.boolean().optional(), userPrompt: z.string().max(10000).optional(),
    groundingMetadata: groundingHistory.nullable().optional(),
    type: z.string().max(100).optional(), jobId: uuid.optional(), steps: z.array(researchStepHistory).max(64).optional(),
    sources: z.array(researchSourceHistory).max(64).optional(), query: z.string().max(10000).optional(), error: z.string().max(2000).optional(),
    searchGrounded: z.boolean().optional(), groundingActive: z.boolean().optional(), verifiedResearchSources: z.boolean().optional(),
    searchVerificationOffer: z.boolean().optional(), searchVerificationResolved: z.boolean().optional(),
    agentHandoff: agentHandoffHistory.nullable().optional(),
    updatedAt: z.string().max(100).optional(), id: uuid.optional(),
  }).strict()).min(1).max(200),
  model: z.string().max(100).optional(), mode: z.enum(["ask", "research"]).optional(), thinkingLevel: z.enum(["none", "low", "medium", "high", "off", "auto"]).optional(),
  googleSearchEnabled: z.boolean().optional(),
  requireWebSearch: z.boolean().optional(),
  forceWebSearch: z.boolean().optional(),
  replaceAssistantIndex: z.number().int().min(0).max(200).optional(),
  replaceAssistantId: uuid.optional(),
  strategyId: uuid.optional(), briefId: uuid.optional(), taskId: uuid.optional(), chatId: uuid.optional(),
  chatRevision: z.number().int().positive().optional(),
  stream: z.boolean().optional(), splitView: splitReferenceSchema.optional(),
}).strict().refine(
  (data) => {
    const last = data.messages.at(-1);
    return !last || last.role !== "user" || last.content.length <= 10000;
  },
  { message: "Sonuncu istifadəçi mesajı 10000 simvoldan uzun ola bilməz.", path: ["messages"] }
).refine(
  (data) => data.replaceAssistantIndex === undefined || (Boolean(data.chatId) &&
    (data.forceWebSearch === true || (data.thinkingLevel === "high" && Boolean(data.replaceAssistantId)))),
  { message: "A replacement requires a chat and a supported regeneration action.", path: ["replaceAssistantIndex"] }
).refine(
  (data) => !data.replaceAssistantId || (data.replaceAssistantIndex !== undefined && Boolean(data.chatId)),
  { message: "replaceAssistantId requires an assistant index and chat.", path: ["replaceAssistantId"] }
);

