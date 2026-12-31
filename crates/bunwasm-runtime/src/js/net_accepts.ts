// net._setSimultaneousAccepts(), which only Windows ever used: as in Bun, its first call warns.
(function (_internal: BunWasm.Internal) {
  "use strict";
  let isWarned = false;
  return function _setSimultaneousAccepts() {
    if (isWarned) return;
    isWarned = true;
    globalThis.process.emitWarning?.("net._setSimultaneousAccepts() is deprecated and will be removed.", "DeprecationWarning", "DEP0121");
  };
})
