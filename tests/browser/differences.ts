/** Which cases can't pass in a browser because of its own engine, and why. The runner skips them there and prints the reason. */
export interface Difference { readonly reason: string; readonly cases: readonly string[] }

const FIREFOX: readonly Difference[] = [
  { reason: "Firefox doesn't tell the sourceURL of a calling script", cases: ["caller-source-origin-source-url"] },
  { reason: "eval keeps an earlier value after an if without one in Firefox", cases: ["if-completion", "statement-spine-semantics"] },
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
      "stack-callsite-source",
      "stack-callsite-string",
      "stack-host-microtask",
      "stack-materialization",
      "stack-runtime-frames",
      "stack-runtime-frames-limit",
      "stack-spaced-names",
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
      "virtual-filenames",
    ],
  },
  {
    reason: "Safari doesn't tell the file of evaluated code, so a call from there has no known caller",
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
