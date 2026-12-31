// new vm.Script() refuses code that does not parse, and runs nothing of the code that does.
import vm from "node:vm";

const refused = (code: string) => {
  try {
    new vm.Script(code, { filename: "f.js" });
    return false;
  } catch (error) {
    return error instanceof SyntaxError ? "SyntaxError" : String(error);
  }
};

for (const code of [
  "", "//", "{", "a b", "return 1", "throw 1", "var a = 1; let b = 2; function made() {}", "let x; let x", "'use strict'; with (a) {}",
  "with (a) {}", "import 'x'", "import('x')", "export let a", "#!/bin/x\n1", "await 1", "new.target", "super()", "html <!-- x\n1",
]) console.log(JSON.stringify(code), refused(code));
console.log(typeof (globalThis as { made?: unknown }).made, typeof (globalThis as { a?: unknown }).a);

const script = new vm.Script("globalThis.count = (globalThis.count ?? 0) + 1");
console.log(script.runInThisContext(), script.runInThisContext());
