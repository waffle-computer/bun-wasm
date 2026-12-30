# WebKit inputs for the linter

Class **Port**. [The patch](../../yarr/webkit-wasi.patch) applies to Bun's WebKit fork at `3d3257150c40a1aabdc5f8b48d5b33d0413674cb`. The linter builds the following files for WASI.

| WebKit file | Change | What breaks without it |
| --- | --- | --- |
| `Source/WTF/wtf/PlatformHave.h` | Disable the resource-header capability on WASI. | Native resource API assumptions fail. |
| `Source/WTF/wtf/PlatformOS.h` | Define `OS(WASI)` and include it in Unix-like selection. | WASI gets no usable platform selection. |
| `Source/WTF/wtf/PlatformRegisters.h` | Avoid the native ucontext header. | The header is unavailable. |
| `Source/WTF/wtf/RandomDevice.cpp` | Use `getentropy` in chunks of at most 256 bytes. | WASI has no `/dev/urandom` path. |
| `Source/WTF/wtf/RawHex.h` | Include WASI's distinct 32-bit integer overloads. | The integer overload set is incomplete for the WASI ABI. |
| `Source/WTF/wtf/StackBounds.cpp` | Read wasm-ld's shadow-stack bounds. Keep Yarr's 320 KiB recursion allowance and 128 KiB error reserve independent of Worker options. | Native pthread stack discovery cannot find the wasm shadow stack. |
| `Source/WTF/wtf/posix/CPUTimePOSIX.cpp` | Read the monotonic clock as the time of the thread. | The C library has no clock for the time of one thread. |
| `Source/WTF/wtf/posix/ThreadingPOSIX.cpp` | Refuse to create, join, detach, suspend and resume a thread, and signal none. | The engine has one thread, and the C library declares no `pthread_kill` for such a target. |
| `Source/WTF/wtf/dtoa/utils.h` | Recognize wasm's correct double operations. | double-conversion rejects the unrecognized architecture at compile time. |
| `Source/bmalloc/libpas/src/libpas/pas_lock.h` | Accept WASI in the lock platform selection. | The header rejects this target even though bmalloc is disabled. |
| `Source/cmake/OptionsJSCOnly.cmake` | Disable native API tests for WASI. | The cross-build includes unsupported test targets. |
| `Source/cmake/WebKitCommon.cmake` | Recognize CMake's WASI system name. | Configure rejects the OS. |
| `Source/WTF/wtf/StackBounds.h`, `Source/JavaScriptCore/yarr/YarrInterpreter.cpp` and `YarrPattern.cpp` | Reserve stack space for recursion and propagate failed matches. | The WebAssembly call stack is outside linear memory. Recursive matches need a guard the library can observe. |

## Original adapters

`scripts/build-yarr.sh` builds [ICU](icu.md), configures the WebKit project, then asks Ninja for WTF, its public headers, bmalloc and the generated preferences header. WebKit attaches bytecode generation to the private headers as an order-only dependency. The linter uses Ninja's `-t commands -s` to run just the pinned generators for the three Yarr tables and the six header links. The prebuild stamp covers all nine outputs. The shared toolchain is `scripts/wasi.cmake`.

`crates/bunwasm-lint-native/build.rs` compiles the interpreter sources with the compilation database's Yarr flags and reads option defaults from the same source tree. It extracts the bindings from Bun's `src/jsc/bindings/RegularExpression.cpp` and `NumberConversions.cpp` at `a7733435cf40429e3b35c36072769df2052b80f1`. The bindings need only regex operations, numeric conversion and library initialization. The tools never evaluate a script through WebKit.
