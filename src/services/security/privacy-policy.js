import { AsyncLocalStorage } from 'node:async_hooks';

export const executionContext = new AsyncLocalStorage();
export function privacySnapshot(user) {
  return { enabled: user?.settings?.modelImprovement === true && user?.settings?.personalIntelligence !== false, epoch: user?.privacyEpoch || 0, ownerId: user?.id, authVersion: user?.authVersion || 1 };
}
export class PrivacyPolicy {
  constructor(users, authStore = null) {
    this.users = users;
    this.authStore = authStore;
  }
  async allows(ownerId, snapshot) {
    if (!ownerId || typeof ownerId !== 'string' || ownerId.startsWith('guest_')) return false;
    const store = executionContext.getStore();
    const effectiveSnapshot = snapshot !== undefined
      ? snapshot
      : (store?.ownerId === ownerId ? store?.privacySnapshot : null);

    if (effectiveSnapshot && !effectiveSnapshot.enabled) return false;
    try {
      const user = await this.users.findById(ownerId, { force: true });
      if (!user || user.status !== 'active' || user.scheduledDeletionAt || user.settings?.modelImprovement !== true || user.settings?.personalIntelligence === false) {
        return false;
      }
      if (effectiveSnapshot && (user.privacyEpoch || 0) !== effectiveSnapshot.epoch) {
        return false;
      }
      return true;
    } catch { return false; }
  }
  async assertExecution(context = executionContext.getStore(), options = {}) {
    if (!context) return;
    context.signal?.throwIfAborted();
    const maxStaleMs = Number(options?.maxStaleMs) || 0;
    const hasRemoteAuth = Boolean(
      this.users?.cloud ||
      this.authStore?.cloud ||
      this.authStore?.client?.isReady ||
      context.useRemoteAuthCache
    );
    const runFreshCheck = async () => {
      try {
        // Every streaming boundary revalidates authoritative state cleanly in parallel.
        await Promise.all([
          (async () => {
            if (!context.guest) {
              const [user, session] = await Promise.all([
                this.users.findById(context.ownerId, { force: maxStaleMs === 0 }),
                context.sessionId && this.authStore?.getSession(context.sessionId),
              ]);
              const snapshot = context.privacySnapshot;
              // Single-device logout revokes the session cookie and closes frontend streams,
              // but already-authorized detached Build execution continues until completion
              // unless revoked by account status, deletion, privacyEpoch, or authVersion
              // (password change, email change, or logout-all).
              const sessionRequired = !context.detachedBackground;
              const invalidSession = this.authStore && (
                (sessionRequired && !session) ||
                (session && (
                  session.userId !== context.ownerId ||
                  session.protocolVersion !== 2 ||
                  session.authVersion !== snapshot?.authVersion ||
                  (session.expiresAt !== undefined && session.expiresAt <= Date.now())
                ))
              );
              if (!user || user.status !== 'active' || user.scheduledDeletionAt ||
                  !snapshot || (user.privacyEpoch || 0) !== snapshot.epoch ||
                  (snapshot.authVersion !== undefined && (user.authVersion || 1) !== snapshot.authVersion) ||
                  invalidSession) {
                throw Object.assign(new Error('Execution authorization revoked'), { code: 'EXECUTION_REVOKED', status: 403 });
              }
            }
          })(),
          context.assertResources?.(),
          ...(context.resourceChecks || []).map(async check => {
            if (!await check()) throw Object.assign(new Error('Execution context removed'), { code: 'EXECUTION_REVOKED', status: 403 });
          }),
        ]);
        context._lastExecutionAuthOkAt = Date.now();
      } catch (error) {
        context._lastExecutionAuthOkAt = 0;
        throw error;
      }
    };
    if (maxStaleMs > 0 && hasRemoteAuth) {
      const now = Date.now();
      if (context._lastExecutionAuthOkAt && (now - context._lastExecutionAuthOkAt < maxStaleMs)) {
        if (now - context._lastExecutionAuthOkAt >= 2000 && !context._inFlightExecutionAuth) {
          context._inFlightExecutionAuth = runFreshCheck()
            .catch(error => { context.controller?.abort(error); })
            .finally(() => { context._inFlightExecutionAuth = null; });
        }
        return;
      }
      if (!context._inFlightExecutionAuth) {
        context._inFlightExecutionAuth = runFreshCheck()
          .finally(() => { context._inFlightExecutionAuth = null; });
      }
      await context._inFlightExecutionAuth;
      context.signal?.throwIfAborted();
      return;
    }
    await runFreshCheck();
    context.signal?.throwIfAborted();
  }
  middleware() {
    return (req, res, next) => {
      const context = { ownerId: req.ownerId, sessionId: req.auth?.sessionId, privacySnapshot: privacySnapshot(req.user), providerStarted: false, guest: !req.user, signal: null, timings: req.askTimings };
      context.assertAuthorized = (options) => this.assertExecution(context, options);
      req.securityContext = context;
      executionContext.run(context, next);
    };
  }
}
