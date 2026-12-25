# The semver binding

`bunwasm-semver` compiles Bun's `src/semver_jsc/SemverObject.rs`. Its imports come from `bunwasm-bun-jsc` and `bunwasm-bun-jsc-macros`. These crates represent calls and plain values in Rust. The Worker handles JavaScript execution. See [semver provenance](bun-patches/portable-semver-host-functions.md).

## Facade design

The call follows the existing data-native path:

```text
Bun.semver JavaScript wrapper
  -> string coercion in the user's engine
  -> native.semverOrder / semverSatisfies / semverIntersects
  -> Val strings
  -> our call-scoped JSGlobalObject and CallFrame
  -> UTF-8 bytes (and a JsHeap for `order`'s error)
  -> unchanged Bun SemverObject.rs function
  -> boolean or int32, or JsError
  -> Val / NativeError
  -> JavaScript result or exception
```

## Inventory

[The inventory](bun-jsc-inventory.json) records the upstream binding API. It describes what upstream code calls, not a list of functions the facade implements.
