(function (internal: BunWasm.Internal) {
  "use strict";
  const native = internal.native;
  const AGAIN = -6;
  const encoder = new TextEncoder();
  const HIGH_WATER_MARK = 128 * 1024;
  const frames = internal.require("resource_frame");
  const poll = internal.require("poll");
  const lines = internal.require("message_lines");
  /** How messages are written, named as in the option of `fork` and `Bun.spawn`. */
  const Serialization = { JSON: "json", ADVANCED: "advanced" } as const;
  type Serialization = BunWasm.IpcSerialization;
  /** What a channel still does. */
  const State = {
    OPEN: "open",
    /** Nobody takes messages any more, but there can be some to read. */
    READING: "reading",
    /** The program has closed it, and messages of before are still on their way out. */
    DRAINING: "draining",
    CLOSED: "closed",
  } as const;
  type State = typeof State[keyof typeof State];
  type Callback = (error: Error | null) => void;
  /** A message, cut into what one write takes at most. The offset is one in the first of these. */
  interface Write { readonly pieces: Uint8Array[]; offset: number; callback?: Callback }

  function channelError(code: string, message: string) {
    return Object.assign(new Error(message), { code });
  }

  function callbackOf(handle: unknown, options: unknown, callback: unknown): Callback | undefined {
    const candidate = [handle, options].find(argument => typeof argument === "function") ?? callback;
    if (candidate !== undefined && typeof candidate !== "function") throw new TypeError("IPC callback must be a function");
    if (typeof candidate !== "function") return undefined;
    return error => candidate(error);
  }

  function tooLarge() {
    return channelError("ERR_IPC_MESSAGE_TOO_LARGE", lines.TOO_LARGE);
  }

  /** What V8, SpiderMonkey and JavaScriptCore say when a text is too long for a string of theirs. */
  const TOO_LONG_FOR_ENGINE = new Set(["Invalid string length", "allocation size overflow", "Out of memory"]);
  /** The message as JSON. An error of the message's own code stays as it is. */
  function jsonOf(message: unknown) {
    // Quoting it would only take time.
    if (typeof message === "string" && message.length > lines.LONGEST_TEXT) throw tooLarge();
    try { return JSON.stringify(message); }
    catch (error) {
      if (TOO_LONG_FOR_ENGINE.has((error as Error | null | undefined)?.message ?? "")) throw tooLarge();
      throw error;
    }
  }

  /** The message as the graph of its structured clone, which is JSON too. */
  function graphOf(message: unknown) {
    try { return internal.require("value_codec").encode(message, undefined, { asText: true }).text; }
    catch (error) {
      if ((error as Error | null | undefined)?.message === lines.TOO_LARGE) throw tooLarge();
      throw error;
    }
  }

  function invalidMessage(message: unknown) {
    const text = `The "message" argument must be one of type string, object, number, or boolean. Received ${internal.describeReceived(message, String)}`;
    return Object.assign(new TypeError(text), { code: "ERR_INVALID_ARG_TYPE" });
  }

  /** The two forms refuse the same primitives. A function is an object that can't be cloned, and nothing at all in JSON. */
  function checkMessage(message: unknown, serialization: Serialization) {
    if (message === undefined) throw Object.assign(new TypeError('The "message" argument must be specified'), { code: "ERR_MISSING_ARGS" });
    const isUnknownFunction = typeof message === "function" && serialization === Serialization.JSON;
    if (typeof message === "bigint" || typeof message === "symbol" || isUnknownFunction) throw invalidMessage(message);
  }

  function serialize(message: unknown, serialization: Serialization) {
    checkMessage(message, serialization);
    const text = serialization === Serialization.ADVANCED ? graphOf(message) : jsonOf(message);
    if (text === undefined) throw Object.assign(new TypeError("IPC message is not JSON serializable"), { code: "ERR_INVALID_ARG_TYPE" });
    if (text.length > lines.LONGEST_TEXT) throw tooLarge();
    return lines.pieces(text + "\n").map(piece => encoder.encode(piece));
  }

  function deserialize(line: string, serialization: Serialization): unknown {
    const value: unknown = JSON.parse(line);
    return serialization === Serialization.ADVANCED ? internal.require("value_codec").decode(value) : value;
  }

  const isSerialization = (value: unknown): value is Serialization => value === Serialization.JSON || value === Serialization.ADVANCED;

  /** The option of `Bun.spawn`, whose messages are advanced unless it says otherwise. */
  function bunSerialization(value: unknown): Serialization {
    if (value === undefined || value === null || value === "") return Serialization.ADVANCED;
    if (isSerialization(value)) return value;
    const text = typeof value === "string" ? 'serialization must be "json" or "advanced"' : "Expected serialization to be a string for 'spawn'.";
    throw Object.assign(new TypeError(text), { code: "ERR_INVALID_ARG_TYPE" });
  }

  /** The option of `node:child_process`, whose messages are JSON unless it says otherwise. */
  function nodeSerialization(value: unknown): Serialization {
    if (value === undefined) return Serialization.JSON;
    if (isSerialization(value)) return value;
    const text = `The property 'options.serialization' must be one of: undefined, 'json', 'advanced'. Received ${internal.require("inspect").nodeInspect(value)}`;
    throw Object.assign(new TypeError(text), { code: "ERR_INVALID_ARG_VALUE" });
  }

  function open(target: BunWasm.NodeEmitter, ends: BunWasm.IpcEnds, childSide = false): BunWasm.ChildIpc {
    const { serialization, ...descriptors } = ends;
    internal.require("net");
    const queue: Write[] = [];
    let state: State = State.OPEN;
    const incoming = lines.open();
    let queuedBytes = 0;
    let explicitRef: boolean | undefined;
    // The parent's end follows the `ref()` and `unref()` of the child, unless the channel has been told itself.
    let isChildReferenced = true;
    // Bun opens the channel of a child with the first of these listeners. Until then messages wait
    // in the pipe, because a module that is still loading would miss them.
    let isHeard = !childSide;
    const hasListener = () => target.listenerCount("message") > 0 || target.listenerCount("disconnect") > 0;
    function isReferenced() {
      if (queue.length) return true;
      if (state === State.CLOSED) return false;
      return explicitRef ?? (childSide ? hasListener() : isChildReferenced);
    }
    // Incoming messages and the channel's own disconnect (end of input, a read failure, the
    // child's exit) are queued in the frame current at open(), as the channel's events. Send
    // completions and a disconnect the caller asked for keep the frame they are queued in.
    const frame = frames.capture();
    function complete(callback: Callback, error: Error | null) {
      internal.nextTick(() => callback(error));
    }
    const canWrite = () => state === State.OPEN;
    const isConnected = () => state === State.OPEN || state === State.READING;
    /** Without a callback only a message for a channel that is closed already is an error of the target. */
    function refuse(callback: Callback | undefined) {
      const error = channelError("ERR_IPC_CHANNEL_CLOSED", "Channel closed");
      if (callback) complete(callback, error);
      else if (!isConnected()) internal.nextTick(() => target.emit("error", error));
      return false;
    }
    function queueMessage(message: unknown) {
      internal.nextTick(() => target.emit("message", message, undefined));
    }
    function queueDisconnect() {
      internal.nextTick(() => target.emit("disconnect"));
    }
    function queueOwnDisconnect() {
      frame.run(queueDisconnect, undefined, []);
    }
    function closeOutput(error: Error) {
      native.procClose(descriptors.output);
      for (const { callback } of queue.splice(0)) if (callback) complete(callback, error);
      queuedBytes = 0;
    }
    function shutdown(error: Error, disconnect: () => void) {
      if (state === State.CLOSED) return;
      const wasReading = state === State.READING;
      state = State.CLOSED;
      try {
        native.procClose(descriptors.input);
        if (!wasReading) closeOutput(error);
        incoming.clear();
        disconnect();
      } finally {
        frame.release();
      }
    }
    function close(error: Error = channelError("ERR_IPC_CHANNEL_CLOSED", "Channel closed")) {
      shutdown(error, queueDisconnect);
    }
    function end(error: Error = channelError("ERR_IPC_CHANNEL_CLOSED", "Channel closed")) {
      shutdown(error, queueOwnDisconnect);
    }
    /** What the other side has written before it left is still to be read. Then the channel ends. */
    function failWrites(error: Error) {
      if (state === State.DRAINING) { close(error); return; }
      state = State.READING;
      // Without a listener too, because a child whose parent has left learns of it here.
      isHeard = true;
      closeOutput(error);
    }
    function flush() {
      let progressed = false;
      for (let turn = 0; turn < 32 && queue.length; turn++) {
        const write = queue[0], [bytes] = write.pieces;
        const count = native.procWrite(descriptors.output, bytes.subarray(write.offset));
        if (count === AGAIN || count === 0) break;
        if (count < 0) { failWrites(channelError(count === -64 ? "EPIPE" : "ERR_IPC_CHANNEL_CLOSED", "IPC write failed")); return true; }
        progressed = true;
        queuedBytes -= count;
        write.offset += count;
        if (write.offset !== bytes.length) continue;
        write.offset = 0;
        write.pieces.shift();
        if (write.pieces.length) continue;
        queue.shift();
        if (write.callback) complete(write.callback, null);
      }
      if (state === State.DRAINING && !queue.length) close();
      return progressed;
    }
    function deliverLines() {
      for (let line = incoming.next(); line !== null; line = incoming.next()) {
        const message = deserialize(line, serialization);
        frame.run(queueMessage, undefined, [message]);
      }
    }
    function read(limit = 32) {
      let progressed = false;
      for (let turn = 0; turn < limit && state !== State.CLOSED; turn++) {
        const bytes = native.procRead(descriptors.input, 65536);
        if (bytes === AGAIN) break;
        if (typeof bytes !== "number") {
          progressed = true;
          incoming.add(bytes);
          deliverLines();
          continue;
        }
        if (bytes < 0 || incoming.waiting) throw channelError("ERR_IPC_CHANNEL_CLOSED", "Invalid or incomplete IPC message");
        end(); return true;
      }
      return progressed;
    }
    const channel: BunWasm.ChildIpc = {
      get connected() { return isConnected(); },
      send(message, handle, options, callback) {
        const done = callbackOf(handle, options, callback);
        if (handle !== undefined && handle !== null && typeof handle !== "function") throw channelError("ERR_NOT_SUPPORTED_IN_WASM", "IPC handle passing is not supported in bun-wasm");
        if (!canWrite()) return refuse(done);
        const pieces = serialize(message, serialization);
        // A getter of the message can have closed it.
        if (!canWrite()) return refuse(done);
        queue.push({ pieces, offset: 0, callback: done });
        for (const { length } of pieces) queuedBytes += length;
        const accepted = queuedBytes < HIGH_WATER_MARK;
        internal.markIoDirty?.();
        flush();
        return canWrite() && accepted;
      },
      disconnect() {
        if (!isConnected()) { target.emit("error", channelError("ERR_IPC_DISCONNECTED", "IPC channel is already disconnected")); return; }
        // As in Bun, what hasn't been read by now is not read any more.
        if (state === State.READING) { close(); return; }
        state = State.DRAINING;
        flush();
      },
      finish() { read(Infinity); end(); },
      close,
      get isWhole() { return canWrite(); },
      end,
      ref() { explicitRef = true; return channel; },
      unref() { explicitRef = false; return channel; },
      followChild(referenced) { isChildReferenced = referenced; },
    };
    Object.defineProperty(target, "connected", { configurable: true, get: () => channel.connected });
    Object.defineProperty(target, "channel", { configurable: true, value: channel });
    internal.addIoWaiter({
      get ref() { return isReferenced(); },
      step() {
        if (state === State.CLOSED) return true;
        isHeard ||= hasListener();
        const progress = isHeard && read();
        return flush() || progress ? "progress" : false;
      },
      fail(error) { end(error instanceof Error ? error : new Error(String(error))); },
      subscriptions() {
        if (state === State.CLOSED) return poll.nothing;
        const reading = isHeard ? poll.readable(descriptors.input) : poll.nothing;
        return queue.length ? internal.concatBytes([reading, poll.writable(descriptors.output)]) : reading;
      },
    });
    return channel;
  }

  function initialize() {
    const process = internal.require("process");
    const encoded = process.env.BUNWASM_IPC_CHANNEL;
    if (encoded === undefined) return;
    delete process.env.BUNWASM_IPC_CHANNEL;
    const value: unknown = JSON.parse(encoded);
    if (!value || typeof value !== "object" || !("input" in value) || !("output" in value) || !("serialization" in value)) throw new TypeError("Invalid IPC descriptors");
    const { input, output, serialization } = value;
    if (!isSerialization(serialization)) throw new TypeError("Invalid IPC serialization");
    if (typeof input !== "number" || typeof output !== "number" || !Number.isSafeInteger(input) || !Number.isSafeInteger(output) || input < 3 || output < 3 || input === output) throw new TypeError("Invalid IPC descriptors");
    for (const fd of [input, output]) if (native.procAdopt(fd) < 0) throw new TypeError("Invalid IPC descriptors");
    const channel = open(process, { input, output, serialization }, true);
    Object.assign(process, { send: channel.send, disconnect: channel.disconnect });
    internal.parentChannel = channel;
    // The program that follows this one in the same process goes on with it (watch_run.ts).
    process.once("exit", () => { if (!internal.replaceProgram) channel.close(); });
  }

  return { open, initialize, bunSerialization, nodeSerialization };
})
