// Bootstrap replaces the prototype's constructor with the guest's async-context proxy.
// Give each VM its own prototype and the own getter that stream_inspect reads.
export function realmReadableStream() {
  return class ReadableStream<R> extends globalThis.ReadableStream<R> {
    override get locked() { return super.locked; }
  };
}
