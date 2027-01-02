(function (internal: BunWasm.Internal) {
  "use strict";
  const { Boolean } = internal.primordials;
  // A program may replace the globals, as a DOM for tests does. The runtime's events stay its own.
  const { DOMException, Event, EventTarget, MessageEvent } = internal.web;
  type Route = BunWasm.WorkerRoute;
  type Graph = BunWasm.WorkerGraph;
  type Snapshot = BunWasm.PortSnapshot;
  const native = internal.native;
  const process = internal.require("process");
  const EventEmitter = internal.require("events");
  const clone = internal.require("structured_clone").structuredClone;
  const token = {};
  const untransferable = new WeakSet<object>();
  const uncloneable = new WeakSet<object>();
  const environmentData = new Map<unknown, unknown>();
  const messagePayloads = new WeakMap<Event, unknown>();
  const channels = new Map<string, Set<BroadcastChannel>>();
  const localPorts = new Map<string, MessagePort>();
  const deleteLocalPort = localPorts.delete.bind(localPorts);
  const children = new Map<number, { ref: boolean; readonly channel: BunWasm.WorkerChannel; send(frame: BunWasm.WorkerFrame): void; pump(): boolean; event(frame: Record<string, unknown>): void }>();
  const owners = new Map<string, { owner: Route | null; origin: Route; version: number; peer: string | null; sent: number; ready: boolean }>();
  const pending = new Map<string, Record<string, unknown>[]>();
  const members = new Map<string, { route: Route; group: string }>();
  let nextPort = 0;
  let nextWorker = 0;
  let applyingEnv = false;
  let initialized = false;
  /** Ports in the middle of a delivery batch. */
  const delivering = new Set<PortState>();
  const ThreadMessageKind = { Message: "thread-message", Result: "thread-result" } as const;
  /** The first frame carries workerData, the environment data, the port and any inline entry. */
  const START = "start";
  /** Messages one port delivers before other due work gets a turn: Bun's `drainBatchLimit`. */
  const DELIVERY_LIMIT = 1024;
  /** Set while the shared objects of `workerData` are on their way. */
  let startup: ReturnType<typeof deferredInitialization> | null = null;
  let parentPort: MessagePort | null = null;
  let parentChannel: BunWasm.WorkerChannel | null = null;
  const config = workerConfig(process.env.BUNWASM_WORKER_INIT);
  const controlFds = process.env.BUNWASM_WORKER_CONTROL;
  const route = config?.route || [];
  const threadIdOf = (path: Route) => path.reduce((parent, counter) => (parent + counter) * (parent + counter + 1) / 2 + counter + 1, 0);
  const threadId = threadIdOf(route);
  const envGroup = config?.envGroup || "root";
  const routeKey = (path: Route) => JSON.stringify(path);
  const sameRoute = (first: Route, second: Route) => routeKey(first) === routeKey(second);
  const hasPrefix = (path: Route, prefix: Route) => prefix.every((part, index) => path[index] === part);
  members.set(routeKey(route), { route, group: envGroup });

  function record(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("Invalid worker protocol object");
    return value as Record<string, unknown>;
  }
  function parseRoute(value: unknown): Route {
    if (!Array.isArray(value) || !value.every(part => typeof part === "number" && Number.isSafeInteger(part) && part >= 0)) throw new TypeError("Invalid worker route");
    return value;
  }
  function workerConfig(text: string | undefined) {
    if (!text) return null;
    const value = record(JSON.parse(text));
    const path = parseRoute(value.route);
    if (typeof value.envGroup !== "string" || !Array.isArray(value.argv) || !value.argv.every(arg => typeof arg === "string") || !Array.isArray(value.execArgv) || !value.execArgv.every(arg => typeof arg === "string")) throw new TypeError("Invalid worker initialization");
    return { route: path, envGroup: value.envGroup, argv: value.argv, execArgv: value.execArgv, hasOwnPreloads: value.hasOwnPreloads === true,
      name: typeof value.name === "string" ? value.name : "", resourceLimits: limits(value.resourceLimits), web: webOptions(value.web) };
  }
  function webOptions(value: unknown): BunWasm.WebWorkerOptions | null {
    if (value === undefined || value === null) return null;
    const input = record(value);
    if (typeof input.name !== "string" || !Array.isArray(input.preload) || !input.preload.every(path => typeof path === "string")) throw new TypeError("Invalid web worker initialization");
    return { name: input.name, preload: input.preload };
  }
  function invalidArgument(name: string) {
    return Object.assign(new TypeError(`The "${name}" argument has an invalid type`), { code: "ERR_INVALID_ARG_TYPE" });
  }
  function invalidPort() {
    return Object.assign(new TypeError('The "port" argument must be a MessagePort instance'), { code: "ERR_INVALID_ARG_TYPE" });
  }
  function cloneError(message: string) { return new DOMException(message, "DataCloneError"); }
  function markAsUntransferable(value: unknown) {
    if (value !== null && (typeof value === "object" || typeof value === "function")) untransferable.add(value);
  }
  function isMarkedAsUntransferable(value: unknown) {
    return value !== null && (typeof value === "object" || typeof value === "function") && untransferable.has(value);
  }
  internal.isMarkedAsUntransferable = isMarkedAsUntransferable;
  /** The mark means nothing for a buffer or a view of one, as in Bun (SerializedScriptValue.cpp) and Node. */
  function markAsUncloneable(value: unknown) {
    if (value === null || (typeof value !== "object" && typeof value !== "function")) return;
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer || typeof SharedArrayBuffer === "function" && value instanceof SharedArrayBuffer) return;
    uncloneable.add(value);
  }
  internal.isMarkedAsUncloneable = value => uncloneable.has(value);
  function messageEvent(data: unknown, ports: MessagePort[] = []) {
    const event = new MessageEvent("message", { data, ports });
    messagePayloads.set(event, data);
    return event;
  }
  function webMessageEvent(event: MessageEvent) {
    const data = messagePayloads.has(event) ? messagePayloads.get(event) : event.data;
    return Object.assign(new MessageEvent("message", { data }), { data, ports: event.ports });
  }
  function transfers(value: unknown) {
    if (value == null) return [];
    if (typeof value !== "object") throw invalidArgument("transferList");
    if (Symbol.iterator in value) return Array.from(value as Iterable<unknown>);
    if (!("transfer" in value)) return [];
    const list = value.transfer;
    if (!list || typeof list !== "object" || !(Symbol.iterator in list)) throw invalidArgument("options.transfer");
    return Array.from(list as Iterable<unknown>);
  }

  function down(path: Route, body: Record<string, unknown>) {
    if (sameRoute(path, route)) { direct(body); return; }
    if (!hasPrefix(path, route)) { parentChannel?.send({ kind: "down", path, body }); return; }
    const child = children.get(path[route.length]);
    child?.send({ kind: "down", path, body });
  }
  function root(body: Record<string, unknown>) {
    if (route.length) { parentChannel?.send({ kind: "up", body }); return; }
    rootCommand(body);
  }
  function incoming(frame: unknown) {
    const value = record(frame);
    if (value.kind === "up") { root(record(value.body)); return; }
    if (value.kind === "down") { down(parseRoute(value.path), record(value.body)); return; }
    throw new Error("Unknown worker control frame");
  }
  function own(snapshot: Omit<Snapshot, "queue">, owner: Route | null, origin: Route, ready = true) {
    const previous = owners.get(snapshot.id);
    if (previous && previous.version > snapshot.version) return;
    owners.set(snapshot.id, { owner, origin, version: snapshot.version, peer: snapshot.peer, sent: snapshot.sent, ready });
    if (owner && ready) for (const packet of takeWaiting(snapshot.id)) routePacket(packet);
  }
  function takeWaiting(id: string) {
    const waiting = pending.get(id) || [];
    pending.delete(id);
    return waiting;
  }
  function snapshotRecord(value: unknown): Omit<Snapshot, "queue"> {
    const item = record(value);
    if (typeof item.id !== "string" || item.peer !== null && typeof item.peer !== "string" || typeof item.version !== "number" || typeof item.sent !== "number" || typeof item.received !== "number" || !Array.isArray(item.pending) || item.closing !== null && typeof item.closing !== "number" || typeof item.closed !== "boolean") throw new Error("Invalid port ownership record");
    return { id: item.id, peer: item.peer, version: item.version, sent: item.sent, received: item.received, pending: [], closing: item.closing, closed: item.closed };
  }
  /** The ports that go along with a message, and with the messages that wait in one of those. */
  function carriedPorts(graph: unknown): Omit<Snapshot, "queue">[] {
    const { nodes } = record(graph);
    if (!Array.isArray(nodes)) throw new Error("Invalid worker graph");
    const ports = nodes.filter(node => Array.isArray(node) && node[0] === "port").map(node => node[1] as Snapshot);
    return ports.flatMap(port => [snapshotRecord(port)].concat(port.pending.flatMap(([, waiting]) => carriedPorts(waiting))));
  }
  function claim(ports: readonly unknown[], owner: Route, ready: boolean) {
    for (const port of ports) own(snapshotRecord(port), owner, owner, ready);
  }
  /**
   * For a message that nobody gets. Its ports have left their old owner, and there is no new one. A version is one
   * transfer of a port, so one that has moved on since, or that never left, isn't meant.
   */
  function retire(graph: unknown) {
    const ports = carriedPorts(graph).map(({ id, version }) => ({ id, version }));
    if (ports.length) root({ kind: "retire", ports });
  }
  function forgetPort(id: string) {
    owners.delete(id);
    for (const packet of takeWaiting(id)) if (packet.kind === "port-data") retire(packet.graph);
  }
  function closePort(id: string, { peer, sent }: { peer: string | null; sent: number }) {
    if (peer) routePacket({ kind: "port-close", id: peer, sequence: sent });
    forgetPort(id);
  }
  function routePacket(body: Record<string, unknown>) {
    if (typeof body.id !== "string") return;
    const endpoint = owners.get(body.id);
    if (!endpoint) { if (body.kind === "port-data") retire(body.graph); return; }
    if (!endpoint.owner || !endpoint.ready) {
      const packets = pending.get(body.id) || [];
      packets.push(body); pending.set(body.id, packets); return;
    }
    if (body.kind === "port-data") claim(carriedPorts(body.graph), endpoint.owner, false);
    down(endpoint.owner, body);
  }
  const memberOf = (thread: unknown) => Array.from(members.values()).find(({ route: path }) => threadIdOf(path) === thread);
  /** A message for a thread, or the answer that there is no such thread. */
  function toThread(body: Record<string, unknown>) {
    const member = memberOf(body.target);
    if (!member) {
      retire(body.graph);
      rootCommand({ kind: ThreadMessageKind.Result, path: body.source, id: body.id });
      return;
    }
    claim(carriedPorts(body.graph), member.route, false);
    messaging().expectAnswer(body, member.route);
    down(member.route, body);
  }
  function rootCommand(body: Record<string, unknown>) {
    switch (body.kind) {
      case "claim": claim(body.ports as unknown[], parseRoute(body.owner), true); return;
      case "bind": own(snapshotRecord(body.snapshot), parseRoute(body.owner), parseRoute(body.owner)); return;
      case "moving": own(snapshotRecord(body.snapshot), null, parseRoute(body.origin), false); return;
      case "port-data": case "port-close": {
        if (typeof body.from === "string" && typeof body.sequence === "number") {
          const source = owners.get(body.from); if (source) source.sent = Math.max(source.sent, body.sequence + (body.kind === "port-data" ? 1 : 0));
        }
        routePacket(body); return;
      }
      case "closed": if (typeof body.id === "string") forgetPort(body.id); return;
      case "retire": {
        for (const { id, version } of body.ports as { id: string; version: number }[]) {
          const endpoint = owners.get(id);
          if (endpoint?.version === version) closePort(id, endpoint);
        }
        return;
      }
      case "member": {
        const path = parseRoute(body.path);
        if (typeof body.group !== "string") throw new Error("Invalid environment group");
        members.set(routeKey(path), { route: path, group: body.group }); return;
      }
      case "env": {
        const source = parseRoute(body.source);
        for (const member of members.values()) {
          if (member.group === body.group && !sameRoute(member.route, source)) down(member.route, body);
        }
        return;
      }
      case "broadcast": {
        const source = parseRoute(body.source);
        for (const member of members.values()) if (!sameRoute(member.route, source)) down(member.route, body);
        return;
      }
      case ThreadMessageKind.Message: toThread(body); return;
      case ThreadMessageKind.Result: messaging().answer(body); return;
      case "gone": {
        const path = parseRoute(body.path);
        for (const [key, member] of members) if (hasPrefix(member.route, path)) members.delete(key);
        for (const [id, endpoint] of owners) {
          if (hasPrefix(endpoint.owner || endpoint.origin, path)) closePort(id, endpoint);
        }
        threadMessaging?.gone(path);
        return;
      }
      default: throw new Error("Unknown worker broker command");
    }
  }
  /** Until the code of the worker has run up to its first wait: its listeners come with it, so a thread's message is held until then. */
  let held: BunWasm.ThreadMessage[] | undefined;
  function releaseHeld() {
    const messages = held;
    held = undefined;
    for (const body of messages ?? []) messaging().receive(body);
  }
  function trackLoading() {
    held = [];
    internal.entryStarted = () => { void Promise.resolve().then(releaseHeld); };
    // Code that throws in its first turn has read nothing yet of what was sent before.
    internal.entryFailed = () => { pump(); releaseHeld(); };
  }
  function threadMessage(body: BunWasm.ThreadMessage) {
    if (held) held.push(body);
    else messaging().receive(body);
  }
  function direct(body: Record<string, unknown>) {
    if (body.kind === "port-data" || body.kind === "port-close") {
      if (typeof body.id !== "string" || typeof body.sequence !== "number") throw new Error("Invalid port packet");
      const port = localPorts.get(body.id);
      if (!port) { root(body); return; }
      portOps.receivePacket(port, body.kind, body.sequence, body.graph); return;
    }
    if (body.kind === "env") {
      if (typeof body.key !== "string" || body.value !== undefined && typeof body.value !== "string") throw new Error("Invalid environment update");
      applyingEnv = true;
      try { if (body.value === undefined) delete process.env[body.key]; else process.env[body.key] = body.value; }
      finally { applyingEnv = false; }
      return;
    }
    if (body.kind === "broadcast" && typeof body.name === "string") {
      if (channels.has(body.name)) selectAccepted();
      for (const channel of channels.get(body.name) || []) BroadcastChannel.receive(channel, strictCodec.decode(body.graph));
      return;
    }
    if (body.kind === ThreadMessageKind.Message) { threadMessage(body); return; }
    if (body.kind === ThreadMessageKind.Result) { messaging().settle(body); return; }
    if (typeof body.child === "number") { children.get(body.child)?.event(body); return; }
    throw new Error("Unknown worker delivery");
  }
  /**
   * Messages and broadcasts come through the same pipes, so what is accepted by now was posted before the work that
   * is queued next. Every batch under way delivers all of it first.
   */
  function selectAccepted() {
    for (const { batch, queue } of delivering) {
      if (batch?.queue === queue) batch.remaining = queue.length;
    }
  }
  /** The pipes to the parent and to the workers. */
  function pipes() {
    const list = Array.from(children.values(), child => child.channel);
    return parentChannel ? list.concat(parentChannel) : list;
  }
  function pump() {
    startup?.resume();
    if (startup?.pending) return false;
    let progress = parentChannel?.pump(incoming) || false;
    for (const child of Array.from(children.values())) progress = child.pump() || progress;
    // After the reads, so that a message that is here by now still joins the batch of its port.
    for (const port of localPorts.values()) progress = portOps.retry(port) || progress;
    return progress;
  }

  function messagePacket(value: unknown) {
    const packet = record(value);
    if (!("data" in packet) || !Array.isArray(packet.ports) || !packet.ports.every(port => port instanceof MessagePort)) throw new Error("Invalid worker message packet");
    return { data: packet.data, ports: packet.ports };
  }
  /** `turns` counts the messages delivered since other due work last had a turn. */
  interface DeliveryBatch { queue: unknown[]; remaining: number; turns: number; }
  interface PortState {
    id: string; peer: string | null; version: number; sent: number; received: number;
    queue: unknown[]; pending: Map<number, Graph>; peerClosing: number | null;
    phase: "open" | "closing" | "closed";
    /** Owns selected messages across failed scheduling, including after local close replaces queue. */
    batch: DeliveryBatch | null;
    started: boolean;
    /**
     * `scheduled` is the turn of the delivery callback known to be queued, or 0. It is set only
     * after the call that queues the callback has returned, so a call that failed leaves no
     * claim that a callback exists. `turn` numbers every attempt: a callback runs only while its
     * turn is the latest, so one queued by a call that then failed is overtaken by the retry.
     */
    scheduled: number; turn: number;
  }
  class MessagePort extends EventTarget {
    #state: PortState | null;
    #refMode: "automatic" | "explicit-ref" | "explicit-unref" = "automatic";
    #refReconciling = false;
    #refDirty = false;
    #forwarder: EventListener | null = null;
    #messageBridge: EventListener = event => {
      if (event instanceof MessageEvent) this.emit("message", messagePayloads.has(event) ? messagePayloads.get(event) : event.data);
    };
    #onmessage: ((event: MessageEvent) => unknown) | null = null;
    onmessageerror: ((event: MessageEvent) => unknown) | null = null;
    constructor(key: object, snapshot?: Snapshot) {
      super();
      if (key !== token) throw Object.assign(new TypeError("Illegal constructor"), { code: "ERR_CONSTRUCT_CALL_INVALID" });
      const id = `${routeKey(route)}:${nextPort++}`;
      const value = snapshot || { id, peer: null, version: 0, sent: 0, received: 0, queue: [], pending: [], closing: null, closed: false };
      this.#state = { id: value.id, peer: value.peer, version: value.version, sent: value.sent, received: value.received, queue: value.queue,
        pending: new Map(value.pending), peerClosing: value.closing,
        phase: value.closed ? "closed" : "open", batch: null, started: false, scheduled: 0, turn: 0 };
      EventEmitter.call(this);
      internal.eventTargets.observe(this, type => { if (type === "message") this.#messageChanged(); });
      super.addEventListener("message", this.#messageBridge);
      super.addEventListener("messageerror", event => { if (event instanceof MessageEvent) this.emit("messageerror", event.data); });
      super.addEventListener("close", () => this.emit("close"));
    }
    static #pair(): [MessagePort, MessagePort] {
      const first = new MessagePort(token); const second = new MessagePort(token);
      first.#value().peer = second.#value().id; second.#value().peer = first.#value().id;
      try { first.#bind(); second.#bind(); }
      catch (error) { MessagePort.#discard(first); MessagePort.#discard(second); throw error; }
      return [first, second];
    }
    static #discard(port: MessagePort) {
      localPorts.delete(port.#value().id); port.#state = null;
    }
    #value() { if (!this.#state) throw cloneError("MessagePort is detached"); return this.#state; }
    #snapshot(version = this.#value().version): Snapshot {
      const state = this.#value();
      return { id: state.id, peer: state.peer, version, sent: state.sent, received: state.received,
        queue: state.queue.slice(), pending: Array.from(state.pending), closing: state.peerClosing, closed: state.phase === "closed" };
    }
    #bind() {
      const { queue: _queue, ...snapshot } = this.#snapshot();
      localPorts.set(snapshot.id, this);
      root({ kind: "bind", snapshot, owner: route });
    }
    static #restore(snapshot: Snapshot) {
      return new MessagePort(token, snapshot);
    }
    static #activate(value: unknown) { if (!(value instanceof MessagePort)) throw invalidPort(); value.#bind(); value.#accept(); }
    static #prepare(value: unknown): BunWasm.PortTransfer {
      if (!(value instanceof MessagePort)) throw invalidPort();
      const state = value.#value();
      if (state.phase !== "open") throw cloneError("Cannot transfer a closed MessagePort");
      const snapshot = value.#snapshot(state.version + 1);
      return {
        snapshot,
        validate() { if (value.#state !== state || state.phase !== "open") throw cloneError("MessagePort changed during transfer"); },
        commit() {
          internal.messagePortRefs.delete(state); delivering.delete(state);
          deleteLocalPort(state.id); value.#state = null;
          const { queue: _queue, ...metadata } = snapshot;
          root({ kind: "moving", snapshot: metadata, origin: route });
        },
      };
    }
    static #receive(port: MessagePort) {
      const state = port.#state;
      if (!state) return undefined;
      if (!state.queue.length) {
        if (!pipes().some(pipe => pipe.holds(state.id))) return undefined;
        // A browser hands a new shared object to a Worker in its event loop only.
        throw Object.assign(new Error("receiveMessageOnPort: the next message has shared memory or a module that this thread gets in its event loop only; it will be delivered then"), { code: "ERR_WORKER_MESSAGE_BACKING_NOT_ATTACHED" });
      }
      const queue = state.queue, batch = state.batch;
      const packet = queue.shift();
      if (batch && batch.queue === queue && batch.remaining > 0) batch.remaining--;
      const message = messagePacket(packet).data;
      port.#maybeClose();
      return { message };
    }
    static #receivePacket(port: MessagePort, kind: string, sequence: number, graph: unknown, defer = false) {
      const state = port.#state;
      if (!state || state.phase === "closed") { if (kind === "port-data") retire(graph); return; }
      if (kind === "port-close") {
        state.peerClosing = Math.max(state.peerClosing ?? 0, sequence); port.#accept(); return;
      }
      if (sequence < state.received) return;
      try {
        const value = record(graph);
        if (!Array.isArray(value.nodes) || typeof value.root !== "number") throw new Error("Invalid graph");
        state.pending.set(sequence, graph as Graph);
        if (!defer) port.#accept();
      } catch (error) { internal.realTimers.setImmediate(() => port.dispatchEvent(new MessageEvent("messageerror", { data: error }))); }
    }
    #accept() {
      const state = this.#value();
      while (this.#acceptNext(state)) { /* Keep contiguous messages in sequence order. */ }
      this.#schedule();
      this.#maybeClose();
    }
    #acceptNext(state: PortState): boolean {
      const graph = state.pending.get(state.received);
      if (!graph || state.phase === "closed") return false;
      try { state.queue.push(messagePacket(codec.decode(graph))); }
      catch (error) {
        retire(graph);
        internal.realTimers.setImmediate(() => this.dispatchEvent(new MessageEvent("messageerror", { data: error })));
      }
      state.pending.delete(state.received++);
      return true;
    }
    /**
     * The pump's pass over a port: delivery that could not be queued when it was due is queued. True while delivery is still
     * owed, so the loop steps again instead of sleeping on a queue nothing will deliver.
     */
    static #retry(port: MessagePort): boolean {
      const state = port.#state;
      if (!state || state.phase === "closed") return false;
      // Most open ports have nothing waiting, and every pump asks each of them.
      if (state.phase === "open" && !state.batch && !state.queue.length && !state.pending.size) return false;
      try { port.#retryDelivery(state); } catch { /* still owed */ }
      return !state.scheduled && Boolean(state.batch || state.phase === "closing" || state.started && state.queue.length);
    }
    #retryDelivery(state: PortState) {
      if (state.phase === "open" && state.pending.size) this.#accept();
      if (state.scheduled) return;
      if (state.batch) { this.#continueBatch(state, state.batch); return; }
      if (state.phase === "closing") { this.#scheduleLocalClose(state); return; }
      this.#schedule();
    }
    #maybeClose() {
      const state = this.#state;
      if (!state || state.phase !== "open" || state.peerClosing === null || state.received < state.peerClosing) return;
      if (state.queue.length || state.pending.size || state.scheduled || state.batch) return;
      this.#disconnect();
    }
    static #isEmpty(port: MessagePort) { return port.#state !== null && !port.#state.queue.length; }
    static #sent(port: MessagePort) { return port.#state?.sent || 0; }
    static #received(port: MessagePort) { return port.#state?.received || 0; }
    static #drained(port: MessagePort) { return !port.#state || !port.#state.queue.length && !port.#state.pending.size && !port.#state.scheduled && !port.#state.batch; }
    static #isClosed(port: MessagePort) { return !port.#state || port.#state.phase !== "open"; }
    get onmessage() { return this.#onmessage; }
    set onmessage(listener: ((event: MessageEvent) => unknown) | null) {
      this.#onmessage = typeof listener === "function" ? listener : null;
      if (this.#onmessage) this.start();
      this.#refMode = this.#onmessage ? "explicit-ref" : "explicit-unref";
      this.#reconcileRef();
    }
    addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: AddEventListenerOptions | boolean) {
      super.addEventListener(type, listener, options);
    }
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: EventListenerOptions | boolean) {
      super.removeEventListener(type, listener, options);
    }
    #hasMessageListeners() {
      if (this.#onmessage !== null || EventEmitter.prototype.listenerCount.call(this, "message") > 0) return true;
      return internal.eventTargets.listeners(this, "message").some(listener => listener !== this.#messageBridge && listener !== this.#forwarder);
    }
    #messageChanged() {
      const state = this.#state;
      if (!state || state.phase !== "open") return;
      if (this.#hasMessageListeners()) { state.started = true; this.#schedule(); }
      this.#reconcileRef();
    }
    #wantsRef(state: PortState) {
      if (this.#state !== state || state.phase !== "open") return false;
      return this.#refMode === "explicit-ref" || this.#refMode === "automatic" && this.#hasMessageListeners();
    }
    #reconcileRef() {
      if (this.#refReconciling) { this.#refDirty = true; return; }
      this.#refReconciling = true;
      try { this.#writeRef(); }
      finally { this.#refReconciling = false; }
    }
    #writeRef() {
      do {
        this.#refDirty = false;
        const state = this.#state;
        if (!state) return;
        const wanted = this.#wantsRef(state);
        if (wanted) internal.messagePortRefs.add(state);
        else internal.messagePortRefs.delete(state);
        if (this.#state !== state) internal.messagePortRefs.delete(state);
        this.#refDirty = this.#state !== state || wanted !== this.#wantsRef(state);
      } while (this.#refDirty);
    }
    #registerForwarder(type: "message" | "messageerror", listener: EventListener) {
      if (type === "messageerror") { super.addEventListener(type, listener); return; }
      const list = internal.eventTargets.listeners(this, "message");
      if (this.#forwarder && list.includes(this.#forwarder)) throw new TypeError("MessagePort already has a worker forwarder");
      this.#forwarder = listener;
      try { super.addEventListener(type, listener); }
      catch (error) {
        if (!internal.eventTargets.listeners(this, type).includes(listener)) this.#forwarder = null;
        throw error;
      }
    }
    #mutateListeners(event: string | symbol | undefined, mutate: () => unknown) {
      try { mutate(); }
      catch (error) {
        try { if (event === undefined || event === "message") this.#messageChanged(); }
        catch { /* Preserve the emitter's original failure after a committed mutation. */ }
        throw error;
      }
      if (event === undefined || event === "message") this.#messageChanged();
    }
    postMessage(value: unknown, transfer?: unknown) {
      if (!arguments.length) throw Object.assign(new TypeError("Not enough arguments to MessagePort.postMessage"), { code: "ERR_MISSING_ARGS" });
      const state = this.#state;
      const peer = state?.phase === "open" ? state.peer : null;
      const other = peer ? localPorts.get(peer) : undefined;
      const list = transfers(transfer);
      const packet = { data: value, ports: list.filter(item => item instanceof MessagePort) };
      const { graph, commit } = codec.prepare(packet, list, { source: state?.id, asText: Boolean(peer && !other) });
      commit();
      // A closed port sends nothing, but what goes along is given away all the same.
      if (!state || !peer) { retire(graph); return; }
      if (other && list.includes(other)) internal.require("process_warning").emitWarning(process, "The target port was posted to itself, and the communication channel was lost");
      const sequence = state.sent++;
      if (other) portOps.receivePacket(other, "port-data", sequence, graph);
      else root({ kind: "port-data", id: peer, from: state.id, sequence, graph });
    }

    #schedule() {
      const state = this.#state;
      if (!state || state.phase !== "open" || !state.started || state.scheduled || state.batch || !state.queue.length) return;
      this.#scheduleStep(state, () => this.#deliver(state));
    }
    #deliver(state: PortState) {
      state.scheduled = 0;
      if (this.#state !== state || state.phase !== "open" || !state.started || !state.queue.length) return;
      const batch = { queue: state.queue, remaining: state.queue.length, turns: 0 };
      state.batch = batch; delivering.add(state);
      this.#deliverBatch(state, batch);
    }
    /** The port has moved since the last step, and has taken along what was still queued. */
    #stopBatch(state: PortState) { state.batch = null; delivering.delete(state); state.scheduled = 0; }
    #deliverBatch(state: PortState, batch: DeliveryBatch) {
      if (this.#state !== state) { this.#stopBatch(state); return; }
      state.scheduled = 0;
      if (!batch.remaining || !batch.queue.length) { this.#continueBatch(state, batch); return; }
      batch.remaining--; batch.turns++;
      const packet = messagePacket(batch.queue.shift());
      try { this.dispatchEvent(messageEvent(packet.data, packet.ports)); }
      finally { this.#continueBatch(state, batch); }
    }
    #continueBatch(state: PortState, batch: DeliveryBatch) {
      if (this.#state !== state) { this.#stopBatch(state); return; }
      if (!batch.remaining || !batch.queue.length) {
        state.batch = null; delivering.delete(state);
        if (state.phase === "closing") { this.#scheduleLocalClose(state); return; }
        this.#schedule(); this.#maybeClose(); return;
      }
      if (batch.turns < DELIVERY_LIMIT) { this.#scheduleStep(state, () => this.#deliverBatch(state, batch), internal.realTimers.queueSelectedTask); return; }
      this.#scheduleStep(state, () => { batch.turns = 0; this.#deliverBatch(state, batch); });
    }
    #scheduleStep(state: PortState, callback: () => void, enqueue: (callback: () => void) => unknown = internal.realTimers.setImmediate) {
      const turn = ++state.turn;
      const deliver = () => {
        if (this.#state !== state || state.turn !== turn) return;
        state.scheduled = 0;
        callback();
      };
      try { enqueue(deliver); }
      catch (error) {
        // Keep the selected batch or local close owed. A failed call may have queued its
        // callback: invalidate that turn so only the pump's next attempt can advance it.
        state.turn++; state.scheduled = 0;
        throw error;
      }
      state.scheduled = turn;
    }
    #scheduleLocalClose(state: PortState) {
      this.#scheduleStep(state, () => this.#finishLocalClose(state));
    }
    start() { if (this.#state) { this.#state.started = true; this.#schedule(); } }
    // A port's state is in the keepalive set exactly while the port is referenced.
    ref() { this.#refMode = "explicit-ref"; this.#reconcileRef(); }
    unref() { this.#refMode = "explicit-unref"; this.#reconcileRef(); }
    hasRef() { return this.#state ? internal.messagePortRefs.has(this.#state) : false; }
    close(callback?: () => void) {
      if (typeof callback === "function") this.once("close", callback);
      this.#beginClose();
    }
    #beginClose() {
      const state = this.#state;
      if (!state || state.phase !== "open") return;
      state.phase = "closing";
      // Between two messages, those that are there already still come, and their ports have to work.
      const { batch } = state;
      if (batch) { batch.queue = state.queue; batch.remaining = state.queue.length; state.queue = []; }
      MessagePort.#dropMessages(state); this.unref();
      if (!state.batch) this.#scheduleLocalClose(state);
    }
    /** The messages that nobody has read, with the ports in them. */
    static #dropMessages(state: PortState) {
      for (const port of state.queue.flatMap(value => messagePacket(value).ports)) port.#beginClose();
      for (const graph of state.pending.values()) retire(graph);
      state.queue = []; state.pending.clear();
    }
    #finishLocalClose(state: PortState) {
      if (this.#state !== state || state.phase === "closed") return;
      if (state.peer) {
        const other = localPorts.get(state.peer);
        if (other) portOps.receivePacket(other, "port-close", state.sent, undefined);
        else root({ kind: "port-close", id: state.peer, from: state.id, sequence: state.sent });
      }
      this.#disconnect();
    }
    #disconnect() {
      const state = this.#value();
      if (state.phase === "closed") return;
      state.phase = "closed";
      MessagePort.#dropMessages(state); this.unref(); localPorts.delete(state.id);
      root({ kind: "closed", id: state.id });
      internal.realTimers.setImmediate(() => this.#finishClose(state));
    }
    #finishClose(state: PortState) {
      if (this.#state !== state) return;
      this.dispatchEvent(new Event("close"));
    }
    on(event: string | symbol, listener: BunWasm.EventListener) {
      this.#mutateListeners(event, () => EventEmitter.prototype.on.call(this, event, listener));
      return this;
    }
    addListener(event: string | symbol, listener: BunWasm.EventListener) { return this.on(event, listener); }
    once(event: string | symbol, listener: BunWasm.EventListener) {
      this.#mutateListeners(event, () => EventEmitter.prototype.once.call(this, event, listener));
      return this;
    }
    off(event: string | symbol, listener: BunWasm.EventListener) { return this.removeListener(event, listener); }
    removeListener(event: string | symbol, listener: BunWasm.EventListener) {
      this.#mutateListeners(event, () => EventEmitter.prototype.removeListener.call(this, event, listener));
      return this;
    }
    removeAllListeners(event?: string | symbol) {
      const supplied = arguments.length > 0;
      this.#mutateListeners(event, () => supplied ? EventEmitter.prototype.removeAllListeners.call(this, event) : EventEmitter.prototype.removeAllListeners.call(this));
      return this;
    }
    emit(event: string | symbol, ...args: unknown[]) { return EventEmitter.prototype.emit.call(this, event, ...args); }
    listenerCount(event: string | symbol) { return EventEmitter.prototype.listenerCount.call(this, event); }
    listeners(event: string | symbol) { return EventEmitter.prototype.listeners.call(this, event); }
    rawListeners(event: string | symbol) { return EventEmitter.prototype.rawListeners.call(this, event); }
    eventNames() { return EventEmitter.prototype.eventNames.call(this); }
    getMaxListeners() { return EventEmitter.prototype.getMaxListeners.call(this); }
    setMaxListeners(count: number) { EventEmitter.prototype.setMaxListeners.call(this, count); return this; }
    prependListener(event: string | symbol, listener: BunWasm.EventListener) {
      this.#mutateListeners(event, () => EventEmitter.prototype.prependListener.call(this, event, listener));
      return this;
    }
    prependOnceListener(event: string | symbol, listener: BunWasm.EventListener) {
      this.#mutateListeners(event, () => EventEmitter.prototype.prependOnceListener.call(this, event, listener));
      return this;
    }
    static get internals() {
      return { pair: MessagePort.#pair, restore: MessagePort.#restore, activate: MessagePort.#activate,
        prepare: MessagePort.#prepare, retry: MessagePort.#retry, discard: MessagePort.#discard, receive: MessagePort.#receive, isEmpty: MessagePort.#isEmpty, receivePacket: MessagePort.#receivePacket,
        isClosed: MessagePort.#isClosed, drained: MessagePort.#drained, sent: MessagePort.#sent, received: MessagePort.#received,
        forward: (port: MessagePort, type: "message" | "messageerror", listener: EventListener) => port.#registerForwarder(type, listener) };
    }
    get [Symbol.toStringTag]() { return "MessagePort"; }
  }
  const portOps = MessagePort.internals;
  Reflect.deleteProperty(MessagePort, "internals");
  class MessageChannel {
    readonly port1: MessagePort; readonly port2: MessagePort;
    constructor() { [this.port1, this.port2] = portOps.pair(); }
  }
  const PublicMessagePort = new Proxy(MessagePort, {
    apply() { throw Object.assign(new TypeError("Illegal constructor"), { code: "ERR_CONSTRUCT_CALL_INVALID" }); },
  });
  const PublicMessageChannel = new Proxy(MessageChannel, {
    apply() { throw Object.assign(new TypeError("Cannot call a class constructor without new"), { code: "ERR_CONSTRUCT_CALL_REQUIRED" }); },
  });
  Object.defineProperty(MessagePort.prototype, "constructor", { value: PublicMessagePort, writable: true, configurable: true });
  Object.defineProperty(MessageChannel.prototype, "constructor", { value: PublicMessageChannel, writable: true, configurable: true });
  const codecHooks: BunWasm.WorkerCodecHooks = {
    isPort: value => value instanceof MessagePort,
    prepare: portOps.prepare,
    restore: portOps.restore,
    activate: portOps.activate,
  };
  const strictCodec = internal.require("worker_codec").create(codecHooks);
  const codec = internal.require("worker_codec").create({ ...codecHooks, copyShared: internal.sharedObjects?.copy });
  let threadMessaging: BunWasm.ThreadMessaging | undefined;
  const messaging = () => threadMessaging ??= internal.require("worker_messaging")({
    Kind: ThreadMessageKind, threadId, threadIdOf, route, root, down, hasPrefix,
    // Only the main thread knows them all.
    isMissing: thread => route.length === 0 && !memberOf(thread),
    encode(value, transferList) {
      const plan = strictCodec.prepare(value, transfers(transferList), { asText: true });
      plan.commit();
      return plan.graph;
    },
    decode: graph => strictCodec.decode(graph),
  });
  internal.isMessagePort = value => value instanceof MessagePort;
  internal.clonePorts = (value, options) => strictCodec.decode(strictCodec.encode(value, transfers(options)));
  internal.workerErrorData = encodeWorkerError;

  class BroadcastChannel extends EventTarget {
    readonly name: string;
    #closed = false; #queue: unknown[] = [];
    onmessage: ((event: MessageEvent) => unknown) | null = null;
    onmessageerror: ((event: MessageEvent) => unknown) | null = null;
    constructor(name: string) {
      super();
      if (!arguments.length) throw new TypeError("BroadcastChannel requires a name");
      this.name = String(name);
      const peers = channels.get(this.name) || new Set<BroadcastChannel>();
      peers.add(this); channels.set(this.name, peers); internal.messagePortRefs.add(this);
    }
    static receive(channel: BroadcastChannel, value: unknown) {
      if (channel.#closed) return;
      channel.#queue.push(value); internal.realTimers.setImmediate(() => channel.#deliver());
    }
    postMessage(value: unknown) {
      if (this.#closed) throw new DOMException("BroadcastChannel is closed.", "InvalidStateError");
      if (!arguments.length) throw new TypeError("postMessage requires a message");
      // What a worker has posted to another one comes through here, and may still be in its pipe.
      for (const child of children.values()) child.pump();
      // The value is read once, so everybody gets the same.
      const message = clone(value);
      const graph = route.length || children.size ? strictCodec.encode(message, undefined, { asText: true }) : null;
      selectAccepted();
      for (const peer of channels.get(this.name) || []) if (peer !== this) BroadcastChannel.receive(peer, clone(message));
      if (graph) root({ kind: "broadcast", name: this.name, graph, source: route });
    }
    #deliver() { if (!this.#closed && this.#queue.length) this.dispatchEvent(messageEvent(this.#queue.shift())); }
    close() {
      if (this.#closed) return;
      this.#closed = true; this.unref(); this.#queue.length = 0;
      const peers = channels.get(this.name); peers?.delete(this);
      if (!peers?.size) channels.delete(this.name);
    }
    ref() { if (!this.#closed) internal.messagePortRefs.add(this); return this; }
    unref() { internal.messagePortRefs.delete(this); return this; }
    get [Symbol.toStringTag]() { return "BroadcastChannel"; }
  }

  function limits(value: unknown): BunWasm.WorkerLimits {
    if (value === undefined) return {};
    const input = record(value);
    const result: BunWasm.WorkerLimits = {};
    for (const key of ["maxOldGenerationSizeMb", "maxYoungGenerationSizeMb", "codeRangeSizeMb", "stackSizeMb"] as const) {
      const limit = input[key];
      if (limit === undefined) continue;
      if (typeof limit !== "number" || !Number.isFinite(limit) || limit < 0) throw invalidArgument(`resourceLimits.${key}`);
      result[key] = limit;
    }
    return result;
  }
  const DATA_ENTRY = "[worker data]";
  const EVAL_ENTRY = "[worker eval]";
  // Only the empty virtual module goes through exec. User arguments follow the delimiter.
  const evalArgs = ["-e", "", "--"];
  function entry(filename: unknown, options: Record<string, unknown>) {
    if (options.eval) {
      if (typeof filename !== "string") throw Object.assign(new TypeError("options.eval must be false when filename is not a string"), { code: "ERR_INVALID_ARG_VALUE" });
      const blob = options._blob ? record(options._blob) : undefined;
      const name = blob && typeof blob.url === "string" ? blob.url : EVAL_ENTRY;
      return { argv: evalArgs, name, source: { code: filename, file: blob?.file, mime: blob?.mime } };
    }
    if (filename instanceof URL) {
      if (filename.protocol === "data:") {
        // The URL is also argv[1]. Send it once and decode it in the child.
        return { argv: evalArgs, name: DATA_ENTRY, source: { code: filename.href } };
      }
      filename = internal.require("node_url").fileURLToPath(filename);
    }
    if (typeof filename !== "string") throw invalidArgument("filename");
    if (!/^(\/|\.\.?\/)/.test(filename)) {
      let hint = "";
      if (filename.startsWith("file:")) hint = " Wrap file:// URLs with `new URL`.";
      if (filename.startsWith("data:")) hint = " Wrap data: URLs with `new URL`.";
      throw Object.assign(new TypeError("Worker filename must be absolute or begin with './' or '../'." + hint), { code: "ERR_WORKER_PATH" });
    }
    const path = internal.require("path").resolve(process.cwd(), filename);
    if (!options._web && !/\.(?:[cm]?[jt]s|[jt]sx)$/.test(path)) throw Object.assign(new TypeError("Unsupported worker file extension"), { code: "ERR_WORKER_UNSUPPORTED_EXTENSION" });
    // `--` marks a file operand for both executables a process can be started as: `bun`, and
    // `node` (whose operands are always files, so `run` would be a module name there).
    return { argv: ["--", path], name: path };
  }
  function workerName(name: unknown) {
    if (!name) return "";
    internal.require("node_checks").validateString(name, "options.name");
    return (name as string).trim();
  }
  /** What the address holds. What is wrong with it reaches the program as an error of the worker. */
  function dataSource(href: string) {
    try { return native.dataUrlText(href); }
    catch (error) { return `throw ${(error as Error).name}(${JSON.stringify((error as Error).message)});`; }
  }
  function installEntry(argv: string[], entry: unknown, web: BunWasm.WebWorkerOptions | null) {
    const { code, file, mime } = record(entry);
    if (typeof code !== "string" || file !== undefined && typeof file !== "string" || mime !== undefined && typeof mime !== "string") throw new Error("Invalid inline worker source");
    let source = code;
    if (argv[1] === DATA_ENTRY) {
      argv[1] = source;
      source = dataSource(source);
    }
    internal.workerEntryUrl = argv[1] === EVAL_ENTRY ? "blob:" + internal.randomUUID() : argv[1];
    native.installWorkerSource(source, web ? "import.meta.__bunwasm_workerEntry?.(); " : "", file, mime);
  }
  type ExecOption = { kind: "require"; value: string } | { kind: "flag"; value: string };
  const workerFlags = ["--no-warnings", "--no-deprecation", "--throw-deprecation", "--trace-deprecation", "--trace-warnings", "--pending-deprecation", "--expose-gc", "--experimental-strip-types"];
  function execArguments(value: unknown) {
    const argv = value === undefined ? process.execArgv.slice() : value;
    if (!Array.isArray(argv) || !argv.every(arg => typeof arg === "string")) throw invalidArgument("execArgv");
    const conditions: string[] = [];
    const options: ExecOption[] = [];
    for (let index = 0; index < argv.length; index++) {
      const arg = argv[index];
      if (workerFlags.includes(arg) || arg.startsWith("--disable-warning=") || arg.startsWith("--redirect-warnings=")) { options.push({ kind: "flag", value: arg }); continue; }
      if (arg.startsWith("--require=")) { options.push({ kind: "require", value: arg.slice(10) }); continue; }
      if (arg.startsWith("--conditions=")) { conditions.push(arg); continue; }
      if (arg === "--conditions" && index + 1 < argv.length) { conditions.push(arg, argv[++index]); continue; }
      if ((arg === "--require" || arg === "-r") && index + 1 < argv.length) { options.push({ kind: "require", value: argv[++index] }); continue; }
      // Like Bun, flags the runtime does not interpret (--enable-source-maps, --inspect, ...)
      // still start the worker and stay in its process.execArgv.
    }
    return { argv, conditions, options };
  }
  class Worker extends EventEmitter {
    readonly stdout: BunWasm.WorkerReadable;
    readonly stderr: BunWasm.WorkerReadable;
    readonly stdin: BunWasm.WorkerWritable | null;
    readonly resourceLimits: BunWasm.WorkerLimits;
    #name: string; #id: number; #path: Route; #port: MessagePort; #channel: BunWasm.WorkerChannel;
    #child: BunWasm.WorkerChild; #code: number | null = null; #exited = false; #error = false; #graceful = false; #expectedMessages = 0;
    #finishing = false; #scheduled = false; #termination: Promise<number> | null = null; #drained: Promise<unknown>;
    constructor(filename: unknown, rawOptions?: unknown) {
      super();
      const options = rawOptions == null ? {} : record(rawOptions);
      const target = entry(filename, options);
      const web = webOptions(options._web);
      if (options.argv !== undefined && !Array.isArray(options.argv)) throw invalidArgument("argv");
      const argv = options.argv === undefined ? [] : Array.from(options.argv as unknown[], String);
      const exec = execArguments(options.execArgv);
      this.#name = workerName(options.name);
      this.resourceLimits = limits(options.resourceLimits);
      this.#id = nextWorker++;
      this.#path = route.concat([this.#id]);
      const id = threadIdOf(this.#path);
      if (!Number.isSafeInteger(id)) throw new RangeError("Worker thread identifier exhausted");
      const env: Record<string, string> = {};
      const sourceEnv = options.env === undefined || options.env === SHARE_ENV ? process.env : record(options.env);
      for (const [key, value] of Object.entries(sourceEnv)) if (value !== undefined) env[key] = String(value);
      const [publicPort, childPort] = portOps.pair();
      this.#port = publicPort;
      let transferPlan: ReturnType<BunWasm.WorkerCodec["prepare"]>;
      const initial = [options.workerData, Array.from(environmentData), childPort];
      if (target.source !== undefined) initial.push(target.source);
      try { transferPlan = codec.prepare(initial, transfers(options.transferList).concat([childPort]), { asText: true }); }
      catch (error) { publicPort.close(); childPort.close(); throw error; }
      const graph = transferPlan.graph;
      const group = options.env === SHARE_ENV ? envGroup : routeKey(this.#path);
      env.BUNWASM_WORKER_INIT = JSON.stringify({ route: this.#path, envGroup: group, argv: [process.execPath, target.name].concat(argv), execArgv: exec.argv,
        hasOwnPreloads: options.execArgv !== undefined, name: this.#name, resourceLimits: this.resourceLimits, web });
      let child: BunWasm.WorkerChild;
      try { child = internal.require("spawn").spawnWorker([process.execPath].concat(exec.conditions, target.argv, argv), {
        env, cwd: process.cwd(), stdin: options.stdin ? "pipe" : "ignore", stdout: "pipe", stderr: "pipe",
        maxBuffer: Infinity,
      }); } catch (error) { transferPlan.abort(); publicPort.close(); childPort.close(); throw error; }
      this.#child = child;
      let control: BunWasm.WorkerChannel | null = null;
      try {
        const link = internal.sharedObjects?.linkToWorker(child.pid);
        control = internal.require("worker_channel").open(child._workerChannel.input, child._workerChannel.output, link);
        this.#channel = control;
        transferPlan.commit();
        control.send({ kind: START, body: { graph } });
        children.set(this.#id, { ref: true, channel: control, send: frame => { if (!this.#exited) this.#channel.send(frame); }, pump: () => this.#pump(), event: frame => this.#event(frame) });
        root({ kind: "member", path: this.#path, group });
        // A worker makes the ports of its start before it reads anything, so they can have messages at once. Its
        // parent may wait for the answer without ever reading that they are there, in Wasm as well.
        root({ kind: "claim", ports: carriedPorts(graph), owner: this.#path });
        const io = internal.require("worker_stdio");
        const out = io.readable(child.stdout); const err = io.readable(child.stderr);
        this.stdout = out.stream; this.stderr = err.stream;
        this.stdin = child.stdin ? io.writable(child.stdin) : null;
        if (!options.stdout) this.stdout.pipe(process.stdout);
        if (!options.stderr) this.stderr.pipe(process.stderr);
        this.#drained = Promise.all([out.drained, err.drained]);
        publicPort.on("message", value => this.emit("message", value));
        if (web) EventTarget.prototype.addEventListener.call(publicPort, "message", event => {
          if (event instanceof MessageEvent) this.emit("_webmessage", webMessageEvent(event));
        });
        publicPort.on("messageerror", error => this.emit("messageerror", error)); publicPort.unref();
        child.exited.then(code => this.#settled(code), error => { this.#settled(1); this.#error = true; this.emit("error", error); });
      } catch (error) {
        transferPlan.abort();
        children.delete(this.#id);
        root({ kind: "gone", path: this.#path });
        publicPort.close(); childPort.close(); control?.close();
        child._abortWorker();
        throw error;
      }
    }
    #settled(code: number) { this.#code = code; this.#schedule(); }
    #schedule() {
      if (this.#scheduled || this.#exited) return;
      this.#scheduled = true;
      internal.realTimers.setImmediate(() => { this.#scheduled = false; this.#pump(); });
    }
    get threadId() { return this.#exited ? -1 : threadIdOf(this.#path); }
    /** Another thread's use of time and memory, which a browser shows no one. */
    #hidden(what: string): Promise<never> {
      return Promise.reject(internal.require("unsupported").error(`Worker#${what}`, "a browser does not show what another thread uses"));
    }
    cpuUsage() { return this.#hidden("cpuUsage"); }
    getHeapStatistics() { return this.#hidden("getHeapStatistics"); }
    getHeapSnapshot() { return this.#hidden("getHeapSnapshot"); }
    startCpuProfile() { return this.#hidden("startCpuProfile"); }
    startHeapProfile() { return this.#hidden("startHeapProfile"); }
    get performance() { return { eventLoopUtilization: () => ({ idle: 0, active: 0, utilization: 0 }) }; }
    get threadName() { return this.#exited ? null : this.#name; }
    postMessage(value: unknown, transfer?: unknown) { if (!this.#exited) this.#port.postMessage(value, transfer); }
    ref() { this.#child.ref(); const actor = children.get(this.#id); if (actor) actor.ref = true; return this; }
    unref() { this.#child.unref(); const actor = children.get(this.#id); if (actor) actor.ref = false; return this; }
    terminate() {
      if (this.#exited) return Promise.resolve(undefined);
      if (this.#termination) return this.#termination;
      this.ref();
      this.#termination = new Promise(resolve => this.once("exit", code => resolve(Number(code))));
      this.#child.kill(9); return this.#termination;
    }
    #event(frame: Record<string, unknown>) {
      if (frame.kind === "exiting") {
        if (typeof frame.messages !== "number" || !Number.isSafeInteger(frame.messages) || frame.messages < 0) throw new Error("Invalid worker exit sequence");
        this.#graceful = true; this.#expectedMessages = frame.messages; return;
      }
      if (frame.kind === "online") { internal.realTimers.setImmediate(() => this.emit("online")); return; }
      if (frame.kind === "error") {
        this.#error = true;
        const error = strictCodec.decode(frame.graph);
        if (error instanceof Error && typeof frame.code === "string") Object.assign(error, { code: frame.code });
        // What the worker posted before it failed comes first.
        selectAccepted();
        internal.realTimers.setImmediate(() => this.emit("error", error)); return;
      }
      throw new Error("Unknown worker lifecycle event");
    }
    #pump() {
      if (this.#exited) return false;
      let progress = false;
      try { progress = this.#channel.pump(incoming); }
      catch (error) { this.#channel.close(); this.#child.kill(9); internal.realTimers.setImmediate(() => this.emit("messageerror", error)); }
      if (this.#code !== null && !this.#channel.ended) this.#schedule();
      if (this.#code !== null && this.#channel.ended && !this.#finishing) {
        this.#finishing = true;
        // The drain chain ends in its own catch handler.
        void this.#drained.then(() => internal.realTimers.setImmediate(() => this.#finish()));
        progress = true;
      }
      return progress;
    }
    #finish() {
      if (!portOps.drained(this.#port) || portOps.received(this.#port) < this.#expectedMessages) { internal.realTimers.setImmediate(() => this.#finish()); return; }
      this.#exited = true;
      this.#port.close(); this.#channel.close(); this.#child._finishWorker(); children.delete(this.#id);
      root({ kind: "gone", path: this.#path });
      const code = this.#termination ? 1 : this.#code ?? 1;
      if (code !== 0 && this.#child.signalCode === null && !this.#termination && !this.#error && !this.#graceful) this.emit("error", new Error(`Worker exited with code ${code}`));
      this.emit("exit", code);
    }
  }
  const SHARE_ENV = Symbol.for("nodejs.worker_threads.SHARE_ENV");
  /**
   * A message that is longer than a pipe arrives in pieces, and its sender goes on writing. One that was posted
   * before an `Atomics.notify` has to be here after it, so what has begun is read to its end.
   */
  function readToEnd(port: MessagePort) {
    while (portOps.isEmpty(port) && pipes().some(pipe => pipe.partial)) {
      native.procPoll(waiter.subscriptions!(), poll.FOREVER);
      pump();
    }
  }
  function receiveMessageOnPort(port: unknown) {
    pump();
    if (port instanceof MessagePort) { readToEnd(port); return portOps.receive(port); }
    if (port instanceof BroadcastChannel) return undefined;
    throw invalidPort();
  }
  function moveMessagePortToContext(port: unknown, _context: unknown): never {
    if (!(port instanceof MessagePort)) throw invalidPort();
    if (portOps.isClosed(port)) throw Object.assign(new Error("Cannot send data on closed MessagePort"), { code: "ERR_CLOSED_MESSAGE_PORT" });
    throw Object.assign(new Error("VM contexts are not supported in bun-wasm"), { code: "ERR_NOT_SUPPORTED_IN_WASM" });
  }
  function isBuildError(error: unknown): error is Error {
    return error instanceof Error && error.name === "BuildError" && "__bunwasmFormatted" in error;
  }
  function encodeWorkerError(reported: unknown): BunWasm.WorkerErrorData {
    let error = isBuildError(reported) ? new SyntaxError(reported.message) : reported;
    let graph: Graph;
    try {
      if (error instanceof Error) internal.mapUncaughtStack?.(error);
      graph = strictCodec.encode(error, undefined, { asText: true });
    } catch {
      error = Object.assign(new Error("Cannot serialize worker error"), { code: "ERR_WORKER_UNSERIALIZABLE_ERROR" });
      graph = strictCodec.encode(error);
    }
    let code: string | undefined;
    if (error && typeof error === "object") {
      try {
        const value = Reflect.get(error, "code");
        if (typeof value === "string") code = value;
      } catch {}
    }
    return { graph, code };
  }

  function initialize() {
    if (!config || initialized) return;
    const exec = execArguments(config.execArgv);
    initialized = true;
    delete process.env.BUNWASM_WORKER_INIT;
    delete process.env.BUNWASM_WORKER_CONTROL;
    // The parent bound its two control pipe ends and published their numbers in the environment.
    const control = JSON.parse(controlFds || "{}");
    if (!Number.isInteger(control.input) || !Number.isInteger(control.output) || control.input < 3 || control.output < 3) throw new Error("Invalid worker control descriptors");
    for (const fd of [control.input, control.output]) if (internal.native.procAdopt(fd) < 0) throw new Error("Invalid worker control descriptors");
    const link = internal.sharedObjects?.linkToParent();
    const channel = internal.require("worker_channel").open(control.input, control.output, link);
    parentChannel = channel;
    try {
      const start = takeStart(channel);
      if (start) { initializeData(exec, start); return; }
      startup = deferredInitialization(channel, frame => initializeData(exec, frame));
      internal.workerStartup = startup;
    } catch (error) { channel.close(); throw error; }
  }
  /**
   * The parent can still be writing it, and the script needs it from its first line on. Null when its shared objects
   * aren't here, because they only come in the event loop.
   */
  function takeStart(channel: BunWasm.WorkerChannel) {
    for (;;) {
      const frame = channel.take();
      if (frame || channel.held) return frame;
      if (channel.ended) throw new Error("The worker's program ended before the worker had its data");
      native.procPoll(channel.subscriptions(), poll.FOREVER);
    }
  }
  function deferredInitialization(channel: BunWasm.WorkerChannel, hydrate: (start: BunWasm.WorkerFrame) => void) {
    let phase: "pending" | "settled" | "cancelled" = "pending";
    let resolve!: () => void, reject!: (error: unknown) => void;
    const ready = new Promise<void>((...settle) => { [resolve, reject] = settle; });
    return {
      ready,
      get pending() { return phase === "pending"; },
      resume() {
        if (phase !== "pending") return;
        try {
          const start = channel.take();
          if (!start) return;
          phase = "settled";
          hydrate(start); resolve();
        } catch (error) { phase = "settled"; reject(error); }
      },
      cancel() {
        if (phase === "cancelled") return;
        const isPending = phase === "pending";
        phase = "cancelled";
        channel.close();
        if (isPending) reject(new Error("Worker initialization was cancelled"));
      },
    };
  }
  function initializeData(exec: ReturnType<typeof execArguments>, start: BunWasm.WorkerFrame) {
    if (!config || !parentChannel) throw new Error("Missing worker initialization");
    if (start.kind !== START) throw new Error("The first frame of a worker has no data for its start");
    const initial = codec.decode(start.body?.graph);
    if (!Array.isArray(initial) || !(initial.length === 3 || initial.length === 4) || !(initial[2] instanceof MessagePort) || !Array.isArray(initial[1])) throw new Error("Invalid worker initial data");
    exports.workerData = initial[0]; parentPort = initial[2]; exports.parentPort = parentPort;
    for (const pair of initial[1]) if (Array.isArray(pair) && pair.length === 2) environmentData.set(pair[0], pair[1]);
    trackLoading();
    process.argv = config.argv; process.execArgv = config.execArgv;
    if (initial.length === 4) installEntry(config.argv, initial[3], config.web);
    // Node has these debugger and profiler stubs only on the main thread, and so does Bun.
    for (const name of ["_debugEnd", "_debugProcess", "_startProfilerIdleNotifier", "_stopProfilerIdleNotifier"]) delete (process as unknown as Record<string, unknown>)[name];
    if (config.web) internal.require("bun").isMainThread = false;
    // Only a Node worker polls for ready I/O after its last timer, even without a reference.
    else internal.canPoll = () => true;
    root({ kind: "member", path: route, group: envGroup });
    internal.workerExit = code => {
      parentChannel?.send({ kind: "down", path: route.slice(0, -1), body: { kind: "exiting", child: route[route.length - 1], code, messages: parentPort ? portOps.sent(parentPort) : 0 } });
      parentChannel?.drain();
    };
    internal.workerError = reported => {
      const { graph, code } = encodeWorkerError(reported);
      parentChannel?.send({ kind: "down", path: route.slice(0, -1), body: { kind: "error", child: route[route.length - 1], graph, code } });
    };
    if (config.web) {
      const port = parentPort;
      internal.require("web_worker").initialize(port, config.web, webMessageEvent, (type, listener) => portOps.forward(port, type, listener));
      parentChannel.send({ kind: "down", path: route.slice(0, -1), body: { kind: "online", child: route[route.length - 1] } });
    }
    // The worker's own warning flags (--no-warnings, --no-deprecation, --disable-warning=...),
    // applied before preloads run, as at process startup.
    internal.require("process_warning").configure(process, exec.options.flatMap(option => option.kind === "flag" ? [option.value] : []));
    const requirePreload = internal.builtin("node:module").createRequire(process.cwd() + "/__worker_preload__.cjs");
    for (const option of exec.options) {
      if (option.kind === "require") {
        // Those of the command line are for the program, as in Bun.
        if (config.hasOwnPreloads) requirePreload(option.value);
        continue;
      }
      const arg = option.value;
      if (arg === "--expose-gc") Object.defineProperty(globalThis, "gc", { configurable: true, writable: true, value: () => native.gc() });
    }
    if (!config.web) parentChannel.send({ kind: "down", path: route.slice(0, -1), body: { kind: "online", child: route[route.length - 1] } });
  }
  const initialState: { parentPort: MessagePort | null; workerData: unknown } = { parentPort, workerData: null };
  const exports = Object.assign(initialState, {
    isMainThread: !config, threadId, threadName: config?.name ?? "", isInternalThread: false,
    postMessageToThread: (...args: Parameters<BunWasm.ThreadMessaging["postMessageToThread"]>) => messaging().postMessageToThread(...args),
    resourceLimits: config?.resourceLimits || {}, SHARE_ENV, MessageChannel: PublicMessageChannel, MessagePort: PublicMessagePort, BroadcastChannel, Worker,
    markAsUntransferable, markAsUncloneable, isMarkedAsUntransferable, moveMessagePortToContext, receiveMessageOnPort, initialize,
    getEnvironmentData(key: unknown) { return environmentData.get(key); },
    setEnvironmentData(key: unknown, value: unknown) { if (value === undefined) environmentData.delete(key); else environmentData.set(key, value); },
  });
  const poll = internal.require("poll");
  const wait = Atomics.wait;
  /** How long one thing is waited for before the others are looked at again. */
  const SLICE_MS = 10;
  /**
   * Nobody can answer a message that hasn't left, and once this program waits nothing leaves it: neither the rest
   * of what a full pipe didn't take, nor what is for a port whose new owner hasn't said yet that it has it.
   * So all of that goes out first, for as long as the wait would last.
   */
  function sendAndWait(view: Int32Array, index: number, value: number, timeout?: number) {
    const end = native.now() + (timeout === undefined || Number.isNaN(timeout) ? Infinity : timeout);
    for (;;) {
      const left = Math.max(0, end - native.now());
      const full = pipes().find(pipe => pipe.pending);
      if (!full && !pending.size) return wait(view, index, value, left);
      const slice = Math.min(left, SLICE_MS);
      full?.drain(slice);
      const result = wait(view, index, value, full ? 0 : slice);
      if (result !== "timed-out" || left === 0) return result;
      pump();
    }
  }
  Atomics.wait = sendAndWait as typeof Atomics.wait;
  Object.defineProperties(Atomics.wait, { name: { value: "wait" }, length: { value: 4 } });
  internal.require("net");
  internal.workerPump = pump;
  internal.workerEnvChange = (key, value) => { if (!applyingEnv) root({ kind: "env", source: route, group: envGroup, key, value }); };
  const waiter: BunWasm.IoWaiter = {
    get ref() { return Boolean(parentChannel && (parentChannel.pending || parentPort?.hasRef()) || Array.from(children.values()).some(child => child.ref)); },
    step() { return pump() ? "progress" : false; },
    // Every open control channel: the idle loop wakes for a frame from any of them.
    subscriptions() {
      const list = parentChannel ? [parentChannel.subscriptions()] : [];
      for (const child of children.values()) list.push(child.channel.subscriptions());
      return internal.concatBytes(list);
    },
    permanent: true,
    fail(error) { throw error; },
  };
  internal.addIoWaiter(waiter);
  return exports;
})
