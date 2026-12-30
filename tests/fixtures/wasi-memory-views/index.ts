import { WASI } from "node:wasi";
import { strict as assert } from "node:assert";
import { checkMemoryGrowth, checkMemoryRebinding } from "./control.ts";

checkMemoryGrowth(WASI, new WebAssembly.Memory({ initial: 1, maximum: 4 }), false);
console.log("PASS WASI unshared memory growth");
checkMemoryRebinding(WASI);
console.log("PASS WASI memory rebinding");

const shared = new WebAssembly.Memory({ initial: 1, maximum: 4, shared: true });
checkMemoryGrowth(WASI, shared, true);
console.log("PASS WASI shared memory growth");
