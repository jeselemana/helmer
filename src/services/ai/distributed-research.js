import { createHash } from 'node:crypto';
import { assertPlatformEnabled } from '../security/provider-policy.js';
import { ResearchService } from './research-service.js';
import { PrivacyPolicy, executionContext } from '../security/privacy-policy.js';
import { acquireOwnerExecutionLease } from '../security/owner-execution-lease.js';
import { isWithinGroundedRetention } from './grounded-chat-retention.js';
import { runWithLeaderLock } from '../security/leader-lock.js';

const terminal = status => ['completed', 'failed', 'cancelled', 'interrupted', 'deleted'].includes(status);
const revoked = () => Object.assign(new Error('Execution authorization revoked'), { code: 'EXECUTION_REVOKED', status: 403 });
const queuedOwnerKey = ownerId => `helmer:research:queued:${createHash('sha256').update(String(ownerId)).digest('hex')}`;
const fgCountKey = jobId => `helmer:research:fg-count:${jobId}`;
const LUA_DECR_FLOOR_ZERO = "local v = tonumber(redis.call('get', KEYS[1]) or '0'); if v <= 1 then redis.call('del', KEYS[1]); return 0 else return redis.call('decr', KEYS[1]) end";

const STALE_JOB_GRACE_MS = 60_000;

export class DistributedResearchService extends ResearchService {
  constructor({ jobStore, redis = null, pubsubHub = null, userRepository = undefined, authStore = undefined, recoveryIntervalMs = 60000, acceptNewJobs = true, ...options }) {
    super(options);
    this.jobStore = jobStore;
    this.redis = redis;
    this.pubsubHub = pubsubHub;
    this.userRepository = userRepository;
    this.acceptNewJobs = acceptNewJobs;
    this.privacyPolicy = userRepository ? new PrivacyPolicy(userRepository, authStore) : null;
    this.pendingOwners = new Set();
    this.subClients = new Set();
    this.hubUnsubscribes = new Set();
    this.cancelUnsubscribe = null;
    this.promoteUnsubscribe = null;
    this.pendingSignalPromises = new Set();
    this.stopping = false;
    this.deferCloudTasksEnqueue = true;
    if (this.redis?.isReady || this.pubsubHub?.isSupported?.()) this.initDistributedSignals().catch(() => {});
    this.recoveryTimer = setInterval(() => this.resumeOrphanedJobs().catch(() => {}), recoveryIntervalMs);
    this.recoveryTimer.unref();
  }

  async initDistributedSignals() {
    const handleCancel = (message) => {
      try {
        const { jobId, ownerId, userInitiated } = JSON.parse(message);
        const job = this.activeJobs.get(jobId);
        if (job && ownerId === job.ownerId) {
          if (userInitiated !== false) {
            job.userCancelled = true;
            job.abortController.abort(Object.assign(new Error('USER_CANCELLED'), { code: 'USER_CANCELLED' }));
          } else {
            job.abortController.abort(revoked());
          }
        }
      } catch {}
    };
    const handlePromote = async (message) => {
      try {
        const { jobId, ownerId } = JSON.parse(message);
        const job = this.activeJobs.get(jobId);
        if (!job || ownerId !== job.ownerId) return;
        const ackKey = `helmer:research:promote-ack:${jobId}`;
        try {
          await this.promoteJobToBackground(jobId, ownerId, { allowReclaim: true });
          if (this.redis?.isReady) {
            await this.redis.set(ackKey, JSON.stringify({ ok: true }), { EX: 30 }).catch(() => {});
          }
        } catch (err) {
          if (this.redis?.isReady) {
            await this.redis.set(ackKey, JSON.stringify({
              ok: false,
              status: err?.status || 429,
              code: err?.code || 'EXECUTION_BUSY',
              limitReason: err?.limitReason,
              retryAfterSeconds: err?.retryAfterSeconds,
              nextAvailableAt: err?.nextAvailableAt,
              limit: err?.limit,
              windowMinutes: err?.windowMinutes,
            }), { EX: 30 }).catch(() => {});
          }
        }
      } catch {}
    };
    const handleFgStream = (raw) => {
      try {
        const { jobId, ownerId, action } = JSON.parse(raw);
        if (!jobId || !ownerId || !this.activeJobs.has(jobId)) return;
        if (action === 'attach') super.attachForegroundStream(jobId, ownerId);
        else if (action === 'detach') super.detachForegroundStream(jobId, ownerId);
      } catch {}
    };
    if (this.pubsubHub?.isSupported?.()) {
      try {
        this.cancelUnsubscribe = await this.pubsubHub.subscribe('helmer:research:cancel', handleCancel);
        this.promoteUnsubscribe = await this.pubsubHub.subscribe('helmer:research:promote', handlePromote);
        this.fgStreamUnsubscribe = await this.pubsubHub.subscribe('helmer:research:fg-stream', handleFgStream);
      } catch {}
      return;
    }
    if (!this.redis?.duplicate) return;
    const sub = this.redis.duplicate({ socket: { keepAlive: true, keepAliveInitialDelay: 15000, connectTimeout: 10000 } });
    // Attach error handler BEFORE connect() so TLS resets never crash the Node process.
    sub.on?.('error', () => {});
    this.subClients.add(sub);
    try {
      await sub.connect();
      await sub.subscribe('helmer:research:cancel', handleCancel);
      await sub.subscribe('helmer:research:promote', handlePromote);
      await sub.subscribe('helmer:research:fg-stream', handleFgStream);
    } catch { this.subClients.delete(sub); await sub.quit().catch(() => {}); }
  }

  async assertJobOwned(job) {
    await job.executionLease?.lease.assertOwned?.();
    if (this.redis?.isReady && job.researchLeaseToken && await this.redis.get(`helmer:research:lease:${job.id}`) !== job.researchLeaseToken) throw Object.assign(new Error('Research lease lost'), { code: 'EXECUTION_LOCK_LOST' });
    if (this.jobStore) {
      const saved = await this.readCheckpoint(job.id, job.ownerId);
      if (!saved || saved.executionFence !== job.executionFence) throw Object.assign(new Error('Research ownership lost'), { code: 'EXECUTION_LOCK_LOST' });
    }
  }

  async claimJob(job) {
    await job.executionLease?.lease.assertOwned?.();
    await this.mutateCheckpoint(job.id, job.ownerId, async current => {
      await job.executionLease?.lease.assertOwned?.();
      if (!current || current.ownerId !== job.ownerId ||
          (terminal(current.status) && !current.completionPending) || !isWithinGroundedRetention(current.createdAt)) throw revoked();
      if (current.backgroundPromoted) job.backgroundPromoted = true;
      job.executionFence = (current.executionFence || 0) + 1;
      return { value: { ...current, executionFence: job.executionFence }, result: job.executionFence };
    });
    if (job.executionFence !== undefined) await this.chatRepository.claimResearchMessage?.(job.chatId, job.ownerId, job.id, job.executionFence);
  }

  async assertJobAuthorized(job) {
    try {
      job.abortController.signal.throwIfAborted();
      await assertPlatformEnabled();
      await this.assertJobOwned(job);
      if (this.privacyPolicy) await this.privacyPolicy.assertExecution({ ownerId: job.ownerId, sessionId: job.sessionId, privacySnapshot: job.privacySnapshot, signal: job.abortController.signal });
      const chat = await this.chatRepository.getById(job.chatId, job.ownerId, { coalesce: false });
      if (!chat || chat.deleted) throw revoked();
      if (job.strategyId && !await this.strategyRepository?.getById(job.strategyId, job.ownerId, { coalesce: false })) throw revoked();
      if (job.briefId && !await this.strategyRepository?.getById(job.briefId, job.ownerId, { coalesce: false })) throw revoked();
      if (job.taskId && !(await this.plannerRepository?.list(job.ownerId, { coalesce: false }) || []).some(task => task.id === job.taskId)) throw revoked();
      if (this.jobStore) {
        const durable = await this.readCheckpoint(job.id, job.ownerId);
        if (!durable || durable.ownerId !== job.ownerId || ['cancelled', 'deleted', 'interrupted'].includes(durable.status)) throw revoked();
      }
    } catch (error) { job.abortController.abort(error); throw error; }
  }

  snapshot(job) {
    return Object.fromEntries(['executionFence', 'id', 'messageId', 'ownerId', 'sessionId', 'chatId', 'limitOperationId', 'backgroundPromoted', 'dispatchMode', 'dispatchState', 'retryPending', 'taskAttemptId', 'userCancelled', 'prompt', 'language', 'googleSearchEnabled', 'strategyId', 'briefId', 'taskId', 'strategyContext', 'taskContext', 'privacySnapshot', 'status', 'steps', 'sources', 'verifiedResearchSources', 'artifacts', 'content', 'error', 'groundingMetadata', 'createdAt', 'deadlineAt', 'checkpoint', 'usageByModel', 'model', 'provider'].map(key => [key, structuredClone(job[key])]));
  }

  readCheckpoint(jobId, ownerId) {
    if (this.jobStore?.readJob) return this.jobStore.readJob(jobId, ownerId);
    return this.jobStore?.read(`research:${jobId}`);
  }

  mutateCheckpoint(jobId, ownerId, operation) {
    if (this.jobStore?.mutateJob) return this.jobStore.mutateJob(jobId, ownerId, operation);
    return this.jobStore?.mutate(`research:${jobId}`, operation);
  }

  async persistCheckpoint(jobId, patch, { create = false, control = false, worker = this.activeJobs.get(jobId) } = {}) {
    if (!this.jobStore) return;
    const job = worker;
    if (!create && !control) await this.assertJobOwned(job || { id: jobId, executionFence: patch.executionFence });
    const fence = patch.executionFence ?? job?.executionFence;
    if (create) await this.jobStore.index?.(patch);
    const snapshot = await this.mutateCheckpoint(jobId, patch.ownerId || job?.ownerId, async current => {
      if (!control) await job?.executionLease?.lease.assertOwned?.();
      // CAS fencing rejects late writes even if a successor is also running.
      if ((create && current?.executionFence !== undefined) || (!create && !control && current?.executionFence !== fence)) throw Object.assign(new Error('Research ownership lost'), { code: 'EXECUTION_LOCK_LOST' });
      if (!current && !create) throw revoked();
      if (current && patch.ownerId && current.ownerId !== patch.ownerId) throw revoked();
      if (!control && !isWithinGroundedRetention(current?.createdAt || patch.createdAt)) throw revoked();
      if (current && patch.status !== 'deleted' && (['cancelled', 'deleted', 'interrupted'].includes(current.status) || (terminal(current.status) && !current.completionPending && patch.status && current.status !== patch.status))) {
        if (current?.status === patch.status && !(current.completionPending && patch.completionPending === false)) return { value: current, result: current };
        if (current?.status !== patch.status) throw revoked();
      }
      const next = { ...(current || {}), ...patch, version: 1, updatedAt: new Date().toISOString() };
      return { value: next, result: next };
    });
    if (terminal(snapshot.status) && !snapshot.completionPending) {
      await this.jobStore.removeActive?.({ id: jobId, ownerId: patch.ownerId || job?.ownerId }).catch(() => {});
    }
  }

  async prepareJob(job) {
    await this.persistCheckpoint(job.id, this.snapshot(job), { create: true });
  }

  async prepareIntent(job) {
    await this.persistCheckpoint(job.id, this.snapshot(job), { create: true });
  }

  async createResearchJob(args) {
    if (!this.acceptNewJobs) throw Object.assign(new Error("Research is disabled"), { code: "RESEARCH_DISABLED", status: 503 });
    if (this.stopping || this.pendingOwners.has(args.ownerId) || this.hasActiveJobForOwner(args.ownerId)) {
      throw Object.assign(new Error('Execution busy'), {
        code: 'EXECUTION_BUSY',
        limitReason: 'RESEARCH_ALREADY_RUNNING',
        status: 429,
      });
    }
    const useCloudTasks = Boolean(this.cloudTasks?.isEnabled?.());
    if (useCloudTasks && this.redis?.isReady && await this.redis.get(queuedOwnerKey(args.ownerId)).catch(() => null)) {
      throw Object.assign(new Error('Execution busy'), {
        code: 'EXECUTION_BUSY',
        limitReason: 'RESEARCH_ALREADY_RUNNING',
        status: 429,
      });
    }
    this.pendingOwners.add(args.ownerId);
    const controller = new AbortController();
    const request = executionContext.getStore();
    let lease;
    let queuedMarkerSet = false;
    /** @type {{lease: object, controller: AbortController, intent?: {id: string}, backgroundReservation?: {release(): Promise<unknown>}}} */
    let admission;
    try {
      await request?.assertAuthorized?.();
      lease = request?.transferToBackground ? request.transferToBackground() : await acquireOwnerExecutionLease(this.redis, args.ownerId, controller, { lane: 'research' });
      // prepareJob runs before execution starts, so admission is held through persistence.
      // Per-call lease is passed through args rather than shared mutable callback state.
      admission = { lease, controller };
      const result = await super.createResearchJob({ ...args, sessionId: request?.sessionId, executionLease: admission });
      if (useCloudTasks) {
        if (this.redis?.isReady) {
          await this.redis.set(queuedOwnerKey(args.ownerId), result.jobId, { EX: 30 }).catch(() => {});
          queuedMarkerSet = true;
        }
        try {
          await this.cloudTasks.enqueueResearchTask({
            ownerId: args.ownerId,
            jobId: result.jobId,
            mode: 'start',
          });
        } catch (enqueueErr) {
          const createdJob = this.activeJobs.get(result.jobId);
          if (createdJob) {
            this.clearForegroundTimers(createdJob);
            createdJob.detachLease?.();
            this.activeJobs.delete(result.jobId);
          }
          if (queuedMarkerSet && this.redis?.isReady) {
            await this.redis.del(queuedOwnerKey(args.ownerId)).catch(() => {});
          }
          await this.persistCheckpoint(result.jobId, {
            ownerId: args.ownerId,
            status: 'failed',
            dispatchState: 'dispatch_failed',
            error: 'Research dispatch failed.',
            prompt: null,
            strategyContext: null,
            taskContext: null,
            checkpoint: null,
          }, { control: true }).catch(() => {});
          await this.jobStore?.removeActive?.({ id: result.jobId, ownerId: args.ownerId }).catch(() => {});
          throw Object.assign(new Error('Failed to dispatch Research task'), {
            code: 'EXECUTION_UNAVAILABLE',
            status: 503,
            cause: enqueueErr,
          });
        }
        // Hand off ownership cleanly from the API replica to the Cloud Tasks worker.
        const createdJob = this.activeJobs.get(result.jobId);
        if (createdJob) {
          this.clearForegroundTimers(createdJob);
          createdJob.detachLease?.();
          this.activeJobs.delete(result.jobId);
        }
        if (typeof request?.releaseExecutionLeaseForCloudTasks === 'function') {
          await request.releaseExecutionLeaseForCloudTasks();
        } else {
          if (request && !request.mutationPending && !request.mutationCommitted) {
            request.isBackgroundJob = false;
          }
          await lease?.release?.();
        }
      }
      return result;
    } catch (error) {
      const failedJobId = admission?.intent?.id;
      const failedJob = failedJobId ? this.activeJobs.get(failedJobId) : null;
      if (failedJob && failedJob.ownerId === args.ownerId && !failedJob.executionPromise) {
        failedJob.detachLease?.();
        failedJob.abortController.abort(error);
        this.activeJobs.delete(failedJobId);
      }
      if (queuedMarkerSet && this.redis?.isReady) {
        await this.redis.del(queuedOwnerKey(args.ownerId)).catch(() => {});
      }
      if (admission?.intent && error?.code !== 'EXECUTION_UNAVAILABLE') {
        await this.persistCheckpoint(admission.intent.id, { ownerId: args.ownerId, status: 'failed', error: 'Research initialization failed.', prompt: null, strategyContext: null, taskContext: null, checkpoint: null }, { worker: { ...admission.intent, executionLease: admission } }).catch(() => {});
      }
      await admission?.backgroundReservation?.release().catch(() => {});
      if (request && !request.mutationPending && !request.mutationCommitted) {
        request.isBackgroundJob = false;
        if (!error?.status || error.status >= 500) request.preCommitFailure = true;
      }
      await lease?.release();
      throw error;
    } finally { this.pendingOwners.delete(args.ownerId); }
  }

  async executeJob(jobId, options = {}) {
    const job = this.activeJobs.get(jobId);
    if (!job) return { outcome: 'not_found' };
    let checking = false;
    const authority = setInterval(async () => {
      if (checking) return;
      checking = true;
      try { await this.assertJobAuthorized(job); } catch {} finally { checking = false; }
    }, 1000);
    authority.unref();
    let delegated = false;
    let isRestart = false;
    let result = { outcome: 'completed' };
    try {
      if (job.executionFence === undefined) await this.claimJob(job);
      await this.assertJobAuthorized(job);
      delegated = true;
      result = await super.executeJob(jobId, options);
    } catch (error) {
      job.abortController.abort(error);
      const code = String(job.abortController.signal.reason?.code || error?.code || '');
      const transientRestart = ['RESEARCH_RESTART', 'SERVER_SHUTDOWN', 'TASK_CLIENT_DISCONNECTED'].includes(code);
      const uncertain = Boolean(job.checkpoint?.synthesisDispatch && !job.checkpoint?.synthesis);
      isRestart = options.cloudTaskMode
        ? Boolean(transientRestart && !options.isFinalAttempt && !uncertain && !job.userCancelled)
        : code === 'RESEARCH_RESTART';
      job.status = isRestart ? 'pending' : (transientRestart && options.cloudTaskMode ? 'interrupted' : 'cancelled');
      job.retryPending = isRestart;
      job.error = isRestart ? null : (job.language === 'en' ? 'Research was canceled.' : 'Araşdırma dayandırıldı.');
      await this.persistJobMessage(job).catch(() => {});
      await this.broadcast(jobId, {
        type: isRestart ? 'step' : 'failed',
        status: job.status,
        error: job.error,
        steps: job.steps,
      });
      result = {
        outcome: isRestart ? 'retry' : (transientRestart && options.cloudTaskMode ? 'terminal_exhausted' : 'domain_error'),
        status: job.status,
        code: code || 'RESEARCH_FAILED',
      };
    } finally {
      clearInterval(authority);
      if (!delegated && job.backgroundReservation) {
        if (isRestart) {
          job.backgroundReservation.stopHeartbeat();
        } else if (job.userCancelled || job.abortController?.signal?.reason?.code === 'USER_CANCELLED') {
          await job.backgroundReservation.commit('user_cancelled').catch(() => {});
        } else {
          await job.backgroundReservation.release().catch(() => {});
        }
      }
      job.detachLease?.();
      await job.executionLease?.lease.release();
    }
    return result;
  }

  async executeQueuedTask({ ownerId, jobId, attemptId, signal = null, isFinalAttempt = true } = {}) {
    if (!ownerId || !jobId || !this.jobStore) return { outcome: 'not_found' };
    const saved = await this.readCheckpoint(jobId, ownerId);
    if (!saved || saved.ownerId !== ownerId || saved.status === 'deleted') {
      return { outcome: 'not_found' };
    }
    if (!isWithinGroundedRetention(saved.createdAt)) {
      await this.persistCheckpoint(jobId, {
        ownerId, status: 'deleted', prompt: null, content: null, checkpoint: null,
        strategyContext: null, taskContext: null, sources: [], steps: [], groundingMetadata: null,
      }, { control: true }).catch(() => {});
      return { outcome: 'already_terminal', status: 'deleted' };
    }
    if (terminal(saved.status) && !saved.completionPending) {
      return { outcome: 'already_terminal', status: saved.status };
    }
    if (this.redis?.isReady) {
      const queuedVal = await this.redis.get(queuedOwnerKey(ownerId)).catch(() => null);
      if (queuedVal === jobId) {
        await this.redis.del(queuedOwnerKey(ownerId)).catch(() => {});
      }
    }
    if (this.pendingOwners.has(ownerId) || this.hasActiveJobForOwner(ownerId)) {
      return { outcome: 'lease_busy' };
    }

    const controller = new AbortController();
    const onExternalAbort = () => {
      if (!controller.signal.aborted) {
        controller.abort(signal?.reason || Object.assign(new Error('Task aborted'), { code: 'TASK_CLIENT_DISCONNECTED', transient: true }));
      }
    };
    if (signal) {
      if (signal.aborted) onExternalAbort();
      else signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    this.pendingOwners.add(ownerId);
    let lease = null;
    try {
      try {
        lease = await acquireOwnerExecutionLease(this.redis, ownerId, controller, { lane: 'research' });
      } catch (leaseErr) {
        if (leaseErr?.code === 'EXECUTION_BUSY' || leaseErr?.status === 429) {
          if (!controller.signal.aborted) {
            await new Promise((resolve) => setTimeout(resolve, 250));
            if (!controller.signal.aborted) {
              try {
                lease = await acquireOwnerExecutionLease(this.redis, ownerId, controller, { lane: 'research' });
              } catch (retryErr) {
                if (retryErr?.code === 'EXECUTION_BUSY' || retryErr?.status === 429) {
                  return { outcome: 'lease_busy' };
                }
                throw retryErr;
              }
            }
          }
          if (!lease) return { outcome: 'lease_busy' };
        } else {
          throw leaseErr;
        }
      }

      const job = {
        ...saved,
        steps: saved.steps?.length ? saved.steps : this.createInitialSteps(saved.language),
        modelImprovement: false,
        startedAt: Date.now(),
        subscribers: new Set(),
        foregroundStreams: 0,
        foregroundAttachTimer: null,
        foregroundDisconnectTimer: null,
        taskAttemptId: attemptId,
        abortController: controller,
        executionLease: { lease, controller },
      };

      if (saved.completionPending) {
        await this.claimJob(job);
        if (saved.status !== 'cancelled') {
          job.status = 'completed';
          if (await this.publishCompletion(job)) {
            await this.backgroundExecutionLimiter?.commitExisting({
              ownerId: job.ownerId,
              kind: 'research',
              operationId: job.limitOperationId || job.id,
              outcome: 'completed',
            }).catch(() => {});
            const completionHooks = this.recordCompletion(job);
            if (completionHooks) {
              let hookTimer;
              await Promise.race([
                Promise.resolve(completionHooks).catch(() => {}),
                new Promise((resolve) => {
                  hookTimer = setTimeout(resolve, 2000);
                  hookTimer.unref?.();
                }),
              ]).finally(() => clearTimeout(hookTimer));
            }
            return { outcome: 'completed', status: 'completed' };
          }
          return { outcome: 'retry', code: 'COMPLETION_PUBLISH_RETRY' };
        }
        job.status = 'cancelled';
        job.content = '';
        job.groundingMetadata = null;
        await this.rollbackJobArtifacts(job).catch(() => {});
        await this.persistCheckpoint(job.id, {
          ...this.snapshot(job),
          artifacts: [], prompt: null, strategyContext: null, taskContext: null, checkpoint: null, completionPending: false,
        }, { worker: job });
        await this.backgroundExecutionLimiter?.releaseUnowned({
          ownerId: job.ownerId,
          kind: 'research',
          operationId: job.limitOperationId || job.id,
        }).catch(() => {});
        return { outcome: 'cancelled', status: 'cancelled' };
      }

      if (saved.checkpoint?.synthesisDispatch && !saved.checkpoint?.synthesis) {
        job.status = 'failed';
        job.error = 'Research dispatch uncertain.';
        await this.claimJob(job).catch(() => {});
        await this.persistJobMessage(job).catch(() => {});
        await this.backgroundExecutionLimiter?.releaseUnowned({
          ownerId: job.ownerId,
          kind: 'research',
          operationId: job.limitOperationId || job.id,
        }).catch(() => {});
        return { outcome: 'domain_error', status: 'failed', code: 'RESEARCH_DISPATCH_UNCERTAIN' };
      }

      if (saved.version !== 1 || !saved.privacySnapshot || !saved.deadlineAt || saved.deadlineAt <= Date.now()) {
        job.status = 'interrupted';
        await this.claimJob(job).catch(() => {});
        await this.persistJobMessage(job).catch(() => {});
        await this.backgroundExecutionLimiter?.releaseUnowned({
          ownerId: job.ownerId,
          kind: 'research',
          operationId: job.limitOperationId || job.id,
        }).catch(() => {});
        return { outcome: 'domain_error', status: 'interrupted', code: 'EXECUTION_TIMEOUT' };
      }

      if (this.redis?.isReady) {
        const fgCountRaw = await this.redis.get(fgCountKey(jobId)).catch(() => null);
        const fgCount = Number.parseInt(String(fgCountRaw || '0'), 10);
        if (Number.isSafeInteger(fgCount) && fgCount > 0) {
          job.foregroundStreams = fgCount;
        }
      }

      await this.claimJob(job);
      await this.assertJobAuthorized(job);
      if (this.backgroundExecutionLimiter && job.backgroundPromoted) {
        job.backgroundReservation = await this.backgroundExecutionLimiter.reserve({
          ownerId: job.ownerId,
          kind: 'research',
          operationId: job.limitOperationId || job.id,
          allowReclaim: true,
        });
      }
      if (this.backgroundExecutionLimiter && !job.backgroundPromoted && job.foregroundStreams === 0) {
        job.foregroundAttachTimer = setTimeout(() => {
          job.foregroundAttachTimer = null;
          void this.handleForegroundDisconnect(job);
        }, this.foregroundAttachGraceMs);
        job.foregroundAttachTimer.unref?.();
      }
      this.activeJobs.set(job.id, job);
      const context = {
        ownerId: job.ownerId,
        privacySnapshot: job.privacySnapshot,
        signal: job.abortController.signal,
        controller: job.abortController,
        guest: false,
        isBackgroundJob: true,
        assertAuthorized: () => this.assertJobAuthorized(job),
        onProviderUsage: usage => this.recordProviderUsage(job, usage),
      };
      const execPromise = executionContext.run(context, () =>
        this.executeJob(job.id, { attemptId, isFinalAttempt, cloudTaskMode: true, externalSignal: signal }),
      );
      job.executionPromise = execPromise;
      this.runningJobPromises.add(execPromise);
      try {
        return await execPromise;
      } finally {
        this.runningJobPromises.delete(execPromise);
      }
    } catch (error) {
      if (error?.code === 'EXECUTION_REVOKED') {
        await this.persistCheckpoint(jobId, {
          ownerId, status: 'cancelled', prompt: null, content: null, checkpoint: null,
          strategyContext: null, taskContext: null, sources: [], groundingMetadata: null,
        }, { control: true }).catch(() => {});
        await this.jobStore?.removeActive?.({ id: jobId, ownerId }).catch(() => {});
        return { outcome: 'domain_error', status: 'cancelled', code: 'EXECUTION_REVOKED' };
      }
      await lease?.release?.().catch(() => {});
      throw error;
    } finally {
      if (signal) signal.removeEventListener('abort', onExternalAbort);
      this.pendingOwners.delete(ownerId);
    }
  }

  async persistJobMessage(job) {
    await this.assertJobOwned(job);
    if (!job.abortController?.signal.aborted && !['failed', 'cancelled', 'interrupted'].includes(job.status)) await this.assertJobAuthorized(job);
    if (this.jobStore && job.status === 'completed') {
      // Keep the durable result recoverable until the fenced chat projection is published.
      await this.persistCheckpoint(job.id, { ...this.snapshot(job), status: 'running', completionPending: true }, { worker: job });
      if (await this.publishCompletion(job)) return true;
      if (this.activeJobs.get(job.id) === job) this.activeJobs.delete(job.id);
      return false;
    }
    await this.persistCheckpoint(job.id, this.snapshot(job), { worker: job });
    await super.persistJobMessage(job);
  }

  async publishCompletion(job) {
    try {
      await this.assertJobAuthorized(job);
      await super.persistJobMessage(job, { retryProjection: true });
      await this.assertJobAuthorized(job);
      await this.persistCheckpoint(job.id, { status: 'completed', completionPending: false }, { worker: job });
      return true;
    } catch {
      // Recovery retries the saved result without running models or deleting its artifacts.
      return false;
    }
  }

  async rollbackJobArtifacts(job) {
    await this.assertJobOwned(job);
    return super.rollbackJobArtifacts(job);
  }

  broadcast(jobId, eventData) {
    const job = this.activeJobs.get(jobId);
    if (!job) return Promise.resolve();
    return this.assertJobOwned(job).then(() => {
      super.broadcast(jobId, eventData);
      if (eventData && this.redis?.isReady) return this.redis.publish(`helmer:research:${jobId}`, JSON.stringify(eventData));
    }).catch(() => {});
  }

  trackSignalPromise(promise, timeoutMs = 1500) {
    if (!promise) return Promise.resolve();
    let timer;
    const bounded = Promise.race([
      Promise.resolve(promise).catch(() => {}),
      new Promise((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        timer.unref?.();
      }),
    ]).finally(() => {
      if (timer) clearTimeout(timer);
      this.pendingSignalPromises.delete(bounded);
    });
    this.pendingSignalPromises.add(bounded);
    return bounded;
  }

  syncForegroundSignal(jobId, ownerId, action, { local = false, timeoutMs = 1500 } = {}) {
    if (!this.redis?.isReady || !jobId || !ownerId) return Promise.resolve();
    const ops = [];
    if (action === 'attach') {
      if (typeof this.redis.incr === 'function') {
        ops.push(this.redis.incr(fgCountKey(jobId)).then(() => this.redis.expire?.(fgCountKey(jobId), 900)).catch(() => {}));
      }
      if (!local && typeof this.redis.publish === 'function') {
        ops.push(this.redis.publish('helmer:research:fg-stream', JSON.stringify({ jobId, ownerId, action: 'attach' })).catch(() => {}));
      }
    } else if (action === 'detach') {
      if (typeof this.redis.eval === 'function') {
        ops.push(this.redis.eval(LUA_DECR_FLOOR_ZERO, { keys: [fgCountKey(jobId)], arguments: [] }).catch(() => {}));
      }
      if (!local && typeof this.redis.publish === 'function') {
        ops.push(this.redis.publish('helmer:research:fg-stream', JSON.stringify({ jobId, ownerId, action: 'detach' })).catch(() => {}));
      }
    }
    if (!ops.length) return Promise.resolve();
    return this.trackSignalPromise(Promise.allSettled(ops), timeoutMs);
  }

  attachForegroundStream(jobId, ownerId) {
    if (super.attachForegroundStream(jobId, ownerId)) {
      void this.syncForegroundSignal(jobId, ownerId, 'attach', { local: true });
      return true;
    }
    if (this.redis?.isReady && jobId && ownerId) {
      void this.syncForegroundSignal(jobId, ownerId, 'attach', { local: false });
      return true;
    }
    return false;
  }

  detachForegroundStream(jobId, ownerId) {
    if (super.detachForegroundStream(jobId, ownerId)) {
      void this.syncForegroundSignal(jobId, ownerId, 'detach', { local: true });
      return true;
    }
    if (this.redis?.isReady && jobId && ownerId) {
      void this.syncForegroundSignal(jobId, ownerId, 'detach', { local: false });
      return true;
    }
    return false;
  }

  async detachForegroundStreamAsync(jobId, ownerId, { timeoutMs = 1500 } = {}) {
    if (super.detachForegroundStream(jobId, ownerId)) {
      await this.syncForegroundSignal(jobId, ownerId, 'detach', { local: true, timeoutMs });
      return true;
    }
    if (this.redis?.isReady && jobId && ownerId) {
      await this.syncForegroundSignal(jobId, ownerId, 'detach', { local: false, timeoutMs });
      return true;
    }
    return false;
  }

  async promoteJobToBackground(jobId, ownerId, { allowReclaim = false } = {}) {
    if (this.activeJobs.has(jobId)) {
      return super.promoteJobToBackground(jobId, ownerId, { allowReclaim });
    }
    const remote = ownerId ? await this.readCheckpoint(jobId, ownerId) : null;
    if (!remote || remote.ownerId !== ownerId || remote.status === 'deleted') {
      throw Object.assign(new Error('Araşdırma işi tapılmadı.'), { code: 'NOT_FOUND', status: 404 });
    }
    if (terminal(remote.status)) {
      throw Object.assign(new Error('Araşdırma işi artıq tamamlanıb.'), { code: 'JOB_ALREADY_FINISHED', status: 409 });
    }
    if (remote.backgroundPromoted) {
      return { ok: true, background: true, alreadyBackground: true, jobId };
    }
    let reservation = null;
    if (remote.status === 'pending' && remote.dispatchMode === 'cloud_tasks') {
      try {
        if (this.backgroundExecutionLimiter) {
          reservation = await this.backgroundExecutionLimiter.reserve({
            ownerId,
            kind: 'research',
            operationId: remote.limitOperationId || jobId,
            allowReclaim,
          });
        }
        const casOutcome = await this.mutateCheckpoint(jobId, ownerId, (current) => {
          // The store writes whatever is returned: omitting value would erase the job.
          if (!current || current.ownerId !== ownerId || current.status === 'deleted') {
            return { value: current, result: 'not_found' };
          }
          if (terminal(current.status)) {
            return { value: current, result: 'terminal' };
          }
          if (current.backgroundPromoted) {
            return { value: current, result: 'already' };
          }
          if (current.status !== 'pending') {
            return { value: current, result: 'running_now' };
          }
          return {
            value: { ...current, backgroundPromoted: true, updatedAt: Date.now() },
            result: 'promoted',
          };
        });
        if (casOutcome === 'promoted') {
          reservation?.stopHeartbeat?.();
          return { ok: true, background: true, jobId };
        }
        if (casOutcome === 'already') {
          reservation?.stopHeartbeat?.();
          return { ok: true, background: true, alreadyBackground: true, jobId };
        }
        if (casOutcome === 'not_found') {
          if (reservation) await reservation.release().catch(() => {});
          throw Object.assign(new Error('Araşdırma işi tapılmadı.'), { code: 'NOT_FOUND', status: 404 });
        }
        if (casOutcome === 'terminal') {
          if (reservation) await reservation.release().catch(() => {});
          throw Object.assign(new Error('Araşdırma işi artıq tamamlanıb.'), { code: 'JOB_ALREADY_FINISHED', status: 409 });
        }
        // 'running_now': worker claimed job concurrently; fall through to Redis pubsub ack reusing reservation.
      } catch (err) {
        if (reservation) await reservation.release().catch(() => {});
        throw err;
      }
    }
    if (!this.redis?.isReady) {
      if (reservation) await reservation.release().catch(() => {});
      throw Object.assign(new Error('Execution unavailable'), { code: 'EXECUTION_UNAVAILABLE', status: 503 });
    }
    const ackKey = `helmer:research:promote-ack:${jobId}`;
    try {
      if (!reservation && this.backgroundExecutionLimiter) {
        reservation = await this.backgroundExecutionLimiter.reserve({
          ownerId,
          kind: 'research',
          operationId: remote.limitOperationId || jobId,
          allowReclaim,
        });
      }
      await this.redis.del(ackKey).catch(() => {});
      await this.redis.publish('helmer:research:promote', JSON.stringify({ jobId, ownerId })).catch(() => {});
      for (let i = 0; i < 80; i++) {
        const rawAck = await this.redis.get(ackKey).catch(() => null);
        if (rawAck) {
          const ack = JSON.parse(rawAck);
          if (ack.ok) {
            reservation?.stopHeartbeat?.();
            return { ok: true, background: true, jobId };
          }
          if (reservation) await reservation.release().catch(() => {});
          throw Object.assign(new Error(ack.code || 'EXECUTION_BUSY'), {
            code: ack.code || 'EXECUTION_BUSY',
            status: ack.status || 429,
            ...(ack.limitReason ? { limitReason: ack.limitReason } : {}),
            ...(Number.isSafeInteger(ack.retryAfterSeconds) ? { retryAfterSeconds: ack.retryAfterSeconds } : {}),
            ...(Number.isFinite(ack.nextAvailableAt) ? { nextAvailableAt: ack.nextAvailableAt } : {}),
            ...(Number.isSafeInteger(ack.limit) ? { limit: ack.limit } : {}),
            ...(Number.isSafeInteger(ack.windowMinutes) ? { windowMinutes: ack.windowMinutes } : {}),
          });
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      if (reservation) await reservation.release().catch(() => {});
      throw Object.assign(new Error('Araşdırma işini arxa plana keçirmək mümkün olmadı.'), { code: 'JOB_UNAVAILABLE', status: 409 });
    } catch (err) {
      if (reservation) await reservation.release().catch(() => {});
      throw err;
    }
  }

  // A dropped task leaves its job pending or running forever: workers refuse it after deadlineAt.
  async settleStaleQueuedJob(remote, ownerId) {
    if (!remote || remote.ownerId !== ownerId || !['pending', 'running'].includes(remote.status) || remote.completionPending ||
        remote.dispatchMode !== 'cloud_tasks' || !remote.deadlineAt || Date.now() < remote.deadlineAt + STALE_JOB_GRACE_MS ||
        !this.redis?.isReady) return remote;
    try {
      if (await this.redis.get(`helmer:research:lease:${remote.id}`)) return remote;
      const settled = await this.mutateCheckpoint(remote.id, ownerId, current => {
        if (!current || current.ownerId !== ownerId || current.status !== remote.status || current.completionPending ||
            current.executionFence !== remote.executionFence) return { value: current, result: null };
        const value = {
          ...current, status: 'interrupted', dispatchState: 'settled', error: null,
          prompt: null, strategyContext: null, taskContext: null, checkpoint: null, updatedAt: new Date().toISOString(),
        };
        return { value, result: value };
      });
      if (!settled) return await this.readCheckpoint(remote.id, ownerId);
      await this.jobStore.removeActive?.({ id: settled.id, ownerId }).catch(() => {});
      await this.chatRepository.patchResearchMessage?.(settled.chatId, ownerId, settled.id,
        { status: 'interrupted', updatedAt: settled.updatedAt }, { executionFence: settled.executionFence }).catch(() => {});
      await this.backgroundExecutionLimiter?.releaseUnowned({
        ownerId, kind: 'research', operationId: settled.limitOperationId || settled.id,
      }).catch(() => {});
      return settled;
    } catch {
      return remote;
    }
  }

  async getJob(jobId, ownerId) {
    if (!ownerId || !/^[A-Za-z0-9_-]{1,80}$/.test(String(jobId || ''))) return null;
    const active = this.activeJobs.get(jobId);
    if (active && (!this.jobStore || active.status !== 'completed')) return super.getJob(jobId, ownerId);
    const remote = await this.settleStaleQueuedJob(await this.readCheckpoint(jobId, ownerId), ownerId);
    if (!remote) return super.getJob(jobId, ownerId);
    if (remote.ownerId !== ownerId || remote.status === 'deleted' || !isWithinGroundedRetention(remote.createdAt)) return null;
    const chat = remote.chatId ? await this.chatRepository.getById(remote.chatId, ownerId, { coalesce: false }) : null;
    if (!chat || chat.deleted) {
      await this.persistCheckpoint(jobId, { ownerId, status: 'deleted', prompt: null, content: null, checkpoint: null, strategyContext: null, taskContext: null, sources: [], steps: [], groundingMetadata: null }, { control: true }).catch(() => {});
      return null;
    }
    const verified = remote.verifiedResearchSources === true;
    return { id: remote.id || jobId, chatId: remote.chatId, status: remote.status, backgroundPromoted: Boolean(remote.backgroundPromoted), steps: remote.steps || [], sources: verified ? remote.sources || [] : [], groundingMetadata: verified && !remote.completionPending ? remote.groundingMetadata || null : null, content: remote.completionPending ? '' : remote.content || '', error: remote.error || null, createdAt: remote.createdAt, updatedAt: remote.updatedAt };
  }

  subscribe(jobId, ownerId, listener) {
    const unsubscribeLocal = super.subscribe(jobId, ownerId, listener);
    let remoteSub, hubUnsub, closed = false;
    const releaseRemote = () => {
      if (hubUnsub) {
        this.hubUnsubscribes.delete(hubUnsub);
        try { hubUnsub(); } catch {}
        hubUnsub = undefined;
      }
      if (!remoteSub) return;
      this.subClients.delete(remoteSub);
      try {
        if (typeof remoteSub.destroy === 'function') remoteSub.destroy();
        else void remoteSub.quit().catch(() => {});
      } catch {}
      remoteSub = undefined;
    };
    if (!this.activeJobs.has(jobId)) {
      if (this.pubsubHub?.isSupported?.()) {
        (async () => {
          try {
            if (!await this.getJob(jobId, ownerId) || closed) return;
            const unsub = await this.pubsubHub.subscribe(`helmer:research:${jobId}`, async message => {
              try { if (!closed && await this.getJob(jobId, ownerId)) listener(JSON.parse(message)); } catch {}
            });
            if (closed) {
              unsub?.();
              return;
            }
            hubUnsub = unsub;
            this.hubUnsubscribes.add(unsub);
          } catch { releaseRemote(); }
        })();
      } else if (this.redis?.isReady && typeof this.redis.duplicate === 'function') {
        (async () => {
          try {
            if (!await this.getJob(jobId, ownerId) || closed) return;
            const sub = this.redis.duplicate({ socket: { connectTimeout: 5000, reconnectStrategy: false } });
            remoteSub = sub;
            this.subClients.add(sub);
            sub.on?.('error', () => { if (remoteSub === sub) releaseRemote(); });
            await sub.connect();
            if (closed || remoteSub !== sub) return;
            await sub.subscribe(`helmer:research:${jobId}`, async message => {
              try { if (!closed && await this.getJob(jobId, ownerId)) listener(JSON.parse(message)); } catch {}
            });
          } catch { releaseRemote(); }
        })();
      }
    }
    return () => {
      closed = true;
      unsubscribeLocal?.();
      releaseRemote();
    };
  }

  async cancelJob(jobId, ownerId, { userInitiated = true } = {}) {
    const visible = ownerId ? await this.getJob(jobId, ownerId) : null;
    if (!visible || terminal(visible.status)) return false;
    const current = await this.readCheckpoint(jobId, ownerId);
    const opId = current?.limitOperationId || jobId;
    if (userInitiated !== false) {
      await this.backgroundExecutionLimiter?.markUserCancelled({
        ownerId,
        kind: 'research',
        operationId: opId,
      }).catch(() => {});
    }
    if (current && !terminal(current.status)) {
      await this.persistCheckpoint(jobId, {
        ownerId,
        status: 'cancelled',
        ...(userInitiated !== false ? { userCancelled: true } : {}),
      }, { control: true });
    }
    await super.cancelJob(jobId, ownerId, { userInitiated });
    if (this.redis?.isReady) {
      await this.redis.publish('helmer:research:cancel', JSON.stringify({
        jobId,
        ownerId,
        userInitiated: userInitiated !== false,
      })).catch(() => {});
    }
    return true;
  }

  async resumeOrphanedJobs() {
    if (!this.acceptNewJobs || this.stopping || this.recovering || !this.jobStore) return;
    if (this.cloudTasks?.isEnabled?.() || process.env.CLOUD_TASKS_ENABLED === 'true') return;
    this.recovering = true;
    try {
      await runWithLeaderLock({
        redis: this.redis,
        key: 'helmer:leader:research-orphan-sweep',
        ttlMs: 45000,
        fn: async () => {
      const page = this.jobStore.activePage
        ? await this.jobStore.activePage(this.recoveryCursor)
        : { records: (await this.jobStore.entries()).filter(entry => entry.key?.startsWith('research:')) };
      this.recoveryCursor = page.cursor;
      for (const entry of page.records) {
        if (this.stopping) break;
        const saved = entry.value;
        if (!saved || saved.dispatchMode === 'cloud_tasks' || !isWithinGroundedRetention(saved.createdAt) ||
            (terminal(saved.status) && !saved.completionPending) || this.activeJobs.has(saved.id)) continue;
        if (this.openAIClient && saved.provider !== 'openai' && !saved.completionPending) continue;
        if (!this.openAIClient && saved.provider === 'openai' && !saved.completionPending) continue;
        if (this.redis?.isReady && await this.redis.get(`helmer:research:lease:${saved.id}`)) continue;
        if (this.pendingOwners.has(saved.ownerId)) continue;
        if (this.hasActiveJobForOwner(saved.ownerId)) continue;
        if (this.backgroundExecutionLimiter && saved.backgroundPromoted === false && !saved.completionPending) {
          await this.persistCheckpoint(saved.id, { ownerId: saved.ownerId, status: 'interrupted', error: saved.language === 'en' ? 'Research interrupted when connection ended.' : 'Bağlantı kəsildiyi üçün araşdırma dayandı.' }, { control: true }).catch(() => {});
          continue;
        }
        this.pendingOwners.add(saved.ownerId);
        let lease;
        const job = { ...saved, steps: saved.steps?.length ? saved.steps : this.createInitialSteps(saved.language), modelImprovement: false, startedAt: Date.now(), subscribers: new Set(), abortController: new AbortController() };
        try {
          lease = await acquireOwnerExecutionLease(this.redis, job.ownerId, job.abortController, { lane: 'research' });
          if (this.stopping) { await lease.release(); break; }
          job.executionLease = { lease };
          if (saved.completionPending) {
            try {
              let chatRemoved = false;
              try {
                await this.claimJob(job);
              } catch (error) {
                if (error?.code !== 'EXECUTION_REVOKED') throw error;
                const latest = await this.readCheckpoint(job.id, job.ownerId).catch(() => null);
                if (!latest || (terminal(latest.status) && !latest.completionPending) || !isWithinGroundedRetention(latest.createdAt)) {
                  await this.jobStore.removeActive?.(job).catch(() => {});
                  continue;
                }
                chatRemoved = true;
              }
              if (!chatRemoved && saved.status !== 'cancelled') {
                job.status = 'completed';
                if (await this.publishCompletion(job)) {
                  await this.backgroundExecutionLimiter?.commitExisting({
                    ownerId: job.ownerId,
                    kind: 'research',
                    operationId: job.limitOperationId || job.id,
                    outcome: 'completed',
                  }).catch(() => {});
                  this.recordCompletion(job);
                  continue;
                }
                if (job.abortController.signal.reason?.code !== 'EXECUTION_REVOKED') continue;
              }
              job.status = 'cancelled';
              job.content = '';
              job.groundingMetadata = null;
              await this.rollbackJobArtifacts(job).catch(() => {});
              if (!chatRemoved) {
                await super.persistJobMessage(job, { retryProjection: true }).catch(err => {
                  if (err?.code !== 'EXECUTION_REVOKED' && err?.code !== 'NOT_FOUND' && !/removed/i.test(String(err?.message || ''))) throw err;
                });
              }
              await this.persistCheckpoint(
                job.id,
                { ...this.snapshot(job), artifacts: [], prompt: null, strategyContext: null, taskContext: null, checkpoint: null, completionPending: false },
                { worker: job },
              );
              await this.backgroundExecutionLimiter?.releaseUnowned({
                ownerId: job.ownerId,
                kind: 'research',
                operationId: job.limitOperationId || job.id,
              }).catch(() => {});
            } finally { await lease.release(); }
            continue;
          }
          await this.claimJob(job);
          if (saved.version !== 1 || !saved.privacySnapshot || !saved.deadlineAt || saved.deadlineAt <= Date.now()) {
            job.status = 'interrupted';
            await this.persistJobMessage(job);
            await this.backgroundExecutionLimiter?.releaseUnowned({
              ownerId: job.ownerId,
              kind: 'research',
              operationId: job.limitOperationId || job.id,
            }).catch(() => {});
            await lease.release();
            continue;
          }
          await this.assertJobAuthorized(job);
          if (this.backgroundExecutionLimiter && !job.backgroundReservation) {
            job.backgroundReservation = await this.backgroundExecutionLimiter.reserve({
              ownerId: job.ownerId,
              kind: 'research',
              operationId: job.limitOperationId || job.id,
              allowReclaim: true,
            });
          }
          this.activeJobs.set(job.id, job);
          const context = { ownerId: job.ownerId, privacySnapshot: job.privacySnapshot, signal: job.abortController.signal, controller: job.abortController, guest: false, isBackgroundJob: true, assertAuthorized: () => this.assertJobAuthorized(job) };
          context.onProviderUsage = usage => this.recordProviderUsage(job, usage);
          const promise = executionContext.run(context, () => this.executeJob(job.id));
          job.executionPromise = promise;
          this.runningJobPromises.add(promise);
          promise.finally(() => this.runningJobPromises.delete(promise));
        } catch (error) {
          if (lease && !saved.completionPending && error.code !== 'EXECUTION_BUSY') {
            job.status = 'interrupted';
            if (error?.code === 'EXECUTION_REVOKED') {
              job.prompt = null;
              job.strategyContext = null;
              job.taskContext = null;
              job.checkpoint = null;
              job.content = '';
              job.groundingMetadata = null;
            }
            if (job.executionFence !== undefined) await this.persistJobMessage(job).catch(() => {});
            if (error?.code === 'EXECUTION_REVOKED') await this.jobStore.removeActive?.(job).catch(() => {});
            await this.backgroundExecutionLimiter?.releaseUnowned({
              ownerId: job.ownerId,
              kind: 'research',
              operationId: job.limitOperationId || job.id,
            }).catch(() => {});
          }
          await lease?.release();
        } finally { this.pendingOwners.delete(saved.ownerId); }
      }
        },
      });
    } finally { this.recovering = false; }
  }

  async shutdown({ drainMs = 4500 } = {}) {
    this.stopping = true;
    clearInterval(this.recoveryTimer);
    await super.shutdown({ drainMs });
    if (this.pendingSignalPromises.size > 0) {
      let sigTimer;
      await Promise.race([
        Promise.allSettled([...this.pendingSignalPromises]),
        new Promise((resolve) => {
          sigTimer = setTimeout(resolve, 1000);
          sigTimer.unref?.();
        }),
      ]).finally(() => clearTimeout(sigTimer));
    }
    try { this.cancelUnsubscribe?.(); } catch {}
    this.cancelUnsubscribe = null;
    try { this.promoteUnsubscribe?.(); } catch {}
    this.promoteUnsubscribe = null;
    try { this.fgStreamUnsubscribe?.(); } catch {}
    this.fgStreamUnsubscribe = null;
    for (const unsub of [...this.hubUnsubscribes]) {
      try { unsub(); } catch {}
    }
    this.hubUnsubscribes.clear();
    await Promise.allSettled([...this.subClients].map(sub => sub.quit()));
    this.subClients.clear();
  }
}
