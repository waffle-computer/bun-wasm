## Child process IPC

Class **Host feature**, original adapter. No upstream source is copied or adapted.
`crates/bunwasm-runtime/src/js/child_ipc.ts`, `spawn.ts` and `bootstrap.js`
implement the documented Node child-process messaging contract over the
existing Waffle descriptor ABI, as pinned at `f6017d12f59c81dae75eece5a6cb62c0470d166e` when written.
Two explicit pipe bindings carry newline-delimited UTF-8 JSON in each direction.
The child learns its read/write descriptors and the form of the messages from a consumed environment entry.
There is no new host broker, Bun-specific transport or implicit descriptor inheritance.

`fork()` adds its default IPC channel. Node `spawn()` accepts one `ipc` stdio
entry after stdin/stdout/stderr, and Bun `spawn()` accepts an `ipc` callback.
Both sides expose send/disconnect and connected state; Node endpoints emit
message/disconnect events. Writes retain partial offsets and ordered asynchronous
callbacks. The text of one message can have 160 × 2<sup>20</sup> characters, as for
[workers](worker-threads-adapter.md). `send` throws `ERR_IPC_MESSAGE_TOO_LARGE` for more
before it writes anything, and the channel goes on. The receiver has no limit. A long line is
written in pieces that `message_lines.ts` cuts. Disconnect rejects new sends, drains accepted writes and releases both
ends. A turn of the event loop reads at most 32 times from an open channel, up to 64 KiB each time, however many
messages are in that. When the child has left, everything it wrote is read, and then the channel closes once.

### Life of the channel

In the child, listeners for `message` or `disconnect` and queued writes keep the program alive. The channel alone
doesn't. In the parent, the channel follows the `ref()` and `unref()` of the child, so a parent that has let go of a
child ends although the channel is open. Queued writes keep it alive until they are out, and a `ref()` or `unref()`
of `channel` itself comes before both. The timeout of `Bun.spawn` keeps the parent alive after `unref()`, while that
of Node's `spawn()` doesn't, as in Bun.

The program learns of the exit after the last message: the messages, `disconnect`, then `exited`, and last `onExit`.
In Bun `disconnect` can come after `onExit`, when the parent was busy while the child left.

When a write fails because the child has left, all queued messages fail once and later ones are refused. What the child
has written before is still read, and `disconnect` and the exit come after it. Until then the channel stays
`connected`, as in Bun and Node. A program that calls `disconnect()` in between gets no more messages, as in Bun too. A
child without listeners reads from then on as well, because that is how it learns that its parent has left.

A message that is still on its way when the child leaves or closes its end fails only the callback of its `send`.
It is no `error` event, neither for `Bun.spawn` nor for a `ChildProcess`, as in Bun. (Bun doesn't call the callback
then. Node emits `error` for a write that the child refuses.) A `send` on a `ChildProcess` whose channel is closed
already does emit `error` when it has no callback.

`Bun.spawn` reads `ipc`, `onDisconnect` and `onExit` once, before it starts anything. The last two have to be
functions, `undefined`, `null` or `""`. It ignores an `ipc` that is no function. `Bun.spawnSync` checks them too, and calls none of them.

### Two forms of messages

`serialization` is `"json"` or `"advanced"`. As in Bun, `fork()` and Node's `spawn()` take JSON unless they are
told otherwise, and `Bun.spawn` takes `"advanced"`. Only the parent chooses. The child gets the choice with its
descriptors and writes the same form, so the two ends can't differ. That is a choice of ours: on Linux the child reads
the form from `NODE_CHANNEL_SERIALIZATION_MODE`, and a program that sets it to the other form there gets no messages,
in Bun's API and in Node's. Here the variable has no effect.

An advanced message is the graph of its structured clone, which `value_codec.ts` makes for `node:v8` too
([V8 serialization](v8-serialization-adapter.md)). It is one line of JSON like any other message, so pieces,
order, the limit of 160 × 2<sup>20</sup> characters and the end of the channel are the same. Bytes are base64
in it, so somewhat less than 120 MiB of them fit: the rest of the graph is in the same text. It isn't Bun's wire format: both ends have to be Bun in this system.
The codec loads with the first advanced message. It walks a value without a call for each level, so linked objects
can be as many as the text allows.

`send` throws before it writes anything, and the channel goes on:

| Message | Both forms | `"advanced"` | `"json"` |
| --- | --- | --- | --- |
| `undefined` | `ERR_MISSING_ARGS` | | |
| A bigint or a symbol alone | `ERR_INVALID_ARG_TYPE` | | |
| A function alone | | `DataCloneError` | `ERR_INVALID_ARG_TYPE` |
| A function, symbol, promise, weak collection, `URL`, `Headers` … in it | | `DataCloneError` | what `JSON.stringify` does |

`Bun.spawn` calls `ipc` with the message, the child and `undefined`, and `onDisconnect` with `true`. Every
`Subprocess` has `send`, `disconnect` and `connected`. Without an open channel `send` throws
`ERR_IPC_CHANNEL_CLOSED`, while that of a `ChildProcess` answers false and tells its callback or `error`.

What Bun 1.4.5 does otherwise:

- A function alone closes a JSON channel there. Here `send` throws, as in Node.
- An error loses its `cause` there, and a `Blob` becomes `{}`. Both arrive here.
- A `Proxy` can't be cloned there. No program in a browser can tell one from its target, so here it goes as a copy.

Handle transfer, synchronous IPC and placing IPC in stdin/stdout/stderr are explicitly unsupported.
This is the channel required for Next's ready/options exchange, not proof that
Next dev/build/start or its compiler and networking paths work.

Focused unit tests are `scripts/child-process-ipc.test.ts`. For literal-browser
acceptance, build the modified Browser guest and web assets, then run
`bun web/tests/browser-child-process-ipc.ts` through the host's browser queue.
The gate forks two children simultaneously, exchanges dynamic queued JSON and
callbacks, checks disconnect/error and ordinary-exit cleanup, drains 257 separately
written messages from an exited child while its parent was occupied, and reads the
result through the real Waffle service-worker HTTP preview. It never executes
guest source on the host JavaScript engine.


A channel captures the async-context frame current when it opens
([resource frames](0008-await-context-hooks.md)). Incoming messages and the channel's own disconnect (end
of input, a read failure, the child's exit and spawn's teardown through `end`) are queued in that frame, also
when spawn drains the channel from its own step. Native Bun and Node deliver messages in the creation frame.
A disconnect the caller requests keeps the caller's frame, as before (native Bun reports the channel frame,
Node the caller's). Send completions are not channel events: an immediate completion keeps the send's frame,
as on both native runtimes; one completed by a later pump keeps that turn's frame, which is root on the hook
path, as native Bun reports for a blocked send (Node reports the send's). A send failed by the channel's end
keeps the frame its terminal path runs in; no native contract for it was established. Close releases the
frame in a `finally`.

Spawn failure cleanup always ends the IPC channel, even when a pending stdin callback or abort-listener
removal throws. Terminal close ends the channel before destroying the sink, then releases the spawn frame.
The throwing callback keeps its original error object.
`child-large-messages` sends 138 MiB both ways. `child-advanced-messages` compares both forms, the refusals and a closed
channel with Bun on Linux, and `child-lifetime` what is said above about the life of the channel.
The ordinary `self-spawn` fixture now exchanges a JSON message with its forked
child before checking stdout and exit status. After close, `send()` must return
false and report `ERR_IPC_CHANNEL_CLOSED` through its callback. The capability
check explicitly passes a handle and expects synchronous
`ERR_NOT_SUPPORTED_IN_WASM`.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [Child process IPC](#child-process-ipc) | Host feature | Original TypeScript framing and lifecycle adapter over Waffle runtime_proc pipes, including implicit fork channels and process bootstrap. |

[Ledger scope and pinned revisions](scope.md).
