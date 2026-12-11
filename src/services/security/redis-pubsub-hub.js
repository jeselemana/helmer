/**
 * Shared resilient Redis Pub/Sub subscriber hub for a replica.
 *
 * Prevents per-SSE TCP connection amplification against Redis and guarantees
 * error listeners are attached before connect() so transient TLS ECONNRESET
 * events never throw uncaught errors that terminate the Node process.
 */
export function createRedisPubSubHub(redis, { logger = console } = {}) {
  const channelListeners = new Map(); // channel -> Set<Function>
  const redisCallbacks = new Map(); // channel -> Function
  let sub = null;
  let connectPromise = null;
  let closed = false;

  const isSupported = () => Boolean(!closed && redis && typeof redis.duplicate === "function");

  const dispatchMessage = (channel, rawMessage) => {
    const listeners = channelListeners.get(channel);
    if (!listeners || listeners.size === 0) return;
    for (const listener of [...listeners]) {
      try {
        const result = listener(rawMessage, channel);
        if (result && typeof result.catch === "function") {
          result.catch(() => {});
        }
      } catch {
        // Isolate subscriber callback errors from the shared hub
      }
    }
  };

  const resetSub = () => {
    const current = sub;
    sub = null;
    connectPromise = null;
    redisCallbacks.clear();
    if (current) {
      try {
        if (typeof current.destroy === "function") current.destroy();
        else if (typeof current.quit === "function") void current.quit().catch(() => {});
      } catch {}
    }
  };

  const subscribeChannelOnClient = async (client, channel) => {
    if (!client || typeof client.subscribe !== "function" || redisCallbacks.has(channel)) return;
    const handler = (rawMessage) => dispatchMessage(channel, rawMessage);
    redisCallbacks.set(channel, handler);
    try {
      await client.subscribe(channel, handler);
    } catch (err) {
      redisCallbacks.delete(channel);
      throw err;
    }
  };

  const unsubscribeChannelOnClient = async (client, channel) => {
    const handler = redisCallbacks.get(channel);
    redisCallbacks.delete(channel);
    if (!client || !client.isOpen || typeof client.unsubscribe !== "function") return;
    try {
      await client.unsubscribe(channel, handler);
    } catch {
      // Best-effort unsubscribe
    }
  };

  const ensureConnected = async () => {
    if (closed) return null;
    if (!isSupported()) return null;
    if (sub?.isReady || sub?.isOpen) return sub;
    if (connectPromise) return connectPromise;

    connectPromise = (async () => {
      let candidate = null;
      try {
        candidate = redis.duplicate({
          socket: {
            keepAlive: true,
            keepAliveInitialDelay: 15000,
            connectTimeout: 10000,
            reconnectStrategy: (retries) => (closed ? false : Math.min(250 * 2 ** Math.min(retries, 6), 10000)),
          },
        });
        // Attach error listener BEFORE connect() so idle TLS resets never crash PID 1.
        candidate.on?.("error", (err) => {
          if (process.env.NODE_ENV !== "test") {
            logger?.warn?.("[RedisPubSubHub] Subscriber error:", { name: err?.name, code: err?.code });
          }
        });
        candidate.on?.("end", () => {
          redisCallbacks.clear();
          if (sub === candidate && closed) {
            sub = null;
          }
        });
        candidate.on?.("ready", () => {
          if (closed || sub !== candidate) return;
          for (const channel of channelListeners.keys()) {
            void subscribeChannelOnClient(candidate, channel).catch(() => {});
          }
        });
        sub = candidate;
        await candidate.connect();
        if (closed) {
          resetSub();
          return null;
        }
        for (const channel of [...channelListeners.keys()]) {
          await subscribeChannelOnClient(candidate, channel).catch(() => {});
        }
        return candidate;
      } catch (err) {
        if (sub === candidate) resetSub();
        else {
          try {
            if (typeof candidate?.destroy === "function") candidate.destroy();
            else await candidate?.quit?.().catch(() => {});
          } catch {}
        }
        throw err;
      } finally {
        connectPromise = null;
      }
    })();

    return connectPromise;
  };

  return {
    isSupported,
    activeChannelCount() {
      return channelListeners.size;
    },
    hasActiveClient() {
      return Boolean(sub);
    },
    async subscribe(channels, listener) {
      const list = Array.isArray(channels) ? channels : [channels];
      const validChannels = [...new Set(list.filter((c) => typeof c === "string" && c.length > 0))];
      if (!validChannels.length || typeof listener !== "function") return () => {};
      if (!isSupported()) return () => {};

      for (const ch of validChannels) {
        let set = channelListeners.get(ch);
        if (!set) {
          set = new Set();
          channelListeners.set(ch, set);
        }
        set.add(listener);
      }

      try {
        const client = await ensureConnected();
        if (!client || closed) {
          for (const ch of validChannels) {
            const set = channelListeners.get(ch);
            set?.delete(listener);
            if (set && set.size === 0) channelListeners.delete(ch);
          }
          return () => {};
        }
        for (const ch of validChannels) {
          await subscribeChannelOnClient(client, ch);
        }
      } catch (err) {
        for (const ch of validChannels) {
          const set = channelListeners.get(ch);
          set?.delete(listener);
          if (set && set.size === 0) channelListeners.delete(ch);
        }
        throw err;
      }

      let unsubscribed = false;
      return () => {
        if (unsubscribed) return;
        unsubscribed = true;
        for (const ch of validChannels) {
          const set = channelListeners.get(ch);
          if (!set) continue;
          set.delete(listener);
          if (set.size === 0) {
            channelListeners.delete(ch);
            void unsubscribeChannelOnClient(sub, ch);
          }
        }
      };
    },
    async publish(channel, payload) {
      if (closed || !redis?.isReady || typeof redis.publish !== "function") return false;
      const serialized = typeof payload === "string" ? payload : JSON.stringify(payload);
      await redis.publish(channel, serialized);
      return true;
    },
    async shutdown() {
      closed = true;
      channelListeners.clear();
      redisCallbacks.clear();
      const pendingConnect = connectPromise;
      connectPromise = null;
      if (pendingConnect) {
        await pendingConnect.catch(() => {});
      }
      const current = sub;
      sub = null;
      if (!current) return;
      try {
        if (current.isOpen && typeof current.quit === "function") {
          await Promise.race([
            current.quit().catch(() => {}),
            new Promise((resolve) => setTimeout(resolve, 1000).unref?.()),
          ]);
        }
      } catch {}
      try {
        current.destroy?.();
      } catch {}
    },
  };
}
