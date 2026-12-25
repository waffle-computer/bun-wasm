import { quickjsPair } from "../tests/package/quickjs-plan-fixture";
import { artifactIdentity } from "./guest-build-receipt";
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { jscEmbeddingArchives, verifyEmbeddingReceipt, verifyJscEmbedding } from "./jsc-embedding";
import { deliveryFixtureSource, writeJscDeliveryFixture } from "./fixtures/ordinary-web-delivery.ts";
import { hash } from "./guest-source-manifest.ts";

const patch = readFileSync(new URL("../jsc/webkit-wasi.patch", import.meta.url), "utf8");

test("WASI regexp matching preserves recursion errors instead of returning no match", () => {
  expect(patch.includes("return static_cast<unsigned>(JSRegExpResult::ErrorNoMemory);")).toBe(true);
  const callers = patch.split("diff --git a/Source/JavaScriptCore/runtime/RegExpInlines.h")[1]?.split("diff --git")[0];
  expect(callers).toBeDefined();
  expect(callers?.match(/result == static_cast<int>\(Yarr::JSRegExpResult::ErrorNoMemory\)/g)).toHaveLength(2);
  expect(callers?.match(/throwScope\.throwException\(nullOrGlobalObject, Yarr::errorToThrow/g)).toHaveLength(2);
});

const inputs = { sourceHead: "a".repeat(40), sourceTree: "b".repeat(40), jscInputsSha256: "c".repeat(64), archives: [{ path: "libJSC.a", sha256: "d".repeat(64) }] };
const bytes = { kind: "jsc", ...quickjsPair("jsc") } as const;
const receipt = { ...inputs, program: { kind: "jsc", core: artifactIdentity(bytes.core), side: artifactIdentity(bytes.side) } };

test("JSC receipts bind the committed source, prebuild and guest bytes", () => {
  expect(() => verifyEmbeddingReceipt(receipt, inputs, bytes)).not.toThrow();
  expect(() => verifyEmbeddingReceipt({ ...receipt, sourceHead: "e".repeat(40) }, inputs, bytes)).toThrow("mismatch");
  expect(() => verifyEmbeddingReceipt(receipt, { ...inputs, jscInputsSha256: "f".repeat(64) }, bytes)).toThrow("mismatch");
  expect(() => verifyEmbeddingReceipt(receipt, inputs, { ...bytes, side: new Uint8Array(Array.from(bytes.side).concat([0, 2, 1, 120])) })).toThrow("mismatch");
  expect(() => verifyEmbeddingReceipt(receipt, inputs, { ...bytes, core: new Uint8Array(Array.from(bytes.core).concat([0, 2, 1, 120])) })).toThrow("mismatch");
});

test("split embedding verification retains original archive, source and companion checks", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bun-wasm-embedding-verify-"));
  try {
    await writeJscDeliveryFixture(directory);
    const artifact = join(directory, "bun-jsc.wasm");
    const current = { sourceHead: deliveryFixtureSource.head, sourceTree: deliveryFixtureSource.tree, jscInputsSha256: "c".repeat(64), archives: jscEmbeddingArchives.map(path => ({ path, sha256: hash(path) })) };
    await verifyJscEmbedding(artifact, current);
    await expect(verifyJscEmbedding(artifact, { ...current, sourceHead: "0".repeat(40) })).rejects.toThrow("mismatch");
    rmSync(join(directory, "jsc-engine.wasm"));
    await expect(verifyJscEmbedding(artifact, current)).rejects.toThrow();
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("only the four parser sites read the parser reserve; every other reservation stays constant", () => {
  const sites = patch.match(/^\+ *WASM_RESERVE_STACK\(.*\);$/gm) ?? [];
  expect(sites).toHaveLength(25);
  // parseStatement, parseAssignmentExpression, parseAssignmentChainLevel and parseAssignmentChainRest.
  expect(sites.filter(site => site.includes("2048 - wasmParserReserveDiscount"))).toHaveLength(4);
  expect(sites.filter(site => /WASM_RESERVE_STACK\((?:512|1024|2048)\);$/.test(site))).toHaveLength(21);
  const parser = patch.split("diff --git a/Source/JavaScriptCore/parser/Parser.cpp")[1]?.split("diff --git")[0] ?? "";
  // The discount is zero-initialized data: no initializer, so zero-filled memory means 2048.
  expect(parser).toContain("+static uint32_t wasmParserReserveDiscount;\n");
  expect(parser).toContain("+    RELEASE_ASSERT(bytes >= 512 && bytes <= 2048 && !(bytes % 16));\n+    wasmParserReserveDiscount = 2048 - bytes;\n");
  expect(parser.match(/wasmParserReserveDiscount/g)).toHaveLength(6);
  expect(parser).toMatch(/\+    WASM_RESERVE_STACK\(2048\);\n\+    failIfStackOverflow\(\);\n     ASSERT\(match\(AWAIT\)\);/);
  // One definition and one declaration: nothing in WebKit calls the setter.
  expect(patch.match(/setWasmParserReserve/g)).toHaveLength(2);
});

test("the adapter sets the parser reserve once, inside the existing JSC initialize callback", () => {
  const helpers = readFileSync(new URL("../crates/bunwasm-jsc/cpp/helpers.cpp", import.meta.url), "utf8");
  expect(helpers.match(/setWasmParserReserve/g)).toHaveLength(1);
  expect(helpers.match(/BUN_WASM_JSC_PARSER_RESERVE"/g)).toHaveLength(1);
  const callback = helpers.split("JSC::initialize([] {")[1]?.split("});")[0] ?? "";
  expect(callback).toContain('if (unsigned reserve = parserReserveSetting(getenv("BUN_WASM_JSC_PARSER_RESERVE")))\n            JSC::setWasmParserReserve(reserve);');
  expect(helpers.indexOf("JSC::setWasmParserReserve")).toBeLessThan(helpers.indexOf("VM::createContextGroup()"));
});

test("WASI JSON frames reserve capacity and root tables before publication", () => {
  const json = patch.split("diff --git a/Source/JavaScriptCore/runtime/JSONObject.cpp").at(-1) ?? "";
  const open = json.split("::openContainer(JSCell& cell)")[1]?.split("::openObject(JSObject&")[0] ?? "";
  expect(open.indexOf("reserveContainerSlot<testing>()")).toBeLessThan(open.indexOf("buffer()[m_length++]"));
  expect(open.indexOf("m_roots.append(&object)")).toBeGreaterThan(open.indexOf("buffer()[m_length++]"));
  expect(json.indexOf("m_roots.append(table)")).toBeGreaterThan(json.indexOf("acquirePropertyTableForJSONFastPath"));
  expect(json.indexOf("m_frames.unsafeAppendWithoutCapacityCheck")).toBeGreaterThan(json.indexOf("m_roots.append(table)"));
  expect(json).toContain("frameAt(index).cursor = next;");
  expect(json).toContain("frameAt(index).cursor = i + 1;");
  expect(json).not.toContain("DeferGCForAWhile");
  expect(json).toContain("FailureReason::FastNesting");
  expect(json).toContain("FailureReason::FastFrameAllocation");
  const helpers = readFileSync(new URL("../crates/bunwasm-jsc/cpp/helpers.cpp", import.meta.url), "utf8");
  expect(helpers.match(/BUN_WASM_JSC_JSON_FAST_TEST"/g)).toHaveLength(1);
  expect(helpers).not.toContain("BUN_WASM_JSC_GC_EVERY_SLOW_ALLOCS");
});

test("a refused constant array buffer falls back to ordinary array construction on WASI only", () => {
  const codegen = patch.split("diff --git a/Source/JavaScriptCore/bytecompiler/NodesCodegen.cpp")[1]?.split("diff --git")[0] ?? "";
  // The fallback sits between upstream's allocation and its assertion, which other platforms keep.
  expect(codegen).toMatch(/\n {13}auto\* array = JSCellButterfly::tryCreate\(generator\.vm\(\), cellButterflyStructure, length\);\n\+#if OS\(WASI\)\n(?:\+ *\/\/[^\n]*\n)+\+ {12}if \(!array\) \[\[unlikely\]\] \{\n\+ {16}recommendedIndexingType = static_cast<IndexingType>\(recommendedIndexingType & ~CopyOnWrite\);\n\+ {16}return generator\.emitNewArray\(dst, elements, length, recommendedIndexingType\);\n\+ {12}\}\n\+#endif\n {13}RELEASE_ASSERT\(array\);\n/);
  expect(patch.match(/emitNewArray\(/g)).toHaveLength(1);
});

test("native-only Proxy captures cross targeted lookup, key-conversion and call collections", () => {
  const section = patch.split("diff --git a/Source/JavaScriptCore/runtime/ProxyObject.cpp")[1]?.split("diff --git")[0] ?? "";
  expect(section.match(/^\+ +collectForProxyGetLifetimeTest\(vm, propertyName\);$/gm)).toHaveLength(2);
  expect(section.match(/Strong<JSObject>/g)).toHaveLength(6);
  expect(section).toContain('propertyName.uid()->utf8() == "bunWasmNativeLifetime"_s');
  expect(section.match(/bun-wasm Proxy get lifetime collection/g)).toHaveLength(1);
  const loop = section.split("+#if OS(WASI)\n+    if (propertyName.isPrivateName())")[1]?.split("+#else")[0] ?? "";
  const capturedTarget = loop.indexOf("JSObject* target =");
  const targetScope = loop.indexOf("Strong<JSObject> targetRoot(vm, target);");
  const capturedHandler = loop.indexOf("JSObject* handler =");
  const handlerScope = loop.indexOf("Strong<JSObject> handlerRoot(vm, handler);");
  const lookup = loop.indexOf("getHandlerTrap(");
  const trapScope = loop.indexOf("Strong<JSObject> trapRoot(vm, getHandler);");
  const lookupReturn = loop.indexOf("RETURN_IF_EXCEPTION", lookup);
  const afterLookup = loop.indexOf("collectForProxyGetLifetimeTest(vm, propertyName);", lookupReturn);
  const trappedCall = loop.indexOf("callProxyGetTrap(", afterLookup);
  expect(capturedTarget).toBeGreaterThanOrEqual(0);
  expect(targetScope).toBeGreaterThan(capturedTarget);
  expect(capturedHandler).toBeGreaterThan(targetScope);
  expect(handlerScope).toBeGreaterThan(capturedHandler);
  expect(lookup).toBeGreaterThan(handlerScope);
  expect(trapScope).toBeGreaterThan(lookup);
  expect(lookupReturn).toBeGreaterThan(trapScope);
  expect(afterLookup).toBeGreaterThan(lookupReturn);
  expect(trappedCall).toBeGreaterThan(afterLookup);
  const helper = section.split("+static JSValue callProxyGetTrap")[1]?.split("+static JSValue performProxyGet")[0] ?? "";
  const keyConversion = helper.indexOf("identifierToSafePublicJSValue");
  const receiverConversion = helper.indexOf("receiver.toThis");
  const beforeCall = helper.indexOf("collectForProxyGetLifetimeTest(vm, propertyName);");
  const nativeCall = helper.indexOf("JSValue trapResult = call(");
  expect(keyConversion).toBeGreaterThanOrEqual(0);
  expect(receiverConversion).toBeGreaterThan(keyConversion);
  expect(beforeCall).toBeGreaterThan(receiverConversion);
  expect(nativeCall).toBeGreaterThan(beforeCall);
});

test("WASI Proxy forwarding charges each iterative level before its guard", () => {
  const section = patch.split("diff --git a/Source/JavaScriptCore/runtime/ProxyObject.cpp")[1]?.split("diff --git")[0] ?? "";
  const loop = section.split("+#if OS(WASI)\n+    if (propertyName.isPrivateName())")[1]?.split("+#else")[0] ?? "";
  const next = loop.indexOf("+        auto* next = dynamicDowncast<ProxyObject>(target);");
  const fallback = loop.indexOf("performDefaultProxyGet(globalObject, target, receiver, propertyName)", next);
  const reserve = loop.indexOf("+        WASM_RESERVE_STACK(512);", fallback);
  const guard = loop.indexOf("+        if (!vm.isSafeToRecurseSoft())", reserve);
  expect(loop).toContain("for (ProxyObject* current = proxyObject;;)");
  expect(next).toBeGreaterThanOrEqual(0);
  expect(fallback).toBeGreaterThan(next);
  expect(reserve).toBeGreaterThan(fallback);
  expect(guard).toBeGreaterThan(reserve);
  expect(loop).toContain("+        current = next;");
  expect(loop).not.toContain("performProxyGet(globalObject, next");
});

test("in-loop getter calls are limited to the WASI C loop and to the three named bytecodes", () => {
  const sections = (file: string) => patch.split(`diff --git a/Source/JavaScriptCore/llint/${file}`).slice(1).map(part => part.split("diff --git")[0]).join("");
  const slowPaths = sections("LLIntSlowPaths.cpp");
  const assembly = ["LowLevelInterpreter.asm", "LowLevelInterpreter64.asm"]
    .map(sections).join("");
  // The same predicate on both sides: C loop and WASI.
  expect(slowPaths.match(/^\+#if ENABLE\(C_LOOP\) && OS\(WASI\)$/gm)).toHaveLength(10);
  expect(assembly.match(/^\+ *if C_LOOP and WASI$/gm)).toHaveLength(6);
  expect(patch).toContain("+#if OS(WASI)\n+#define OFFLINE_ASM_WASI 1\n+#else\n+#define OFFLINE_ASM_WASI 0\n+#endif\n");
  // One caller of the shared lookup opts in, and only the three slow paths hand a getter back.
  expect(slowPaths.match(/performLLIntGetByID<true>\(.*, &getter\);$/gm)).toHaveLength(1);
  expect(slowPaths.match(/performLLIntGetByID<true>/g)).toHaveLength(1);
  expect(slowPaths.match(/^\+ +RELEASE_AND_RETURN\(throwScope, callGetterInLoop\(/gm)).toHaveLength(3);
  expect(assembly.match(/callGetByIdSlowPath\(_llint_slow_path_get_by_(?:id(?:_with_this)?|val), /g)).toHaveLength(3);
  // The exception signal is tested before either result word is used as a pointer.
  const outcomes = assembly.split("macro (target, calleeStackPointer)")[1] ?? "";
  expect(outcomes.trimStart().startsWith("+                bpeq calleeStackPointer, -1, _llint_throw_from_slow_path_trampoline\n")).toBe(true);
  expect(outcomes.indexOf("move calleeStackPointer, sp")).toBeGreaterThan(outcomes.indexOf("btpnz calleeStackPointer, .callGetter"));
  // Call setup's own error convention never leaves the helper, and the published pointer is put back first.
  const helper = slowPaths.split("+static UGPRPair callGetterInLoop(CallFrame* callFrame")[1] ?? "";
  expect(helper.indexOf("stack.setCurrentStackPointer(callerStackPointer);")).toBeGreaterThan(helper.indexOf("setUpCall(calleeFrame"));
  expect(helper.indexOf("if (throwScope.exception()) [[unlikely]]")).toBeGreaterThan(helper.indexOf("stack.setCurrentStackPointer(callerStackPointer);"));
  expect(helper.indexOf("ensureJSStackCapacityFor")).toBeLessThan(helper.indexOf("calleeFrame->setCallerFrame"));
});

test("bound calls run in the WASI C loop through their own call entry, after the getter hunks", () => {
  const lastSection = (file: string) => patch.split(`diff --git a/Source/JavaScriptCore/${file}`).slice(1).map(part => part.split("diff --git")[0]).join("");
  const vm = lastSection("runtime/VM.cpp");
  expect(vm).toMatch(/^\+#if ENABLE\(C_LOOP\) && OS\(WASI\)\n(?:\+[^\n]*\n)*?\+    case BoundFunctionCallIntrinsic: \{\n(?:\+[^\n]*\n)*?\+[^\n]*llint_bound_function_call_trampoline[^\n]*\n/m);
  expect(vm.match(/^\+(?!\+\+ )/gm)).toHaveLength(12);
  // One helper entry and one return label, each appended after everything its section had.
  const list = lastSection("bytecode/BytecodeList.rb");
  expect(list).toContain(" op :wasm_ipint_call_return_location\n+op :llint_bound_function_call_trampoline\n \n end_section :NativeHelpers\n");
  expect(list).toMatch(/ op :llint_cloop_did_return_from_js_43\n(?:\+op :llint_cloop_did_return_from_js_\d+\n)+ \n end_section :CLoopReturnHelpers\n/);
  expect(lastSection("llint/LowLevelInterpreter.asm")).toMatch(/^\+op\(llint_bound_function_call_trampoline, macro \(\)\n\+    if C_LOOP and WASI\n\+        boundFunctionCallTrampoline\(\)\n\+    else\n\+        crash\(\)\n/m);
  // The exception signal is tested before either word is used, and sp returns to the bound frame
  // without reading its null code block.
  const entry = lastSection("llint/LowLevelInterpreter64.asm").split("+    macro boundFunctionCallTrampoline()")[1] ?? "";
  const at = (line: string) => entry.indexOf(`\n+        ${line}\n`);
  expect(at("cCall2(_llint_set_up_bound_function_call)")).toBeGreaterThan(at("storep cfr, VM::topCallFrame[t3]"));
  expect(at("bpeq r1, -1, .handleException")).toBeGreaterThan(at("cCall2(_llint_set_up_bound_function_call)"));
  expect(at("move r1, sp")).toBeGreaterThan(at("bpeq r1, -1, .handleException"));
  expect(at("move cfr, sp")).toBeGreaterThan(at("cloopCallJSFunction r0"));
  expect(at("functionEpilogue()")).toBeGreaterThan(at("move cfr, sp"));
  expect(entry).not.toMatch(/^\+\s+restoreStackPointerAfterCall\(\)$/m);
  // Refusals before the frame exists, capacity before any write, and the published frame put back
  // before the exception is read.
  const helper = lastSection("llint/LLIntSlowPaths.cpp").split("+extern \"C\" UGPRPair SYSV_ABI llint_set_up_bound_function_call(")[1] ?? "";
  const step = (text: string) => helper.indexOf(text);
  expect(step("> maxArguments")).toBeGreaterThan(0);
  expect(step("targetFrame = calleeFrameForVarargs(")).toBeGreaterThan(step("frameBytes >= "));
  expect(step("frameBytes >= ")).toBeGreaterThan(step("> maxArguments"));
  expect(step("ensureJSStackCapacityFor")).toBeLessThan(step("targetFrame->setCallerFrame"));
  expect(step("stack.setCurrentStackPointer(targetFrame);")).toBeLessThan(step("entry = firstCallToJSFunction("));
  expect(step("stack.setCurrentStackPointer(boundStackPointer);")).toBeGreaterThan(step("entry = firstCallToJSFunction("));
  expect(step("if (throwScope.exception()) [[unlikely]]")).toBeGreaterThan(step("stack.setCurrentStackPointer(boundStackPointer);"));
});
