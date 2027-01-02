// Bun's argument validators and `$ERR_*` errors for the runtime's own Node modules.
(function (internal: BunWasm.Internal) {
  "use strict";
  const builtins = internal.require("bun_builtins");
  return Object.assign({ error: builtins.error }, builtins.require("internal:validators"));
})
