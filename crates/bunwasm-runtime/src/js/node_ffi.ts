// bun:ffi. WebAssembly loads no native library and shows no address of one, so every use throws;
// the names and the numbers of the types are Bun's (src/js/bun/ffi.ts).
(function (internal: BunWasm.Internal) {
  "use strict";
  const WHY = "WebAssembly has no native libraries and no pointers to them";
  const { throwers, thrower } = internal.require("unsupported");
  const types = [
    ["char"], ["i8", "int8_t"], ["u8", "uint8_t"], ["i16", "int16_t"], ["u16", "uint16_t"], ["int", "i32", "int32_t", "c_int"],
    ["u32", "uint32_t", "c_uint"], ["i64", "int64_t", "isize"], ["u64", "uint64_t", "usize"], ["double", "f64"], ["float", "f32"], ["bool"],
    ["ptr", "pointer", "void*", "char*"], ["void"], ["cstring"], ["i64_fast"], ["u64_fast"], ["function", "callback", "fn"], ["napi_env"],
    ["napi_value"], ["buffer"], ["buffer_length", "buffer_bytelength"],
  ];
  /** Bun's table has the numbers too, up to this one. */
  const LAST_NUMBERED = 17;
  const FFIType = Object.fromEntries(types.flatMap((names, id) => {
    const named: (readonly [string, number])[] = names.map(name => [name, id]);
    return id <= LAST_NUMBERED ? named.concat([[String(id), id]]) : named;
  }));
  const reads = throwers("bun:ffi.read", WHY, ["u8", "u16", "u32", "ptr", "i8", "i16", "i32", "i64", "u64", "intptr", "f32", "f64"]);
  return {
    ...throwers("bun:ffi", WHY, ["CFunction", "CString", "JSCallback", "cc", "dlopen", "linkSymbols", "ptr", "toArrayBuffer", "toBuffer", "viewSource"]),
    FFIType,
    native: { dlopen: thrower("bun:ffi.native.dlopen", WHY), callback: thrower("bun:ffi.native.callback", WHY) },
    read: reads,
    suffix: "so",
  };
})
