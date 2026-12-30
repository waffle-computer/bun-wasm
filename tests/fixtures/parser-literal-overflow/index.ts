// Each literal is parsed from several stack depths so the overflow lands on different tokens.
// The array holds `void 0` so JSC's JSON fast path in eval cannot accept it without the parser.

function recover(): void {
  // oxlint-disable-next-line no-eval -- The compiler under test is the runtime's evaluator.
  if ((0, eval)("((value) => value + 1)(41)") !== 42) throw new Error("parser did not recover");
}

function accepted(error: unknown): boolean {
  return error instanceof RangeError;
}

function attempt(literal: string, remaining: number, name: string): void {
  // oxlint-disable-next-line no-eval -- The compiler under test is the runtime's evaluator.
  const parse = (depth: number): unknown => (depth === 0 ? (0, eval)(literal) : parse(depth - 1));
  let caught: unknown;
  try { parse(remaining); } catch (error) { caught = error; }
  if (!accepted(caught)) throw new Error(`${name} literal from depth ${remaining}: ${String(caught)}`);
  recover();
}

const shapes: readonly (readonly [string, string, string, string])[] = [
  ["object", "({a:", "0", "})"],
  ["array", "[", "void 0", "]"],
];
for (const [name, open, inner, close] of shapes) {
  const literal = open.repeat(200000) + inner + close.repeat(200000);
  for (let remaining = 0; remaining < 16; remaining++) attempt(literal, remaining, name);
  console.log(name, "literal overflow is catchable");
}
recover();
console.log("parser recovered");
