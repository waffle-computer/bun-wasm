(function (internal: BunWasm.Internal) {
  "use strict";
  const native = internal.native;
  const encoder = new TextEncoder();
  const AGAIN = -6;
  /** `procWriteResult` for an attempt that never ran. */
  const UNWRITTEN = -(2 ** 63);
  /** A token crosses to `procWriteResult` as two 32-bit words. */
  const WORD = 2 ** 32;
  /**
   * This guest's write attempts, counted across every channel it opens. The core keeps the last
   * attempt that ran, whichever channel made it, so a token must name one attempt of the whole
   * guest: it is never reused, and 2 ** 53 of them outlast any guest.
   */
  let attempts = 0;
  /**
   * A write whose result has not been counted yet. It is named before the call is made and
   * stays here until its result is applied, across flushes and across channels: the core keeps
   * the result of this guest's last attempt only, so no channel writes again until this one is
   * settled. `apply` counts a result against the frame the attempt wrote, and running it twice
   * changes nothing.
   */
  type Attempt = { output: number; token: number; apply(written: number): void };
  let unsettled: Attempt | null = null;
  /** A write copies all that is left of its text, however little the pipe takes, so a long line is cut into texts of this length. */
  const PIECE = 256 * 2 ** 10;
  /** Where the piece that begins here ends. The two halves of a character stay together. */
  function pieceEnd(line: string, begin: number) {
    const end = begin + PIECE, isHalf = (line.charCodeAt(end - 1) & 0xfc00) === 0xd800;
    return isHalf ? end - 1 : end;
  }
  /** Bytes any channel of this guest has had counted, for a flush to tell whether it moved some. */
  let moved = 0;
  function finish(attempt: Attempt, written: number) {
    attempt.apply(written);
    unsettled = null;
  }
  /**
   * Counts the unsettled write, if there is one, by asking the core what it came to. When the
   * core cannot be asked, this throws and the attempt stays unsettled, to be asked about again.
   */
  function settle() {
    const attempt = unsettled;
    if (attempt) finish(attempt, native.procWriteResult(attempt.output, Math.floor(attempt.token / WORD), attempt.token % WORD));
  }
  const poll = internal.require("poll");
  const lines = internal.require("message_lines");

  /**
   * Shared memory and compiled modules aren't text. They go over `link`, and the line says how many belong to it.
   * The order there is the order of the lines, so whoever reads such a line takes the next ones. When the other end
   * has all of them already, the line says their numbers and nothing goes over `link`.
   */
  function open(input: number, output: number, link?: BunWasm.ObjectLink): BunWasm.WorkerChannel {
    /** The pieces of frames not yet written: text until its first write is tried, then bytes. */
    const outgoing: (Uint8Array | string)[] = [];
    let offset = 0;
    const incoming = lines.open();
    /** A frame whose objects are still on their way. Those behind it wait too, and stay in the pipe. */
    let held: BunWasm.WorkerFrame | null = null;
    let ended = false;
    let writeClosed = false;
    function fail(message: string): never {
      incoming.clear();
      ended = true;
      throw new Error(message);
    }
    /** The head piece as bytes, or null when it could not be encoded this time. */
    function head() {
      const first = outgoing[0];
      if (typeof first !== "string") return first;
      try { return outgoing[0] = encoder.encode(first); }
      catch { return null; }
    }
    /** The result of this channel's last counted write. */
    let last = 0;
    /**
     * Counts what a write of `frame` from `base` came to. The offset is set, not added to, and a
     * frame that has left the queue is not counted again, so counting the same result twice
     * (after an interruption between two of these steps) changes nothing. `UNWRITTEN` means the
     * attempt never ran: the frame is still queued where it was.
     */
    function count(frame: Uint8Array, base: number, written: number) {
      last = written;
      if (written === AGAIN || written === UNWRITTEN) return;
      if (written < 0) { writeClosed = true; offset = 0; outgoing.length = 0; return; }
      if (outgoing[0] !== frame) return;
      if (base + written > offset) { moved += base + written - offset; offset = base + written; }
      if (offset < frame.length) return;
      offset = 0; outgoing.shift();
    }
    /**
     * Writes the head frame once, from where the last write left it. The attempt is named
     * before the call. A call that fails on its way to the core or back has its result asked
     * for, under this descriptor and this token, and if even that fails the attempt stays
     * unsettled and this throws. False when the pipe took nothing more.
     */
    function write() {
      // Not while an earlier write is uncounted, whichever channel made it.
      settle();
      const frame = outgoing.length ? head() : null;
      if (!frame) return false;
      const base = offset;
      const attempt: Attempt = { output, token: ++attempts, apply: written => count(frame, base, written) };
      unsettled = attempt;
      try { finish(attempt, native.procWriteOnce(output, frame.subarray(base), attempt.token)); }
      catch { settle(); }
      return last >= 0;
    }
    /**
     * Writes what the pipe takes. It never throws: whatever interrupts it, the frame stays
     * queued, whole and in order, an attempt whose result is not known stays unsettled, and the
     * next flush takes both up. A sender may therefore queue a frame at a point where it can no
     * longer report a failure.
     */
    function flush() {
      const start = moved;
      try { for (let i = 0; i < 32 && outgoing.length && write(); i++); }
      catch { /* taken up by the next flush */ }
      return moved !== start;
    }
    function push(line: string) {
      for (let begin = 0, end = 0; begin < line.length; begin = end) {
        end = pieceEnd(line, begin);
        outgoing.push(line.slice(begin, end));
      }
    }
    function enqueue(frame: BunWasm.WorkerFrame) {
      const graph = frame.body?.graph as BunWasm.WorkerGraph | undefined;
      if (!graph) { push(JSON.stringify(frame) + "\n"); return; }
      const { objects, text = JSON.stringify({ root: graph.root, nodes: graph.nodes }) } = graph;
      if (objects && !link) throw new DOMException("The object cannot be cloned", "DataCloneError");
      const numbers = objects && link!.numbersOf(objects);
      const { body, ...rest } = frame;
      // The body is the last member, and the graph is the last one of the body.
      const head = JSON.stringify({ ...rest, objects: numbers ? undefined : objects?.length, numbers, body: { ...body, graph: undefined } });
      if (objects && !numbers) link!.send(objects);
      push(`${head.slice(0, -2)},"graph":${text}}}\n`);
    }
    /** Undefined while they are on their way, and null when they were lost. */
    function objectsOf({ numbers, objects }: BunWasm.WorkerFrame) {
      if (!link) return null;
      if (numbers) return link.take(numbers);
      const arrived = link.next();
      if (arrived && arrived.length !== objects) fail("A worker message has other objects than it says");
      return arrived;
    }
    /** The next frame with everything that belongs to it, or null when there is none yet. */
    function next(): BunWasm.WorkerFrame | null {
      if (!held) {
        const line = incoming.next();
        if (line === null) return null;
        held = JSON.parse(line) as BunWasm.WorkerFrame;
      }
      const frame = held;
      if (frame.objects || frame.numbers) {
        const objects = objectsOf(frame);
        if (objects === undefined) return null;
        // Without them, as when the sender was killed, the message can't be decoded, and its port says so.
        Object.assign(frame.body?.graph as BunWasm.WorkerGraph, { objects: objects ?? [] });
      }
      held = null;
      return frame;
    }
    function receiveAll(receive: (frame: BunWasm.WorkerFrame) => void) {
      let received = false;
      for (let frame = next(); frame; frame = next()) { received = true; receive(frame); }
      return received;
    }
    return {
      send(frame) { if (!writeClosed) enqueue(frame); flush(); },
      drain(patience = poll.FOREVER) {
        while (outgoing.length) {
          if (flush()) continue;
          native.procPoll(poll.writable(output), patience);
          if (patience !== poll.FOREVER && !flush()) return;
        }
      },
      subscriptions() {
        const reading = ended || held ? poll.nothing : poll.readable(input);
        return outgoing.length && !writeClosed ? internal.concatBytes([reading, poll.writable(output)]) : reading;
      },
      pump(receive) {
        const wrote = flush();
        let progress = receiveAll(receive) || wrote;
        for (let i = 0; i < 32 && !ended && !held; i++) {
          const bytes = native.procRead(input);
          if (bytes === AGAIN) break;
          if (typeof bytes === "number") { ended = true; break; }
          progress = true;
          incoming.add(bytes);
          receiveAll(receive);
        }
        if (ended && !held && incoming.waiting) fail("Incomplete worker message");
        return flush() || progress;
      },
      close() {
        native.procClose(input); native.procClose(output); ended = true; held = null; incoming.clear(); outgoing.length = 0;
        link?.close();
        // A write to a pipe that is now closed has nothing left to count.
        if (unsettled?.output === output) unsettled = null;
      },
      get pending() { return outgoing.length > 0; },
      get partial() { return !ended && !held && incoming.waiting > 0; },
      holds: port => held?.body?.id === port,
      get ended() { return ended; },
    };
  }
  return { open };
})
