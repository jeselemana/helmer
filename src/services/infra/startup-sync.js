/**
 * Initializes core persistent stores during server startup without performing
 * full-bucket R2 collection scans or re-running completed legacy migrations.
 *
 * Under Cloud Run `min-instances=0` + `--cpu-throttling`, this avoids ~30s of
 * blocking R2 I/O before `app.listen()` while preserving fail-closed startup
 * guarantees and single-fetch `users.json` reuse for admin resolution.
 *
 * @param {object} params
 * @param {boolean} params.r2Configured
 * @param {boolean} params.isProduction
 * @param {any} params.userRepository
 * @param {any} params.authStore
 * @param {any} params.strategyRepository
 * @param {any} params.chatRepository
 * @param {any} params.plannerRepository
 * @param {any} [params.aiLearningRepository]
 * @param {any} [params.telemetryRepository]
 * @param {(preloadedUserStore?: any) => Promise<any>} params.refreshAdminIdentities
 * @param {Console} [params.logger]
 */
export async function syncCoreStores({
  r2Configured,
  isProduction,
  userRepository,
  authStore,
  strategyRepository,
  chatRepository,
  plannerRepository,
  aiLearningRepository = null,
  telemetryRepository = null,
  refreshAdminIdentities,
  logger = console,
}) {
  if (r2Configured) {
    logger.log("☁️ Cloudflare R2 storage active. Initializing core stores (on-demand shard mode)...");
  }

  const tasks = [
    r2Configured && typeof userRepository?.syncFromR2 === "function"
      ? userRepository.syncFromR2()
      : userRepository.readStore(),
    r2Configured && typeof authStore?.syncFromR2 === "function"
      ? authStore.syncFromR2()
      : (typeof authStore?.read === "function" ? authStore.read() : Promise.resolve()),
    typeof strategyRepository?.ensure === "function"
      ? strategyRepository.ensure()
      : strategyRepository.readAll(),
    typeof chatRepository?.ensure === "function"
      ? chatRepository.ensure()
      : chatRepository.readAll(),
    typeof plannerRepository?.ensure === "function"
      ? plannerRepository.ensure()
      : plannerRepository.readAll(),
  ];

  // In R2 mode, AI learning and telemetry read on-demand from R2 with no startup cache.
  if (!r2Configured) {
    if (typeof aiLearningRepository?.ensure === "function") {
      tasks.push(aiLearningRepository.ensure());
    }
    if (typeof telemetryRepository?.ensure === "function") {
      tasks.push(telemetryRepository.ensure());
    }
  }

  const syncResults = await Promise.allSettled(tasks);
  const failed = syncResults.filter((r) => r.status === "rejected");
  if (failed.length > 0) {
    if (isProduction) throw new Error("Required storage initialization failed");
    logger.warn("Storage initialization failed", { count: failed.length });
  } else {
    logger.log("✅ Core persistent stores initialized.");
  }

  const preloadedUserStore = syncResults[0]?.status === "fulfilled" ? syncResults[0].value : null;
  if (typeof refreshAdminIdentities === "function") {
    await refreshAdminIdentities(preloadedUserStore);
  }

  return { failedCount: failed.length, preloadedUserStore };
}
