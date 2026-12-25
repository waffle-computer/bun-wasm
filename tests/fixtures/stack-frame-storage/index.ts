const { spawnSync }: typeof import("node:child_process") = require("node:child_process");
const locals = 5300;
type Library = { first(): number; last(): number; total(): number; bump(): void; nested(depth: number): number };

// One function whose every local is captured by an inner function, like a bundled library.
function librarySource(): string {
  const names = Array.from({ length: locals }, (_, i) => `v${i}`);
  return `${names.map((name, i) => `var ${name} = ${i};`).join("\n")}
function total() { return ${names.join(" + ")}; }
function nested(depth) { return depth === 0 ? total() : nested(depth - 1); }
return { first() { return v0; }, last() { return v${locals - 1}; }, total, nested, bump() { v0++; v${locals - 1}++; } };`;
}

function unbounded(): number { return 1 + unbounded(); }

function main(): void {
  const create = new Function(librarySource()) as () => Library;
  const library = create();
  console.log("large frame", library.first(), library.last(), library.total());
  library.bump();
  console.log("captured locals outlive the frame", library.first(), library.last(), library.total());
  // Each call needs its own storage, also when made from inside other calls.
  const others = Array.from({ length: 8 }, () => create());
  others[3]!.bump();
  console.log("separate frames", others.map(other => other.first()).join(), library.nested(20));
  const inside = (depth: number): number => (depth === 0 ? create().total() : inside(depth - 1));
  console.log("large frame under calls", inside(20));
  let caught = "";
  try { unbounded(); } catch (error) { caught = (error as Error).name; }
  console.log("unbounded recursion", caught);
  console.log("continued", create().total());
}

if (process.argv[2] === "run") {
  main();
} else {
  const child = spawnSync(process.execPath, [__filename, "run"], { encoding: "utf8" });
  process.stdout.write(child.stdout);
  process.stderr.write(child.stderr);
  if (child.status !== 0) throw new Error(`frame storage child exited ${child.status}`);
}
