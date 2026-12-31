// Generated from Bun a7733435cf40429e3b35c36072769df2052b80f1, src/js/internal/repl/node-inspect.js.
(function (intrinsics) {
"use strict";
var $, stripANSI = Bun.stripANSI, nativeStringWidth = intrinsics.lazy(35), StringPrototypeNormalize = intrinsics.String.prototype.normalize;
function getStringWidth(str, removeControlChars = !0) {
    if (removeControlChars)
        str = stripANSI(str);
    return nativeStringWidth(intrinsics.uncurry(StringPrototypeNormalize, "call")(str, "NFC"));
}
function stripVTControlCharacters(str) {
    if (typeof str !== "string")
        throw intrinsics.makeErrorWithCode(112, "str", "string", str);
    return stripANSI(str);
}
var util;
function load() {
    return util ??= intrinsics.getInternalField(intrinsics.internalModuleRegistry, 125) || intrinsics.createInternalModuleById(125);
}
$ = {
    getStringWidth,
    stripVTControlCharacters,
    get inspect() {
        return load().inspect;
    }
};
return $;
})
