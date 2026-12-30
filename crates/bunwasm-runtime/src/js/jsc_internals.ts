// Engine string-representation helpers for bun:internal-for-testing (`jscInternals`),
// matching Bun's src/jsc/bindings/JSCTestingHelpers.cpp (9510e74152073d850a18758ca41114d8f214ffa6).
// Browsers do not expose the physical width of a JavaScript string.
(function () {
  "use strict";
  function unsupported(method: string): never {
    throw Object.assign(new Error(`jscInternals.${method} is not supported on engine "host"`), { code: "ERR_UNSUPPORTED" });
  }

  return {
    isLatin1String(): never {
      return unsupported("isLatin1String");
    },
    isUTF16String(): never {
      return unsupported("isUTF16String");
    },
  };
});
