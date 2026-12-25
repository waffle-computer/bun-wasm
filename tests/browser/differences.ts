/** Which cases can't pass in a browser because of its own engine, and why. The runner skips them there and prints the reason. */
export interface Difference { readonly reason: string; readonly cases: readonly string[] }

const FIREFOX: readonly Difference[] = [
  {
    reason: "a full stack is an InternalError in Firefox, not a RangeError",
    cases: [
      "bound-call-dispatch",
      "getter-dispatch",
      "inspect-colors-and-custom",
      "parser-error-preservation",
      "parser-literal-overflow",
      "proxy-get-forwarding",
      "quickjs-parser-reentry",
      "require-chain-stack",
      "require-esm-limit-recovery",
      "stack-frame-storage",
      "stack-getter-headroom",
      "stack-getter-loop",
      "stack-inline-calls",
      "stack-loop-continuations",
      "stack-native-call",
      "stack-overflow",
      "stack-overflow-console",
      "statement-record-cap",
      "statement-records-async-using",
    ],
  },
  {
    reason: "Firefox names functions and columns otherwise in a stack trace, and the trace has the runtime's own frames",
    cases: [
      "console-colors",
      "error-stack-header",
      "error-stack-reload",
      "errors-rejection",
      "errors-uncaught",
      "prepared-source",
      "process-memory-report",
      "require-ts-stack-positions",
      "stack-callsite-predicates",
      "stack-callsite-string",
      "stack-host-microtask",
      "stack-runtime-frames",
      "stack-statement-nesting",
      "stack-tick-frame",
      "test-async",
      "test-bail",
      "test-basic",
      "test-colors",
      "test-concurrent-uncaught",
      "test-file-load-turn",
      "test-filter-name",
      "test-load-error",
      "test-matchers-fail",
      "test-mocks",
      "test-rejection-before-all",
      "test-rejection-listener-in-test",
      "test-rejection-module-scope",
      "test-uncaught-listener",
      "ts-stack-trace",
    ],
  },
  { reason: "Firefox doesn't tell the sourceURL of a calling script", cases: ["caller-source-origin-source-url"] },
  { reason: "eval keeps an earlier value after an if without one in Firefox", cases: ["if-completion", "statement-spine-semantics"] },
];

const WEBKIT: readonly Difference[] = [
  {
    reason: "Safari's stack traces leave out names, files and lines, and have the runtime's own frames",
    cases: [
      "bun-probe-tsx",
      "console-colors",
      "error-stack-header",
      "error-stack-reload",
      "errors-rejection",
      "errors-uncaught",
      "node-console",
      "process-memory-report",
      "promise-async-stacks",
      "require-ts-stack-positions",
      "runtime-typescript",
      "stack-callsite-predicates",
      "stack-callsite-string",
      "stack-host-microtask",
      "stack-runtime-frames",
      "stack-statement-nesting",
      "stack-tick-frame",
      "structured-call-sites",
      "test-async",
      "test-bail",
      "test-basic",
      "test-colors",
      "test-concurrent-uncaught",
      "test-file-load-turn",
      "test-filter-name",
      "test-load-error",
      "test-matchers-fail",
      "test-mocks",
      "test-rejection-before-all",
      "test-rejection-listener-in-test",
      "test-rejection-module-scope",
      "test-uncaught-listener",
      "ts-stack-trace",
    ],
  },
  {
    reason: "Safari doesn't always tell which file a call comes from",
    cases: ["caller-source-origin", "function-import", "function-import-review"],
  },
  { reason: "Safari's TextDecoderStream takes options that aren't an object", cases: ["runtime-ts-streams"] },
  {
    reason: "Safari ends the page or takes minutes when a script fills the stack like this",
    cases: ["parser-literal-overflow", "stack-getter-headroom", "statement-records-async-using"],
  },
];

export const byCase = (differences: readonly Difference[]): Map<string, string> =>
  new Map(differences.flatMap(({ reason, cases }) => cases.map((name): [string, string] => [name, reason])));
const DIFFERENCES = new Map([["firefox", byCase(FIREFOX)], ["webkit", byCase(WEBKIT)]]);

export const differenceIn = (browser: string, name: string): string | undefined => DIFFERENCES.get(browser)?.get(name);
/** Every case that a table names. */
export const namesOfDifferences = (): string[] => Array.from(DIFFERENCES.values(), table => Array.from(table.keys())).flat();
