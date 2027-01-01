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
  // Directives: only strings in front of the first statement, wherever comments stand.
  "/* header */ 'use strict'; with({}){}", "// header\n'use strict'; with({}){}", "'directive'; 'use strict'; delete abc", "#!/bin/x\n'use strict'; with({}){}",
  "'use strict' + ''; with({}){}", "('use strict'); with({}){}", "1; 'use strict'; with({}){}", "'use str\\ict'; with({}){}", "function f() { 'use strict'; with({}){} }",
  "function f() { 'use strict' } with({}){}", "'use strict'; return 1", "'use strict'; new.target", "'use strict'; 010", "'use strict'; }, function () {",
  // No name of the check is in reach.
  "const __parsed = 1", "const code = 1", "let evaluate, text, error", "var code; function code() {}", "code; throw 0", "let arguments",
]) console.log(JSON.stringify(code), refused(code));
console.log(typeof (globalThis as { made?: unknown }).made, typeof (globalThis as { a?: unknown }).a);

const script = new vm.Script("globalThis.count = (globalThis.count ?? 0) + 1");
console.log(script.runInThisContext(), script.runInThisContext());

const { get } = Object.getOwnPropertyDescriptor(vm.Script.prototype, "sourceMapURL")!;
const mapped = new vm.Script("1\n//# sourceMappingURL=x.map");
console.log(mapped.sourceMapURL, get!.call(new vm.Script("1")), Reflect.ownKeys(mapped).length, new vm.Script("1").cachedData);
