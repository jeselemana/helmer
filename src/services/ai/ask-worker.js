import { randomUUID } from "node:crypto";
import { publicAskErrorCode } from "../../http/ask-errors.js";
import { PUBLIC_ERROR_MESSAGES } from "../../http/ask-transport.js";
import { createAskConfig } from "./ask-config.js";
import { ASK_HELIUM_MODEL } from "./ask-helium.js";
import { ASK_RESPONSES_MODEL } from "./responses-config.js";
import { buildAskPrompt } from "./prompts.js";
import { detectAskAgentHandoff } from "./ask-agent-handoff.js";
import { geminiFileCache } from "./gemini-file-cache.js";
import { acquireSharedAskLease } from "../security/owner-execution-lease.js";
import { assertExecutionAuthorized } from "../security/execution-control.js";
import { executionContext } from "../security/privacy-policy.js";

export const ASK_TASK_INPUT_TTL_SECONDS = 900;
export const ASK_TASK_INPUT_MAX_BYTES = 512 * 1024;
const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled", "interrupted", "stopped"]);
const POST_HOOK_TIMEOUT_MS = 2000;
const REDIS_OP_TIMEOUT_MS = 1500;
const LEASE_RENEW_INTERVAL_MS = 30_000;
const TRANSIENT_CODES = new Set([
  "SERVER_SHUTDOWN",
  "TASK_CLIENT_DISCONNECTED",
  "EXECUTION_UNAVAILABLE",
  "EXECUTION_LOCK_LOST",
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "EPIPE",
]);

export function askTaskInputKey(ownerId, runId) {
  return `helmer:ask:task-input:${ownerId}:${String(runId || "").toLowerCase()}`;
}

export async function awaitWithTimeout(promise, ms = REDIS_OP_TIMEOUT_MS) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve(promise).catch(() => undefined),
      new Promise((resolve) => {
        timer = setTimeout(resolve, ms);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function createAskWorker({
  chatRepository,
  learningLoop,
  telemetryService,
  generateAsk,
  sanitizeGroundingMetadata = (m) => m,
  askRunManager,
  redis = null,
  userRepository = null,
  aiPolicy = null,
  limits = createAskConfig(),
  cleanupQueue = null,
  fileCache = geminiFileCache,
} = {}) {
  const saveTaskInput = async (ownerId, runId, input) => {
    if (!redis?.isReady || typeof redis.set !== "function") {
      throw Object.assign(new Error("Task input storage unavailable"), {
        code: "EXECUTION_UNAVAILABLE",
        status: 503,
      });
    }
    const serialized = JSON.stringify({ ...input, savedAt: Date.now() });
    const byteLength = Buffer.byteLength(serialized, "utf8");
    if (byteLength > ASK_TASK_INPUT_MAX_BYTES) {
      throw Object.assign(new Error("Sorğu məzmunu icazə verilən maksimum həddi aşır."), {
        code: "FILE_TOO_LARGE",
        status: 413,
      });
    }
    await redis.set(askTaskInputKey(ownerId, runId), serialized, { EX: ASK_TASK_INPUT_TTL_SECONDS });
    return { byteLength };
  };

  const readTaskInput = async (ownerId, runId) => {
    if (!redis?.isReady || typeof redis.get !== "function") return null;
    const raw = await redis.get(askTaskInputKey(ownerId, runId));
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      return null;
    }
  };

  const deleteTaskInput = async (ownerId, runId) => {
    if (!redis?.isReady || typeof redis.del !== "function") return;
    await awaitWithTimeout(redis.del(askTaskInputKey(ownerId, runId)), REDIS_OP_TIMEOUT_MS);
  };

  const cleanupOrphanedFiles = async (ownerId, fileIds) => {
    if (!ownerId || !Array.isArray(fileIds) || fileIds.length === 0) return;
    try {
      await fileCache.deleteChatFiles(ownerId, fileIds.map((fileId) => ({ file: { fileId } })));
    } catch {
      await cleanupQueue?.enqueueAskFile?.(ownerId, fileIds).catch(() => undefined);
    }
  };

  const persistIdempotencyResult = async (input, payload) => {
    if (!input?.operationKey || !redis?.isReady || typeof redis.set !== "function") return;
    const completed = JSON.stringify({
      state: "completed",
      fingerprint: input.operationFingerprint || "",
      result: { status: 200, body: payload },
    });
    await awaitWithTimeout(redis.set(input.operationKey, completed, { EX: ASK_TASK_INPUT_TTL_SECONDS }), REDIS_OP_TIMEOUT_MS);
  };

  const awaitPostHooks = async (hooks) => {
    const valid = hooks.filter(Boolean);
    if (!valid.length) return;
    await awaitWithTimeout(Promise.allSettled(valid), POST_HOOK_TIMEOUT_MS);
  };

  const recordOutcomePostHooks = async ({
    ownerId,
    input,
    learningModel,
    learningProvider,
    learningContext,
    learningStartedAt,
    reply = "",
    usage = undefined,
    searchCalls = 0,
    groundingActive = false,
    hasPriorAssistant = false,
    status = "success",
    errorCode = null,
  }) => {
    const hooks = [];
    const modelImprovementActive = input?.modelImprovement === true;
    const isRestricted = Boolean(input?.isRestrictedBase) || !modelImprovementActive || groundingActive;
    const latencyMs = Math.max(0, Date.now() - learningStartedAt);

    if (learningLoop && input?.learningInteractionId) {
      const interactionPromise = Promise.resolve()
        .then(() =>
          learningLoop.recordInteraction({
            id: input.learningInteractionId,
            ownerId,
            sessionId: input.guestOwnerId || undefined,
            mode: "ask",
            taskType: input.learningTaskType || "ask_general",
            userPrompt: isRestricted ? "[Zəruri əməliyyat qeydi - Məzmun ötürülmür]" : (input.learningPrompt || ""),
            relevantContext: isRestricted ? null : (learningContext || null),
            modelProvider: learningProvider,
            modelName: learningModel,
            modelResponse: status === "success"
              ? (isRestricted ? "[Zəruri əməliyyat qeydi - Məzmun ötürülmür]" : reply)
              : "",
            usage: status === "success" ? usage : undefined,
            latencyMs,
            requestStatus: status,
            ...(errorCode ? { errorType: errorCode } : {}),
            groundingActive,
            onlyNecessaryData: isRestricted,
            modelImprovement: !isRestricted,
            privacySnapshot: input.privacySnapshot || null,
          }),
        )
        .then(() => (status === "success" && hasPriorAssistant && !isRestricted
          ? learningLoop.recordSignal(input.learningInteractionId, ownerId, { continuedConversation: true })
          : null))
        .catch(() => undefined);
      hooks.push(interactionPromise);
    }

    if (telemetryService?.trackAskQuery) {
      const telemetryPromise = Promise.resolve()
        .then(() =>
          telemetryService.trackAskQuery({
            ownerId,
            sessionId: input.guestOwnerId || undefined,
            model: learningModel,
            latencyMs,
            ...(status === "success" ? { usage, searchCalls } : { error: { code: errorCode || "ASK_ERROR" } }),
            groundingActive,
            status,
            querySnippet: isRestricted ? "" : (input.learningPrompt || ""),
            onlyNecessaryData: isRestricted,
            modelImprovement: !isRestricted,
          }),
        )
        .catch(() => undefined);
      hooks.push(telemetryPromise);
    }

    await awaitPostHooks(hooks);
  };

  const prepareMessagesForStorage = (msgs) => msgs.map((m) => {
    if (m.file) {
      return {
        ...m,
        file: {
          fileId: m.file.fileId || undefined,
          name: m.file.name,
          size: m.file.size,
          type: m.file.type,
          mimeType: m.file.mimeType,
        },
      };
    }
    return m;
  });

  const validateFreshUser = async (ownerId, input) => {
    if (!userRepository?.findById) return { ok: true, user: null };
    let freshUser;
    try {
      freshUser = await userRepository.findById(ownerId, { force: true });
    } catch (err) {
      return { ok: false, unavailable: true, error: err };
    }
    const revoked =
      !freshUser ||
      (freshUser.status && freshUser.status !== "active") ||
      Boolean(freshUser.scheduledDeletionAt) ||
      (input?.expectedAuthVersion !== undefined && (freshUser.authVersion || 1) !== input.expectedAuthVersion) ||
      (input?.expectedPrivacyEpoch !== undefined && (freshUser.privacyEpoch || 0) !== input.expectedPrivacyEpoch);
    if (revoked) {
      return { ok: false, revoked: true };
    }
    return { ok: true, user: freshUser };
  };

  const executeQueuedTask = async ({
    ownerId,
    runId,
    chatId = null,
    attemptId = null,
    signal = null,
    isFinalAttempt = true,
    lease = null,
  } = {}) => {
    if (!ownerId || !runId) {
      return { outcome: "not_found" };
    }
    const effectiveAttemptId = attemptId || randomUUID();
    const existing = await askRunManager?.getRunInternal?.(ownerId, runId);
    if (existing && TERMINAL_STATUSES.has(existing.status)) {
      await deleteTaskInput(ownerId, runId);
      return { outcome: "already_terminal", status: existing.status };
    }
    if (existing?.dispatchState === "dispatched") {
      await askRunManager?.markTerminalExternal?.({
        ownerId,
        runId,
        chatId: chatId || existing.chatId || null,
        status: "interrupted",
        stage: "interrupted",
        code: "ASK_INTERRUPTED",
        message: PUBLIC_ERROR_MESSAGES.ASK_TIMEOUT || "Cavabı hazırlamaq mümkün olmadı.",
        retryable: true,
        dispatchUncertain: true,
        expectedAttemptId: existing.activeAttemptId || effectiveAttemptId,
      });
      await deleteTaskInput(ownerId, runId);
      return { outcome: "domain_error", status: "interrupted", code: "ASK_DISPATCH_UNCERTAIN" };
    }

    const input = await readTaskInput(ownerId, runId);
    if (!input) {
      if (existing && !TERMINAL_STATUSES.has(existing.status) && (!existing.activeAttemptId || existing.activeAttemptId === effectiveAttemptId)) {
        await askRunManager?.markTerminalExternal?.({
          ownerId,
          runId,
          chatId: chatId || existing.chatId || null,
          status: "failed",
          stage: "failed",
          code: "ASK_INPUT_EXPIRED",
          message: "Sorğu məlumatlarının vaxtı bitib. Yenidən cəhd edin.",
          retryable: true,
          dispatchUncertain: false,
          expectedAttemptId: effectiveAttemptId,
        });
      }
      return { outcome: "not_found" };
    }

    const effectiveChatId = chatId || input.allocatedChatId || input.chatId || null;
    const newlyPersistedFileIds = Array.isArray(input.newlyPersistedFileIds) ? input.newlyPersistedFileIds : [];

    if (await askRunManager?.isRunCancelled?.({
      ownerId,
      runId,
      chatId: effectiveChatId,
      idempotencyKey: input.idempotencyKey || "",
      requestStartedAt: input.learningStartedAt || 0,
    })) {
      await askRunManager?.markTerminalExternal?.({
        ownerId,
        runId,
        chatId: effectiveChatId,
        status: "cancelled",
        stage: "cancelled",
        code: "ASK_CANCELLED",
        message: PUBLIC_ERROR_MESSAGES.ASK_CANCELLED,
        retryable: false,
      });
      await cleanupOrphanedFiles(ownerId, newlyPersistedFileIds);
      await deleteTaskInput(ownerId, runId);
      return { outcome: "cancelled", status: "cancelled" };
    }

    const initialUserCheck = await validateFreshUser(ownerId, input);
    if (!initialUserCheck.ok) {
      if (initialUserCheck.unavailable) {
        if (isFinalAttempt) {
          await askRunManager?.markTerminalExternal?.({
            ownerId,
            runId,
            chatId: effectiveChatId,
            status: "failed",
            stage: "failed",
            code: "USER_STORE_UNAVAILABLE",
            message: "Cavabı hazırlamaq mümkün olmadı.",
            retryable: true,
            dispatchUncertain: false,
            expectedAttemptId: effectiveAttemptId,
          });
          await cleanupOrphanedFiles(ownerId, newlyPersistedFileIds);
          await deleteTaskInput(ownerId, runId);
          return { outcome: "terminal_exhausted", status: "failed", code: "USER_STORE_UNAVAILABLE" };
        }
        await askRunManager?.markRetryPending?.({
          ownerId,
          runId,
          chatId: effectiveChatId,
          expectedAttemptId: effectiveAttemptId,
          reasonCode: "USER_STORE_UNAVAILABLE",
        });
        return { outcome: "retry", code: "USER_STORE_UNAVAILABLE" };
      }
      await askRunManager?.markTerminalExternal?.({
        ownerId,
        runId,
        chatId: effectiveChatId,
        status: "failed",
        stage: "failed",
        code: "EXECUTION_REVOKED",
        message: PUBLIC_ERROR_MESSAGES.EXECUTION_REVOKED,
        retryable: false,
      });
      await cleanupOrphanedFiles(ownerId, newlyPersistedFileIds);
      await deleteTaskInput(ownerId, runId);
      return { outcome: "domain_error", status: "failed", code: "EXECUTION_REVOKED" };
    }

    const workerController = new AbortController();
    const onExternalAbort = () => {
      if (!workerController.signal.aborted) {
        workerController.abort(
          signal?.reason || Object.assign(new Error("Task aborted"), { code: "TASK_CLIENT_DISCONNECTED", transient: true }),
        );
      }
    };
    if (signal) {
      if (signal.aborted) onExternalAbort();
      else signal.addEventListener("abort", onExternalAbort, { once: true });
    }

    let sharedAskLease = null;
    let leaseRenewTimer = null;
    let deadlineTimer = null;
    let activeRunHandle = null;
    let chatCommitted = false;
    let wasDispatched = false;
    let explicitCancel = false;
    let deleteInputOnFinally = false;
    let learningModel = input.selectedAskModel || ASK_RESPONSES_MODEL;
    let learningProvider = input.learningProvider || (learningModel === ASK_HELIUM_MODEL ? "google-vertex" : "openai");
    const learningStartedAt = Number(input.learningStartedAt) || Date.now();
    const learningContext = input.learningContext ? { ...input.learningContext } : {};
    let groundingActive = Boolean(learningContext.searchGrounded);

    try {
      if (redis?.isReady && typeof redis.eval === "function") {
        const allowBuildOverlap = Boolean(input.splitView);
        try {
          sharedAskLease = await acquireSharedAskLease(redis, ownerId, effectiveAttemptId, { allowBuildOverlap });
        } catch (err) {
          throw err;
        }
        if (!sharedAskLease && !workerController.signal.aborted) {
          await new Promise((resolve) => setTimeout(resolve, 250));
          if (!workerController.signal.aborted) {
            sharedAskLease = await acquireSharedAskLease(redis, ownerId, effectiveAttemptId, { allowBuildOverlap });
          }
        }
        if (!sharedAskLease) {
          return { outcome: "lease_busy" };
        }
        leaseRenewTimer = setInterval(async () => {
          try {
            const ok = await sharedAskLease.renew();
            if (!ok) {
              workerController.abort(Object.assign(new Error("Execution lease lost"), { code: "EXECUTION_LOCK_LOST", status: 503, transient: true }));
            }
          } catch {
            workerController.abort(Object.assign(new Error("Execution lease unavailable"), { code: "EXECUTION_UNAVAILABLE", status: 503, transient: true }));
          }
        }, LEASE_RENEW_INTERVAL_MS);
        leaseRenewTimer.unref?.();
      }

      deadlineTimer = setTimeout(() => {
        workerController.abort(Object.assign(new Error("Ask deadline exceeded"), { code: "ASK_TIMEOUT", status: 504 }));
      }, limits.requestTimeoutMs);
      deadlineTimer.unref?.();

      activeRunHandle = await askRunManager.registerRun({
        runId,
        ownerId,
        chatId: effectiveChatId,
        idempotencyKey: input.idempotencyKey || "",
        prompt: input.lastUserMsg || "",
        model: learningModel,
        thinkingLevel: input.requestedThinkingLevel || null,
        requestTimeoutMs: limits.requestTimeoutMs,
        requestStartedAt: learningStartedAt,
        attemptId: effectiveAttemptId,
        dispatchMode: "cloud_tasks",
        onCancel: (reason) => {
          if (reason?.code === "SERVER_SHUTDOWN") {
            workerController.abort(reason);
            return;
          }
          explicitCancel = true;
          workerController.abort(reason || Object.assign(new Error("Ask cancelled by user"), { name: "AbortError", code: "ASK_CANCELLED" }));
        },
      });
      if (activeRunHandle?.alreadyCancelled) {
        explicitCancel = true;
        throw Object.assign(new Error("Ask cancelled by user"), { name: "AbortError", code: "ASK_CANCELLED" });
      }

      const workerSecCtx = {
        ownerId,
        userId: ownerId,
        sessionId: input.sessionId || null,
        isGuest: false,
        route: "/api/ask",
        privacySnapshot: input.privacySnapshot || null,
        controller: workerController,
        signal: workerController.signal,
        assertLease: async () => {
          if (sharedAskLease && !(await sharedAskLease.isOwned())) {
            throw Object.assign(new Error("Execution lease lost"), { code: "EXECUTION_LOCK_LOST", status: 503, transient: true });
          }
          if (lease?.isOwned && !(await lease.isOwned())) {
            throw Object.assign(new Error("Task lease lost"), { code: "TASK_LEASE_LOST", status: 503, transient: true });
          }
        },
        assertAuthorized: async () => {
          await aiPolicy?.assertEnabled?.();
          await workerSecCtx.assertLease();
        },
      };

      const outcome = await executionContext.run(workerSecCtx, async () => {
        const messages = Array.isArray(input.messages) ? input.messages.map((m) => ({ ...m, ...(m?.file ? { file: { ...m.file } } : {}) })) : [];
        await Promise.all(messages.map(async (message) => {
          if (!message?.file?.fileId || message.file.data || message.file.textContent) return;
          const resolved = await fileCache.resolveFileAsync(message.file, ownerId);
          if (resolved) {
            message.file = {
              ...message.file,
              fileId: resolved.fileId || message.file.fileId,
              data: resolved.data || message.file.data,
              textContent: resolved.textContent || message.file.textContent,
              ownerId,
            };
          }
        }));

        workerController.signal.throwIfAborted();
        await assertExecutionAuthorized(workerController.signal);
        await activeRunHandle.markDispatched?.();
        wasDispatched = true;

        let activeModel = learningModel;
        const generated = await generateAsk({
          model: learningModel,
          instructions: buildAskPrompt({ isGuest: false }),
          referenceContext: input.referenceContext || "",
          ...(input.useCurrentTurnReference ? { useCurrentTurnReference: true } : {}),
          ...(input.personalizationContext ? { personalizationContext: input.personalizationContext } : {}),
          messages,
          thinkingLevel: input.requestedThinkingLevel || "low",
          enableSearch: Boolean(input.enableSearch),
          allowVerificationOffer: Boolean(input.allowVerificationOffer),
          requireGrounding: Boolean(input.requireGrounding),
          mandatorySearch: Boolean(input.mandatorySearch),
          ownerId,
          signal: workerController.signal,
          onModelFallback: ({ toModel }) => {
            if (toModel) {
              activeModel = toModel;
              activeRunHandle?.setModel?.(toModel);
            }
          },
          onSearchStart: async () => {
            learningContext.searchGrounded = true;
            activeRunHandle?.updateStatus?.("searching", "Vebdə axtarıram");
          },
          onChunk: async (chunk, groundingMetadata) => {
            activeRunHandle?.appendChunk?.(chunk, groundingMetadata);
          },
        });

        const reply = generated?.text;
        if (!reply) throw new Error("Ask mode returned an empty response.");
        workerController.signal.throwIfAborted();

        const sanitizedGrounding = sanitizeGroundingMetadata(generated.groundingMetadata) || undefined;
        const actuallyGrounded = Boolean(
          generated.groundedSearchUsed ||
          sanitizedGrounding?.groundingChunks?.length ||
          sanitizedGrounding?.webSearchQueries?.length,
        );
        groundingActive = Boolean(
          input.requireGrounding ||
          input.mandatorySearch ||
          actuallyGrounded ||
          input.hasGroundedHistory ||
          input.usesGroundedBuild,
        );
        learningContext.searchGrounded = groundingActive;
        const searchVerificationOffer = !input.requireGrounding && !input.mandatorySearch && !actuallyGrounded &&
          Boolean(input.enableSearch) && generated.searchVerificationOffer === true;
        const agentHandoff = detectAskAgentHandoff({
          prompt: input.lastUserMessageText || input.lastUserMsg || "",
          isGuest: false,
          restrictedFeature: false,
          hasStrategyContext: Boolean(input.effectiveStrategyId),
          hasBriefContext: Boolean(input.effectiveBriefId),
          hasTaskContext: Boolean(input.effectiveTaskId),
        });
        const finalModel = generated.model || activeModel;
        const fallbackFromModel = generated.fallbackFromModel === ASK_HELIUM_MODEL ? ASK_HELIUM_MODEL : undefined;
        learningModel = finalModel;
        if (generated.provider) learningProvider = generated.provider;

        const now = Date.now();
        const groundedHistoryDates = Array.isArray(input.groundedHistoryDates) ? input.groundedHistoryDates.filter(Number.isFinite) : [];
        const groundedAt = groundingActive ? new Date(Math.min(now, ...groundedHistoryDates)).toISOString() : undefined;
        const replaceIdx = input.replaceAssistantIndex;
        const existingMessages = Array.isArray(input.existingChatMessages) ? input.existingChatMessages : [];
        const updatedMessages = [
          ...messages,
          {
            role: "assistant",
            content: reply,
            model: finalModel,
            ...(fallbackFromModel ? { fallbackFromModel } : {}),
            interactionId: input.learningInteractionId,
            groundingMetadata: sanitizedGrounding,
            createdAt: new Date(now).toISOString(),
            ...(groundingActive ? { searchGrounded: true, groundedAt } : {}),
            ...(searchVerificationOffer ? { searchVerificationOffer: true } : {}),
            ...(agentHandoff ? { agentHandoff } : {}),
            ...(generated.webSearch ? { webSearch: generated.webSearch } : {}),
            ...(replaceIdx !== undefined && input.previousResponse ? {
              previousResponse: {
                id: input.replaceAssistantId,
                content: input.previousResponse.content,
                model: input.previousResponse.model,
                ...(input.previousResponse.createdAt ? { createdAt: input.previousResponse.createdAt } : {}),
              },
            } : {}),
          },
          ...(replaceIdx !== undefined && input.previousResponse ? existingMessages : []),
        ];

        const [commitUserCheck, isCancelled] = await Promise.all([
          validateFreshUser(ownerId, input),
          activeRunHandle?.checkCancelled ? activeRunHandle.checkCancelled() : Promise.resolve(false),
        ]);
        if (!commitUserCheck.ok) {
          if (commitUserCheck.revoked) {
            throw Object.assign(new Error("Execution revoked"), { code: "EXECUTION_REVOKED", status: 403 });
          }
          throw Object.assign(new Error("User store unavailable"), { code: "USER_STORE_UNAVAILABLE", status: 503, transient: true });
        }
        if (isCancelled) {
          explicitCancel = true;
          throw Object.assign(new Error("Ask cancelled by user"), { name: "AbortError", code: "ASK_CANCELLED" });
        }
        if (lease?.isOwned && !(await lease.isOwned())) {
          throw Object.assign(new Error("Task lease lost"), { code: "TASK_LEASE_LOST", status: 503, transient: true });
        }
        await assertExecutionAuthorized(workerController.signal);

        const buildPayload = (chatRecord) => ({
          reply,
          model: finalModel,
          interactionId: input.learningInteractionId,
          chat: chatRecord,
          chatId: chatRecord?.id,
          chatRevision: chatRecord?.revision || 1,
          groundingMetadata: sanitizedGrounding,
          isGuest: false,
          ...(fallbackFromModel ? { fallbackFromModel } : {}),
          runId,
          searchVerificationOffer,
          ...(agentHandoff ? { agentHandoff } : {}),
          ...(generated.truncated ? { truncated: true } : {}),
          ...(generated.finishReason ? { finishReason: generated.finishReason } : {}),
        });

        let builtPayload = null;
        let idempotentSaved = false;
        const savedChat = await chatRepository.saveChat({
          id: input.chatId || effectiveChatId || undefined,
          mustExist: Boolean(input.chatId),
          scope: "ask",
          expectedRevision: input.existingChatRevision ?? (input.chatId ? 1 : null),
          ownerId,
          messages: prepareMessagesForStorage(updatedMessages),
          strategyId: input.effectiveStrategyId || null,
          briefId: input.effectiveBriefId || null,
          taskId: input.effectiveTaskId || null,
          onCommitted: async (committedChat) => {
            chatCommitted = true;
            builtPayload = buildPayload(committedChat);
            await persistIdempotencyResult(input, builtPayload);
            idempotentSaved = true;
          },
        });
        chatCommitted = true;
        const finalPayload = builtPayload || buildPayload(savedChat);
        if (!idempotentSaved) {
          await persistIdempotencyResult(input, finalPayload);
        }

        await activeRunHandle.complete({
          chatId: savedChat?.id || effectiveChatId,
          chatRevision: savedChat?.revision || 1,
          reply,
          interactionId: input.learningInteractionId,
          model: finalModel,
          ...(fallbackFromModel ? { fallbackFromModel } : {}),
          groundingMetadata: sanitizedGrounding,
          searchVerificationOffer,
          ...(agentHandoff ? { agentHandoff } : {}),
        });

        await recordOutcomePostHooks({
          ownerId,
          input,
          learningModel: finalModel,
          learningProvider,
          learningContext,
          learningStartedAt,
          reply,
          usage: generated.usage,
          searchCalls: generated.searchCalls ?? generated.webSearch?.calls?.filter((c) => c.status === "completed").length ?? 0,
          groundingActive,
          hasPriorAssistant: messages.some((m) => m.role === "assistant" || m.role === "model"),
          status: "success",
        });

        deleteInputOnFinally = true;
        return { outcome: "completed", status: "completed" };
      });

      return outcome;
    } catch (err) {
      const reason = workerController.signal.aborted && workerController.signal.reason
        ? workerController.signal.reason
        : err;
      const reasonCode = String(reason?.code || err?.code || "");

      if (explicitCancel || reasonCode === "ASK_CANCELLED") {
        await activeRunHandle?.markCancelled?.().catch(() => undefined);
        if (!chatCommitted) await cleanupOrphanedFiles(ownerId, newlyPersistedFileIds);
        await recordOutcomePostHooks({
          ownerId,
          input,
          learningModel,
          learningProvider,
          learningContext,
          learningStartedAt,
          groundingActive,
          status: "error",
          errorCode: "ASK_CANCELLED",
        });
        deleteInputOnFinally = true;
        return { outcome: "cancelled", status: "cancelled" };
      }

      if (reasonCode === "TASK_LEASE_LOST") {
        const latest = await askRunManager?.getRunInternal?.(ownerId, runId);
        const takenOver = Boolean(latest?.activeAttemptId && latest.activeAttemptId !== effectiveAttemptId);
        const alreadyTerminal = Boolean(latest && TERMINAL_STATUSES.has(latest.status));
        if (alreadyTerminal || takenOver) {
          if (wasDispatched) {
            deleteInputOnFinally = true;
            return { outcome: "domain_error", status: "interrupted", code: "TASK_LEASE_LOST" };
          }
          if (isFinalAttempt) {
            deleteInputOnFinally = true;
            return { outcome: "terminal_exhausted", code: "TASK_LEASE_LOST" };
          }
          return { outcome: "lease_lost", code: "TASK_LEASE_LOST" };
        }
        if (!wasDispatched && !isFinalAttempt) {
          await askRunManager?.markRetryPending?.({
            ownerId,
            runId,
            chatId: effectiveChatId,
            expectedAttemptId: effectiveAttemptId,
            reasonCode: "TASK_LEASE_LOST",
          });
          return { outcome: "lease_lost", code: "TASK_LEASE_LOST" };
        }
        if (wasDispatched) {
          await activeRunHandle?.markInterrupted?.({
            code: "ASK_INTERRUPTED",
            message: PUBLIC_ERROR_MESSAGES.ASK_TIMEOUT || "Cavab yarımçıq qaldı.",
            dispatchUncertain: true,
          }).catch(() => undefined);
          if (!chatCommitted) await cleanupOrphanedFiles(ownerId, newlyPersistedFileIds);
          await recordOutcomePostHooks({
            ownerId,
            input,
            learningModel,
            learningProvider,
            learningContext,
            learningStartedAt,
            groundingActive,
            status: "error",
            errorCode: "TASK_LEASE_LOST",
          });
          deleteInputOnFinally = true;
          return { outcome: "domain_error", status: "interrupted", code: "TASK_LEASE_LOST" };
        }
        await askRunManager?.markTerminalExternal?.({
          ownerId,
          runId,
          chatId: effectiveChatId,
          status: "stopped",
          stage: "stopped",
          code: "TASK_LEASE_LOST",
          message: "Cavabı hazırlamaq mümkün olmadı.",
          retryable: true,
          dispatchUncertain: false,
          expectedAttemptId: effectiveAttemptId,
        });
        if (!chatCommitted) await cleanupOrphanedFiles(ownerId, newlyPersistedFileIds);
        await recordOutcomePostHooks({
          ownerId,
          input,
          learningModel,
          learningProvider,
          learningContext,
          learningStartedAt,
          groundingActive,
          status: "error",
          errorCode: "TASK_LEASE_LOST",
        });
        deleteInputOnFinally = true;
        return { outcome: "terminal_exhausted", status: "stopped", code: "TASK_LEASE_LOST" };
      }

      const isTransient = TRANSIENT_CODES.has(reasonCode) || reason?.transient === true || err?.transient === true;
      if (isTransient) {
        if (!wasDispatched && !isFinalAttempt) {
          await askRunManager?.markRetryPending?.({
            ownerId,
            runId,
            chatId: effectiveChatId,
            expectedAttemptId: effectiveAttemptId,
            reasonCode: reasonCode || "TRANSIENT_ERROR",
          });
          return { outcome: "retry", code: reasonCode || "TRANSIENT_ERROR" };
        }
        if (wasDispatched) {
          await activeRunHandle?.markInterrupted?.({
            code: "ASK_INTERRUPTED",
            message: PUBLIC_ERROR_MESSAGES.ASK_TIMEOUT || "Cavab yarımçıq qaldı.",
            dispatchUncertain: true,
          }).catch(() => undefined);
          if (!chatCommitted) await cleanupOrphanedFiles(ownerId, newlyPersistedFileIds);
          await recordOutcomePostHooks({
            ownerId,
            input,
            learningModel,
            learningProvider,
            learningContext,
            learningStartedAt,
            groundingActive,
            status: "error",
            errorCode: "ASK_INTERRUPTED",
          });
          deleteInputOnFinally = true;
          return { outcome: "domain_error", status: "interrupted", code: "ASK_INTERRUPTED" };
        }
        await askRunManager?.markTerminalExternal?.({
          ownerId,
          runId,
          chatId: effectiveChatId,
          status: "stopped",
          stage: "stopped",
          code: reasonCode || "ASK_INTERRUPTED",
          message: "Cavabı hazırlamaq mümkün olmadı.",
          retryable: true,
          dispatchUncertain: false,
          expectedAttemptId: effectiveAttemptId,
        });
        if (!chatCommitted) await cleanupOrphanedFiles(ownerId, newlyPersistedFileIds);
        await recordOutcomePostHooks({
          ownerId,
          input,
          learningModel,
          learningProvider,
          learningContext,
          learningStartedAt,
          groundingActive,
          status: "error",
          errorCode: reasonCode || "ASK_INTERRUPTED",
        });
        deleteInputOnFinally = true;
        return { outcome: "terminal_exhausted", status: "stopped", code: reasonCode || "ASK_INTERRUPTED" };
      }

      const publicCode = publicAskErrorCode(reason || err);
      await activeRunHandle?.fail?.({
        code: publicCode,
        message: PUBLIC_ERROR_MESSAGES[publicCode] || "Cavabı hazırlamaq mümkün olmadı.",
        retryable: !["DAILY_BUDGET_EXCEEDED", "AI_SAFETY_BLOCKED", "AI_CONTENT_BLOCKED", "EXECUTION_REVOKED", "ASK_CANCELLED"].includes(publicCode),
      }).catch(() => undefined);
      if (!chatCommitted) await cleanupOrphanedFiles(ownerId, newlyPersistedFileIds);
      await recordOutcomePostHooks({
        ownerId,
        input,
        learningModel,
        learningProvider,
        learningContext,
        learningStartedAt,
        groundingActive,
        status: "error",
        errorCode: publicCode,
      });
      deleteInputOnFinally = true;
      return { outcome: "domain_error", status: "failed", code: publicCode };
    } finally {
      if (leaseRenewTimer) clearInterval(leaseRenewTimer);
      if (deadlineTimer) clearTimeout(deadlineTimer);
      if (signal) signal.removeEventListener("abort", onExternalAbort);
      if (sharedAskLease) await awaitWithTimeout(sharedAskLease.release(), REDIS_OP_TIMEOUT_MS);
      if (activeRunHandle) await activeRunHandle.finish().catch(() => undefined);
      if (deleteInputOnFinally) {
        await deleteTaskInput(ownerId, runId);
      }
    }
  };

  return {
    saveTaskInput,
    readTaskInput,
    deleteTaskInput,
    executeQueuedTask,
  };
}
