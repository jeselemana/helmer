import { runWithLeaderLock } from "../security/leader-lock.js";

export const MAINTENANCE_OWNER = "system-maintenance";
const WINDOW_SECONDS = 60 * 60;
const LOCAL_CHECK_MS = 5 * 60 * 1000;
const REQUEST_KEY = "helmer:maintenance:requested";

/**
 * With request-based billing an idle instance has no CPU, so an hourly timer may never fire.
 * User activity requests at most one maintenance task per hour, and Cloud Tasks gives it its own request.
 */
export function createMaintenance({ redis = null, cloudTasks = null, steps = [], now = Date.now } = {}) {
  let nextCheckAt = 0;

  const run = async ({ signal = null } = {}) => {
    await runWithLeaderLock({
      redis,
      key: "helmer:leader:hourly-maintenance",
      ttlMs: 10 * 60 * 1000,
      fn: async () => {
        for (const step of steps) {
          if (signal?.aborted) return;
          try { await step(); }
          catch (error) { console.warn("Maintenance step failed", { code: error?.code || error?.name || null }); }
        }
      },
    });
  };

  const request = async () => {
    const current = now();
    if (current < nextCheckAt || !redis?.isReady || !cloudTasks?.isEnabled?.()) return false;
    nextCheckAt = current + LOCAL_CHECK_MS;
    if (!await redis.set(REQUEST_KEY, "1", { NX: true, EX: WINDOW_SECONDS })) return false;
    try {
      await cloudTasks.enqueueMaintenanceTask({ windowId: String(current) });
      return true;
    } catch (error) {
      await redis.del(REQUEST_KEY).catch(() => {});
      throw error;
    }
  };

  // Crawlers and static assets do not count as activity.
  const middleware = async (req, _res, next) => {
    const isActivity = req.path?.startsWith("/api/") && (req.user || req.method === "POST");
    if (isActivity) {
      await request().catch((error) => console.warn("Maintenance request deferred", { code: error?.code || null }));
    }
    next();
  };

  return { run, request, middleware };
}
