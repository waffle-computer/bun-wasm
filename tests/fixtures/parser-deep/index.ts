const { spawnSync }: typeof import("node:child_process") = require("node:child_process");
const targetDepth = 10000;
type Shape = { name: string; open: string; inner: string; close: string; perLevel: number; wrapper?: [string, string, number]; asynchronous?: boolean; depth?: number };

// Count braced statements twice to keep the generated samples at comparable depths.
const shapes: Shape[] = [
  { name: "block", open: "{", inner: ";", close: "}", perLevel: 1 },
  { name: "if", open: "if(x)", inner: ";", close: "", perLevel: 1 },
  { name: "braced if", open: "if(x){", inner: ";", close: "}", perLevel: 2 },
  { name: "else chain", open: "if(x);else ", inner: ";", close: "", perLevel: 1 },
  { name: "if else blocks", open: "if(x){}else{", inner: ";", close: "}", perLevel: 2 },
  { name: "while", open: "while(x){", inner: ";", close: "}", perLevel: 2 },
  { name: "do", open: "do{", inner: ";", close: "}while(x);", perLevel: 2 },
  { name: "for", open: "for(;;){", inner: ";", close: "}", perLevel: 2 },
  { name: "for let", open: "for(let i=0;i<1;i++)", inner: ";", close: "", perLevel: 1 },
  { name: "for in", open: "for(k in o){", inner: ";", close: "}", perLevel: 2 },
  { name: "for of", open: "for(v of o){", inner: ";", close: "}", perLevel: 2 },
  { name: "for await", open: "for await(v of o){", inner: ";", close: "}", perLevel: 2, asynchronous: true },
  { name: "labelled statement", open: "l@:", inner: ";", close: "", perLevel: 1 },
  { name: "labelled block", open: "l@:{", inner: ";", close: "}", perLevel: 2 },
  { name: "labelled loop", open: "l@:while(x)", inner: ";", close: "", perLevel: 1 },
  { name: "switch", open: "switch(x){case 1:", inner: ";", close: "}", perLevel: 1 },
  { name: "switch default block", open: "switch(x){default:{", inner: ";", close: "}}", perLevel: 2 },
  { name: "try finally", open: "try{", inner: ";", close: "}finally{}", perLevel: 2 },
  { name: "try catch", open: "try{", inner: ";", close: "}catch(e){}", perLevel: 2 },
  { name: "catch body", open: "try{}catch(e){", inner: ";", close: "}", perLevel: 2 },
  { name: "finally body", open: "try{}finally{", inner: ";", close: "}", perLevel: 2 },
  // Every name inside a `with` compiles to one lookup per enclosing `with`, so the bytecode
  // grows with the square of the depth. That is a memory limit of the form, not of the parser.
  { name: "with", open: "with(o){", inner: ";", close: "}", perLevel: 2, depth: 300 },
  { name: "using", open: "{using r=o;", inner: ";", close: "}", perLevel: 1 },
  { name: "await using", open: "{await using r=o;", inner: ";", close: "}", perLevel: 1, asynchronous: true },
  { name: "block in loop", open: "{", inner: ";", close: "}", perLevel: 1, wrapper: ["while(x){", "}", 2] },
];

function body(shape: Shape, depth: number): string {
  const [before, after] = shape.wrapper ?? ["", ""];
  let open = "";
  for (let i = 0; i < depth; i++) open += shape.open.replace("@", String(i));
  return before + open + shape.inner + shape.close.repeat(depth) + after;
}

const AsyncFunction = (async function () {}).constructor as FunctionConstructor;

// Browser recursion limits vary. Reject unexpected exceptions and verify recovery in either case.
function compile(source: string, asynchronous = false): void {
  try {
    new (asynchronous ? AsyncFunction : Function)("x", "o", source);
  } catch (error) {
    if (!(error instanceof RangeError || error instanceof SyntaxError)) throw error;
  }
  recover();
}

function recover(): void {
  // oxlint-disable-next-line no-eval -- The compiler under test is the runtime's evaluator.
  if ((0, eval)("21 * 2") !== 42) throw new Error("compiler did not recover");
}

// About 4,900 levels of every statement family, compiled and never called.
function deepCompilation(): void {
  for (const shape of shapes) {
    const wrapperRecords = shape.wrapper?.[2] ?? 0;
    const depth = shape.depth ?? Math.min(4900, Math.floor((targetDepth - 200 - wrapperRecords) / shape.perLevel));
    compile(body(shape, depth), shape.asynchronous);
    console.log(shape.name, "settled");
  }
}

// Blocks and ifs keep no run-time state per level, so these also run to the innermost statement.
function executeNested(source: string): string {
  try { return String(new Function("x", "o", source)(1, [])); }
  catch (error) {
    if (!(error instanceof RangeError || error instanceof SyntaxError)) throw error;
    return "refused";
  }
}

function deepExecution(): void {
  for (const [name, open, close] of [["block", "{", "}"], ["braced if", "if(x){", "}"], ["if", "if(x)", ""]] as const) {
    const result = executeNested(`${open.repeat(4900)}o.push("innermost");${close.repeat(4900)}return o.join();`);
    recover();
    if (result !== "refused" && result !== "innermost") throw new Error(`${name} ran to ${result}`);
    console.log(name, "run settled");
  }
}

// Exercise adjacent depths as well as re-entry in a function and a loop header.
function recordBoundaries(): void {
  for (const shape of shapes.filter(candidate => candidate.depth === undefined)) {
    const wrapperRecords = shape.wrapper?.[2] ?? 0;
    const depth = Math.floor((targetDepth - wrapperRecords) / shape.perLevel);
    compile(body(shape, depth - 1), shape.asynchronous);
    compile(body(shape, depth), shape.asynchronous);
    compile(body(shape, depth + 1), shape.asynchronous);
  }
  console.log("record boundaries settled");
  const reentry = (inner: number) => `${"{".repeat(6000)}(function(){${"{".repeat(inner)};${"}".repeat(inner)}});${"}".repeat(6000)}`;
  compile(reentry(3999));
  compile(reentry(4000));
  compile(reentry(4001));
  const header = (inner: number) => `${"{".repeat(5000)}for(var f=function(){${"if(x)".repeat(inner)};};;){}${"}".repeat(5000)}`;
  compile(header(4999));
  compile(header(5000));
  console.log("function reentry settled");
}

// Even extreme nesting must leave the compiler usable.
function refusal(): void {
  for (const [name, open, inner, close] of [["block", "{", "", "}"], ["statement", "if(0)", ";", ""]] as const) {
    compile(open.repeat(200000) + inner + close.repeat(200000));
    console.log(name, "refusal settled");
  }
}

if (process.argv[2] === "compile") {
  deepCompilation();
  deepExecution();
  recordBoundaries();
  refusal();
  recover();
  console.log("continued");
} else {
  const child = spawnSync(process.execPath, [__filename, "compile"], { encoding: "utf8" });
  process.stdout.write(child.stdout);
  process.stderr.write(child.stderr);
  if (child.status !== 0) throw new Error(`deep statement child exited ${child.status}`);
}
