import net from "node:net";

const connect = net.Socket.prototype.connect;
// Preserve the local HTTP, mock Redis and R2 fixtures. Block all external TCP,
// including SDK transports, custom fetch implementations and provider proxies.
net.Socket.prototype.connect = function (...args) {
  const normalized = Array.isArray(args[0]) ? args[0] : /** @type {typeof net & {_normalizeArgs(args: unknown[]): [import("node:net").SocketConnectOpts, Function?]}} */ (net)._normalizeArgs(args);
  const options = normalized[0];
  if (!options.path && !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(options.host)) {
    throw Object.assign(new Error("External networking is disabled during fixture tests"), { code: "TEST_NETWORK_BLOCKED" });
  }
  return Reflect.apply(connect, this, args);
};
