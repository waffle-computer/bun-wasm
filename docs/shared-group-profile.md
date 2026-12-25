# Shared-group programs

> No page or program of ours runs an engine inside Wasm at the moment ([Compatibility](compatibility.md#engines)). This page is about the build, which stays for the day when the kernel can load a program made of two modules. Measurements on "the native launcher" are from a host that is gone.

A Bun process and its workers can run as one *memory group*: one shared `WebAssembly.Memory`,
with each member's core and engine at their own relocated base. This page is the build and
admission contract. The group itself (members, regions, futex, budgets) belongs to
[Waffle's memory groups](https://github.com/waffle-computer/kernel/blob/main/docs/memory-groups.md).

## Profiles

`split` is the default profile. Its flags and receipt shape are unchanged: no profile field is
recorded. Its input digests still follow the inventoried sources, which now include the profile
helper and the core converter. `shared-group` is opt-in:

```sh
export BUN_WASM_SHARED_SYSROOT=<J2 shared-pic sysroot>
export BUN_WASM_SYSROOT=$BUN_WASM_SHARED_SYSROOT
source env.sh
BUN_CORE_BUILD_DIR=<dir> bash scripts/build-bun-core.sh --shared-group
QUICKJS_PROFILE=shared-group QUICKJS_BUILD_DIR=<dir> bash scripts/build-engine-quickjs.sh
```

Every guest object is built `-fPIC` with atomics, bulk memory and mutable globals, Rust std
included (`-Zbuild-std`). The only accepted libc is the shared-pic sysroot whose `sbrk` grows
through `runtime_shm.group_grow`. A split build refuses that sysroot, and a shared-group build
refuses any other.

JSC has its own matching producer, in a separate build directory:

```sh
JSC_PROFILE=shared-group JSC_BUILD_DIR=<dir> bash scripts/build-jsc.sh
JSC_BUILD_DIR=<dir> bun scripts/build-native-profile.ts shared-group <output> jsc
```

It rebuilds WebKit, ICU and libc++ with atomics. [Its record](bun-patches/jsc-shared-group.md)
lists what changes. The SDK's own libc++ archives have no atomics, and `wasm-ld` refuses them
under `--shared-memory`.

## Memory ceiling

A group's address space is `crates/bunwasm-cli/group-address-space.txt` (2 GiB, 32768 pages, at
stage 2; see [Memory ceiling](memory-ceiling.md)). The core and its side each declare the imported
memory with exactly that page maximum, so a pair linked for another stage is refused. What the
group's members may hold together is the guest memory maximum, `crates/bunwasm-cli/max-memory.txt`
(1 GiB, 16384 pages): regions are not counted against it.

Waffle's `memoryGroups` options are runtime-wide. Every group in one `createRuntime()` uses the
same policy. `BUN_MEMORY_GROUP_POLICY` keeps its 32,768-page backing maximum, 2 GiB,
with the unchanged 16,384-page member allowance and 8 MiB stacks. A smaller supplied backing
policy is experimental until a complete native workflow qualifies it. It does not change either
guest's 32,768-page import declaration or its original receipt. The backing maximum may be smaller than the imported maximum under Wasm
import matching. Waffle's defaults, 4 GiB and 1 MiB stacks, still apply to other runtimes.
A runtime left at those defaults cannot admit a Bun core because its supplied maximum exceeds
the source import maximum. There is no fallback.

The build checks both declarations against `sharedGroupMaxPages()`: sharedness, a single imported `env.memory`, and the exact maximum.

## Initialization

1. The host carves the core's data (`dylink.0` memory-info) and an 8 MiB stack through the
   member's lease (`group_grow`), and gives the core its own table with slot 0 null.
2. It instantiates the core with `env.memory`, `__memory_base`, `__table_base`, a mutable
   `__stack_pointer` and the member's own table.
3. `core_initialize_memory`, then `__wasm_apply_data_relocs`, at instantiation.
4. Host imports are installed as for a split core, then `__wasm_call_ctors`.
5. The engine side links through `bun_core_alloc` into the member's memory and table. Its
   `__stack_pointer` is the member's, and its `GOT.mem` cells add the member's `__memory_base`
   to the core's constant data exports. Then `_start`.

## Admission

Waffle's link loader refuses a group image that contains `memory.grow` or an opcode it cannot decode, exports a memory, needs a shared library, still has a start section, or imports an unshared memory. A pair whose halves disagree on the profile is refused. A group core cannot run as a single module. There is no bypass.

Receipts of one profile never verify against inputs of the other.
