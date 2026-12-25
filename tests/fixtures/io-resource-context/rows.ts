// The rows of fs.watch, child IPC, spawn, stdin and Bun.serve, with the frames that their callbacks have to see.
// A frame is the AsyncLocalStorage store name current in the callback; null is root.

export type Frame = string | null;
export type Value = string | number | boolean | null;
export type Observation = readonly [site: string, frame: Frame, ...values: Value[]];

export type Owner = "watch" | "ipc" | "spawn" | "stdin" | "serve";
/** `exact`: the whole record list in order. `sites`: per-site order, plus first occurrences in this order. */
export type Order = { readonly kind: "exact" } | { readonly kind: "sites"; readonly sequence: readonly string[]; readonly drainedBefore?: readonly [string, string] };
/** Bytes for the row's stdin, one for each marker line that the row prints. */
export interface StdinGate { readonly inputs: readonly string[]; readonly close: "after-inputs" | "after-exit" }

export interface Row {
  readonly owner: Owner;
  readonly expect: readonly Observation[];
  readonly order: Order;
  readonly stdin?: StdinGate;
  /** The row reports whether its blocked operation was still pending at its checkpoint. */
  readonly armed?: true;
}

const exact: Order = { kind: "exact" };
const sites = (...sequence: string[]): Order => ({ kind: "sites", sequence });
/** No resource owns the callback. */
const root: Frame = null;
export const STDIN_MARKERS = ["READY", "GATE"] as const;
/** What a row's process prints: a line for each callback, and one when it ends. */
export const Printed = { Event: "EVENT ", Report: "REPORT " } as const;
/** `settled` counts the callbacks before the row had ended. */
export interface Report { readonly settled: number; readonly armed: boolean; readonly error: string | null }

export const rows = {
  "watch.change-registration": { owner: "watch", order: exact, expect: [["caller", "unrelated"], ["change", "A", true]] },
  "watch.two-stores": { owner: "watch", order: sites(), expect: [["one", "one"], ["two", "two"]] },
  "watch.caller-close": { owner: "watch", order: exact, expect: [["caller", "unrelated"], ["close", "C"]] },
  "watch.abort": { owner: "watch", order: exact, expect: [["caller", "unrelated"], ["close", "D"]] },
  "watch.close-in-callback": { owner: "watch", order: exact, expect: [["change", "A"], ["close", "A"], ["queued", "A"]] },
  "watch.close-then-throw": { owner: "watch", order: exact, expect: [["change", "A"], ["error", "A", true], ["close", "A"]] },
  "ipc.message-eof": {
    owner: "ipc", order: { kind: "sites", sequence: ["message", "disconnect"], drainedBefore: ["message", "disconnect"] },
    expect: [["message", "A", 1], ["message", "A", 2], ["disconnect", "A"], ["exit", "A", 0]],
  },
  "ipc.caller-disconnect": {
    owner: "ipc", order: sites("message", "caller", "disconnect"),
    expect: [["message", "A", "ready"], ["caller", "A"], ["disconnect", "C"], ["exit", "A", 0]],
  },
  "ipc.immediate-send": {
    owner: "ipc", order: sites("message", "send"),
    expect: [["message", "A", "ready"], ["send", "B", null], ["message", "A", 1]],
  },
  "ipc.blocked-send": {
    owner: "ipc", order: sites("send-B", "send-D"), armed: true,
    expect: [["message", "A", "ready"], ["send-B", root, null], ["send-D", root, null], ["message", "A", 2]],
  },
  "spawn.bun-onexit": {
    owner: "spawn", order: exact,
    expect: [["caller", "unrelated"], ["onExit", "A", true, true, 3, null, null], ["exited", "reaction", 3]],
  },
  "spawn.startup-failure": {
    owner: "spawn", order: sites("threw", "caller"),
    expect: [["threw", "A", "ENOENT"], ["caller", "unrelated"], ["node-error", "A", "ENOENT"]],
  },
  "spawn.node-events": { owner: "spawn", order: exact, expect: [["spawn", "A"], ["exit", "A", 0], ["close", "A", 0]] },
  "stdin.construct-A-activate-B": {
    owner: "stdin", order: exact, stdin: { inputs: ["one\n"], close: "after-inputs" },
    expect: [["data", "B", "one\n"], ["end", "B"]],
  },
  "stdin.next-read-D": {
    owner: "stdin", order: exact, stdin: { inputs: ["one\n", "two\n"], close: "after-inputs" },
    expect: [["data", "B", "one\n"], ["data", "D", "two\n"], ["end", "D"]],
  },
  "stdin.pause-C-resume-D": {
    owner: "stdin", order: exact, stdin: { inputs: ["one\n", "two\n"], close: "after-inputs" },
    expect: [["data", "B", "one\n"], ["data", "D", "two\n"], ["end", "D"]],
  },
  "stdin.resume-C-redundant-D": {
    owner: "stdin", order: exact, stdin: { inputs: ["one\n", "two\n"], close: "after-inputs" },
    expect: [["data", "B", "one\n"], ["data", "C", "two\n"], ["end", "C"]],
  },
  "stdin.destroy-pending": {
    owner: "stdin", order: exact, stdin: { inputs: [], close: "after-exit" },
    expect: [["caller", "unrelated"], ["close", "C"]],
  },
  "serve.explicit-run-A": { owner: "serve", order: exact, expect: [["route", "A"], ["caller", "unrelated", "ok"]] },
  "serve.explicit-enterWith-A": { owner: "serve", order: exact, expect: [["route", "A"], ["caller", "unrelated", "ok"]] },
  "serve.root-registration": { owner: "serve", order: exact, expect: [["route", root], ["caller", "unrelated", "ok"]] },
  "serve.two-store-overlap": {
    owner: "serve", order: sites("overlap", "idle"),
    expect: [
      ["start:one", "A", "one"], ["start:two", "A", "two"], ["overlap", "A", true],
      ["after:one", "A", "one"], ["after:two", "A", "two"], ["idle", "A", null], ["caller", "unrelated", "idle"],
    ],
  },
} as const satisfies Record<string, Row>;

export type RowId = keyof typeof rows;
export const rowIds = Object.keys(rows) as RowId[];
export function isRowId(value: string): value is RowId {
  return Object.hasOwn(rows, value);
}
