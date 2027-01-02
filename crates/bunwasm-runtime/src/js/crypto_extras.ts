// The small functions of node:crypto that Bun answers for a BoringSSL without FIPS, engines and a
// secure heap (src/js/node/crypto.ts).
(function (internal: BunWasm.Internal) {
  "use strict";
  const checks = () => internal.require("node_checks");

  function randomUUIDv7(options?: unknown) {
    if (options !== undefined) checks().validateObject(options, "options");
    return (globalThis.Bun as unknown as BunWasm.BunNames).randomUUIDv7();
  }

  return {
    ...internal.require("node_kdf"),
    getFips: () => 0,
    setFips(_enabled: unknown) {},
    secureHeapUsed: () => undefined,
    setEngine(_id: unknown, _flags: unknown): never {
      throw checks().error("ERR_CRYPTO_CUSTOM_ENGINE_NOT_SUPPORTED", "Error", "Custom engines not supported by BoringSSL");
    },
    randomUUIDv7,
  };
})
