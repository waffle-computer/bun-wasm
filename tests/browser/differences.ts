/** Which cases can't pass in a browser because of its own engine, and why. The runner skips them there and prints the reason. */
export interface Difference { readonly reason: string; readonly cases: readonly string[] }

const CHROMIUM: readonly Difference[] = [
  {
    reason: "the stack of a Worker ends before Chromium's JSON.stringify or parser has gone through a few thousand levels",
    cases: ["json-fast-iterative", "statement-records-semantics"],
  },
];

const FIREFOX: readonly Difference[] = [
  { reason: "the stack of a Worker ends before Firefox's JSON.stringify has gone through 4096 levels", cases: ["json-fast-iterative"] },
  { reason: "Firefox reads shared once more after invalid limits of a WebAssembly.Memory", cases: ["wasm-memory-invalid-limits"] },
  { reason: "eval gives the value before an if that has none in Firefox, and undefined in Bun", cases: ["if-completion", "statement-spine-semantics"] },
];

const WEBKIT: readonly Difference[] = [
  {
    reason: "Safari writes error.stack by itself, with the runtime's frames and without a file or line for evaluated code",
    cases: [
      "bun-probe-tsx",
      "callsite-frames",
      "console-colors",
      "error-stack-header",
      "error-stack-reload",
      "errors-rejection",
      "errors-uncaught",
      "process-memory-report",
      "promise-async-stacks",
      "require-ts-stack-positions",
      "runtime-typescript",
      "stack-async-caller",
      "stack-callsite-predicates",
      "stack-callsite-string",
      "stack-host-microtask",
      "stack-materialization",
      "stack-runtime-frames",
      "stack-runtime-frames-limit",
      "stack-spaced-names",
      "stack-statement-nesting",
      "stack-tick-frame",
      "structured-call-sites",
      "test-load-error",
      "test-matchers-fail",
      "test-mocks",
      "test-rejection-module-scope",
      "ts-stack-trace",
      "virtual-filenames",
    ],
  },
  {
    reason: "Safari doesn't tell the file of evaluated code, so a call from there has no known caller",
    cases: ["caller-source-origin", "function-import", "function-import-review"],
  },
  { reason: "Safari's TextDecoderStream takes options that aren't an object", cases: ["runtime-ts-streams"] },
  { reason: "Safari's parser doesn't come back from 200,000 nested literals", cases: ["parser-literal-overflow", "stack-getter-headroom"] },
  {
    reason: "Safari takes seconds for 300 nested blocks with an await using, where others take 25 ms, and gigabytes for more",
    cases: ["statement-records-async-using", "statement-records-semantics"],
  },
];

export const byCase = (differences: readonly Difference[]): Map<string, string> =>
  new Map(differences.flatMap(({ reason, cases }) => cases.map((name): [string, string] => [name, reason])));
const DIFFERENCES = new Map([["chromium", byCase(CHROMIUM)], ["firefox", byCase(FIREFOX)], ["webkit", byCase(WEBKIT)]]);

export const differenceIn = (browser: string, name: string): string | undefined => DIFFERENCES.get(browser)?.get(name);
/** Every case that a table names. */
export const namesOfDifferences = (): string[] => Array.from(DIFFERENCES.values(), table => Array.from(table.keys())).flat();
