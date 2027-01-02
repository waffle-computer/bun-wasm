### Web stream inspection

`crates/bunwasm-runtime/src/js/stream_inspect.ts` installs `[Symbol.for("nodejs.util.inspect.custom")]` on the seventeen web stream classes, so `util.inspect`, `Bun.inspect` and `console.log` print Bun's summary, for example `ReadableStream { locked: false, state: 'readable', supportsBYOB: false }`. Before this, the browser printed the WHATWG ponyfill's internal fields (`<ref *1> A [ReadableStream] { _state: 'readable', ... }`), and the Browser engine under Node used Node's own methods, which return `undefined` for `depth < 0` and throw on another receiver.

It adapts Bun's `Bun::WebStreams::customInspect` (`src/jsc/bindings/webcore/streams/WebStreamsInspectCustom.cpp`) and the per-class `inspectCustom` functions in the same directory's `JS*.cpp` files, at Bun revision `9510e74152073d850a18758ca41114d8f214ffa6`, reimplemented in TypeScript. No code is copied. As in Bun:

- `depth < 0` returns the receiver, and the inner `util.inspect` gets a copy of the options with `depth - 1`, or `null` when no depth is given.
- Another receiver returns itself, so the formatter falls back to default output. `TextEncoderStream`, `TextDecoderStream`, `CompressionStream` and `DecompressionStream` throw `ERR_INVALID_THIS` instead.
- The printed name is the class name, not a subclass's.
- The method is writable, configurable and not enumerable, with length 2.

Each class shows the fields Bun shows: `locked`, `state` and `supportsBYOB` for ReadableStream; `stream`, the request count and `close` for the readers; nothing for the readable controllers; `view` and `controller` for a BYOB request; `locked` and `state` for WritableStream; `stream`, `close`, `ready` and `desiredSize` for the writer; `stream` for the writable and transform controllers; `readable`, `writable` and `backpressure` for TransformStream; `highWaterMark` for the strategies; and the public getters of the four transform wrappers.

The adapter reads public getters from the Worker's constructors. A stream with no observable state keeps the browser's default formatting.
