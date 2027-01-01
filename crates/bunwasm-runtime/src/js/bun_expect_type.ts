// expectTypeOf of bun:test, after ExpectTypeOf in Bun's src/runtime/test_runner: a type checker reads
// these calls, and at run time they do nothing. Loaded with the first call.
(function (_internal: BunWasm.Internal) {
  "use strict";
  const CHECKS = [
    "toBeAny", "toBeUnknown", "toBeNever", "toBeFunction", "toBeObject", "toBeArray", "toBeNumber", "toBeString", "toBeBoolean", "toBeVoid",
    "toBeSymbol", "toBeNull", "toBeUndefined", "toBeBigInt", "toBeCallableWith", "toBeConstructibleWith", "extract", "exclude", "pick", "omit",
    "parameter", "toMatchObjectType", "toExtend", "toEqualTypeOf", "toMatchTypeOf", "toHaveProperty",
  ];
  const STEPS = ["parameters", "constructorParameters", "thisParameter", "instance", "returns", "resolves", "items", "guards", "asserts", "not", "branded"];

  class ExpectTypeOf {
    map(_change: unknown): ExpectTypeOf { return new ExpectTypeOf(); }
  }
  for (const name of CHECKS) {
    const check = { [name](_type?: unknown) { /* Only a type checker looks. */ } }[name];
    Object.defineProperty(ExpectTypeOf.prototype, name, { value: check, writable: true, enumerable: true, configurable: true });
  }
  for (const name of STEPS) Object.defineProperty(ExpectTypeOf.prototype, name, { get: () => new ExpectTypeOf(), enumerable: true, configurable: true });
  return { create: () => new ExpectTypeOf() };
})
