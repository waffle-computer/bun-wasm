// At adjacent depths, accept a correct result or a stack overflow before the first effect.
// A shallow control must always run after the deep samples.
const indirectEval = eval;
const cap = 10000;
const repeat = (count: number, text: (index: number) => string) => Array.from({ length: count }, (_, index) => text(index)).join("");
// A non-Latin-1 character in a comment makes the engine read a 16-bit source.
const widen = (source: string, wide: boolean) => (wide ? `/* ☃ */${source}` : source);

/** `build` parses what can be parsed without running it; `run` parses the rest and runs it. */
type Phase = "build" | "run";
interface Shape {
  name: string;
  records(levels: number): number;
  build(levels: number, wide: boolean): () => unknown;
  expected: unknown;
}

const marker = "globalThis.__recordCapMark()";
const blocks = (levels: number, inner: string) => `${"{".repeat(levels)}${inner}${"}".repeat(levels)}`;
const bareIfs = (levels: number, inner: string) => `${"if (t) ".repeat(levels)}${inner}`;
// One block or one bare `if` per level: either opens one record.
const mixed = (levels: number, inner: string) => `${repeat(levels, i => (i % 2 ? "if (t) " : "{"))}${inner}${"}".repeat(Math.ceil(levels / 2))}`;
// oxlint-disable-next-line no-new-func -- The parser under test compiles each generated body.
const construct = (body: string) => new Function("t", body) as (t: boolean) => unknown;
const directEval = (source: string) => eval(source);

const shapes: Shape[] = [
  // Eval code, indirect and direct: the eval's one parse opens one record per level.
  { name: "program blocks", records: n => n, expected: 1, build: (n, wide) => () => indirectEval(widen(`${marker}; ${blocks(n, "1;")}`, wide)) },
  { name: "program bare ifs", records: n => n, expected: 2, build: (n, wide) => () => indirectEval(widen(`${marker}; var t = true; ${bareIfs(n, "2;")}`, wide)) },
  { name: "program mixed", records: n => n, expected: 3, build: (n, wide) => () => indirectEval(widen(`${marker}; var t = true; ${mixed(n, "3;")}`, wide)) },
  { name: "direct eval blocks", records: n => n, expected: 4, build: (n, wide) => () => directEval(widen(`${marker}; ${blocks(n, "4;")}`, wide)) },
  // A function body: construction parses the nest, one record per level. The first call parses the
  // body again as one block statement, a record of its own, so the call counts one more.
  { name: "function blocks", records: n => n + 1, expected: 5, build: (n, wide) => { const f = construct(widen(`${marker}; ${blocks(n, "")} return 5;`, wide)); return () => f(true); } },
  { name: "function bare ifs", records: n => n + 1, expected: 6, build: (n, wide) => { const f = construct(widen(`${marker}; ${bareIfs(n, "return 6;")} return 0;`, wide)); return () => f(true); } },
  // An arrow body in eval code: the eval parses the nest, and the arrow's call reparses its body
  // as a block, one more record.
  { name: "arrow blocks", records: n => n + 1, expected: 7, build: (n, wide) => { const f = indirectEval(widen(`(() => { ${marker}; ${blocks(n, "")} return 7; })`, wide)) as () => unknown; return () => f(); } },
];

interface Attempt { ran: boolean; result: unknown; error: string | null; phase: Phase | null }

function attempt(shape: Shape, levels: number, wide: boolean): Attempt {
  let ran = false;
  (globalThis as { __recordCapMark?: () => void }).__recordCapMark = () => { ran = true; };
  let phase: Phase = "build";
  try {
    const call = shape.build(levels, wide);
    phase = "run";
    const result = call();
    return { ran, result, error: null, phase: null };
  } catch (error) {
    return { ran, result: undefined, error: error instanceof Error ? `${error.name}: ${error.message}` : String(error), phase };
  }
}

/** The portable rule for one attempt: it ran with the right result, or it was refused before running. */
function portableOk(shape: Shape, outcome: Attempt): boolean {
  if (outcome.error === null) return outcome.ran && outcome.result === shape.expected;
  return outcome.error.startsWith("RangeError") && !outcome.ran;
}

const ranOk = (shape: Shape, outcome: Attempt) => outcome.error === null && outcome.ran && outcome.result === shape.expected;

let failures = 0;
for (const shape of shapes) {
  // The level count that opens exactly `cap` records in the counted parse.
  const levels = cap - shape.records(0);
  for (const wide of [false, true]) {
    const label = `${shape.name}${wide ? ", 16-bit" : ""}`;
    const control = attempt(shape, 3, wide);
    const attempts = [levels, levels + 1, levels + 2].map(depth => attempt(shape, depth, wide));
    const recovered = attempt(shape, 3, wide);
    const ok = attempts.every(entry => portableOk(shape, entry)) && ranOk(shape, control) && ranOk(shape, recovered);
    if (!ok) {
      failures++;
      console.error(label, attempts, recovered);
    }
    console.log(`record cap, ${label}: ${ok ? "ok" : "FAILED"}`);
  }
}

if (failures) process.exit(1);
