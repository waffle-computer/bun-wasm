// node:cluster of a primary, after Bun's src/js/internal/cluster/primary.ts (docs/bun-patches/node-cluster.md).
// A worker shares its primary's listening sockets, and a process here cannot pass a socket to another.
(function (internal: BunWasm.Internal) {
  "use strict";
  const Policy = { None: 1, RoundRobin: 2 } as const;
  const EventEmitter = internal.require("events");
  const { process } = globalThis as unknown as { process: { argv: string[]; execArgv: string[]; env: Record<string, string | undefined>; nextTick(callback: () => void): void } };
  const cluster = new EventEmitter() as BunWasm.NodeEmitter & Record<string, unknown> & { settings: object; schedulingPolicy: number };
  let initialized = false;

  function setupPrimary(options?: object) {
    const settings = { args: process.argv.slice(2), exec: process.argv[1], execArgv: process.execArgv, silent: false, ...cluster.settings, ...options };
    cluster.settings = settings;
    const known = cluster.schedulingPolicy === Policy.None || cluster.schedulingPolicy === Policy.RoundRobin;
    if (!initialized && !known) throw new Error(`Bad cluster.schedulingPolicy: ${cluster.schedulingPolicy}`);
    initialized = true;
    process.nextTick(() => { cluster.emit("setup", settings); });
  }

  Object.assign(cluster, {
    isWorker: false,
    isMaster: true,
    isPrimary: true,
    Worker: internal.require("bun_builtins").require("internal:cluster/Worker"),
    workers: {},
    settings: {},
    SCHED_NONE: Policy.None,
    SCHED_RR: Policy.RoundRobin,
    schedulingPolicy: process.env.NODE_CLUSTER_SCHED_POLICY === "none" ? Policy.None : Policy.RoundRobin,
    setupPrimary,
    setupMaster: setupPrimary,
    fork: internal.require("unsupported").thrower("cluster.fork", "a process cannot pass a listening socket to another"),
    // Without a fork there is never a worker to wait for.
    disconnect(callback?: () => void) { if (callback) process.nextTick(callback); },
  });
  return cluster;
})
