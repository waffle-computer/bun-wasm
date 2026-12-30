# `process.env` setter, `loadEnvFile` and `TZ`

Class **Port**. No Bun source is copied. `process.env` follows Node's `EnvSetter`, `EnvDefiner`
and `RealEnvStore` as Bun implements them at revision
`9510e74152073d850a18758ca41114d8f214ffa6`:

| Upstream | Behaviour reproduced | Where |
| --- | --- | --- |
| `src/jsc/bindings/JSEnvironmentVariableMap.cpp` `JSEnvironmentVariableMap::put` | An assignment with a symbol name throws a `TypeError`, an empty name is ignored (nodejs/node#32920), and the value becomes a string. A write to an object that only inherits from `process.env` is that object's own data property, with the value as given, and changes nothing about the process | `crates/bunwasm-runtime/src/js/process.ts` `setEnv` and the proxy's `set` trap |
| `JSEnvironmentVariableMap::defineOwnProperty` | An accessor descriptor, or a data descriptor that lacks a value or is not configurable, writable and enumerable, throws `ERR_INVALID_OBJECT_DEFINE_PROPERTY`; a complete one goes through the setter like an assignment | `process.ts` proxy `defineProperty` trap |
| `src/js/builtins/ProcessObjectInternals.ts` `loadEnvFile` | `process.loadEnvFile(path = ".env")` reads the file, parses it with `util.parseEnv`'s parser, and sets only the variables that read `undefined`, so an existing empty value wins | `process.ts` `loadEnvFile` |

## Time zones

Setting `TZ` changes `process.env`. JavaScript dates and locale formatting continue to use the host time zone.
