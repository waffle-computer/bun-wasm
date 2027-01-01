// Generated from Bun a7733435cf40429e3b35c36072769df2052b80f1, src/js/internal/readline/callbacks.js.
(function (intrinsics) {
"use strict";
var $, primordials = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 66) || intrinsics.createInternalModuleById(66), __node_module__ = { exports: {} }, { NumberIsNaN } = primordials, { codes: { ERR_INVALID_ARG_VALUE, ERR_INVALID_CURSOR_POS } } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 64) || intrinsics.createInternalModuleById(64), { validateFunction } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 127) || intrinsics.createInternalModuleById(127), { CSI } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 56) || intrinsics.createInternalModuleById(56), { kClearLine, kClearScreenDown, kClearToLineBeginning, kClearToLineEnd } = CSI;
function cursorTo(stream, x, y, callback) {
    if (callback !== intrinsics.undefined)
        validateFunction(callback, "callback");
    if (typeof y === "function")
        callback = y, y = intrinsics.undefined;
    if (NumberIsNaN(x))
        throw new ERR_INVALID_ARG_VALUE("x", x);
    if (NumberIsNaN(y))
        throw new ERR_INVALID_ARG_VALUE("y", y);
    if (stream == null || typeof x !== "number" && typeof y !== "number") {
        if (typeof callback === "function")
            process.nextTick(callback, null);
        return !0;
    }
    if (typeof x !== "number")
        throw new ERR_INVALID_CURSOR_POS;
    let data = typeof y !== "number" ? CSI `${x + 1}G` : CSI `${y + 1};${x + 1}H`;
    return stream.write(data, callback);
}
function moveCursor(stream, dx, dy, callback) {
    if (callback !== intrinsics.undefined)
        validateFunction(callback, "callback");
    if (stream == null || !(dx || dy)) {
        if (typeof callback === "function")
            process.nextTick(callback, null);
        return !0;
    }
    let data = "";
    if (dx < 0)
        data += CSI `${-dx}D`;
    else if (dx > 0)
        data += CSI `${dx}C`;
    if (dy < 0)
        data += CSI `${-dy}A`;
    else if (dy > 0)
        data += CSI `${dy}B`;
    return stream.write(data, callback);
}
function clearLine(stream, dir, callback) {
    if (callback !== intrinsics.undefined)
        validateFunction(callback, "callback");
    if (stream === null || stream === intrinsics.undefined) {
        if (typeof callback === "function")
            process.nextTick(callback, null);
        return !0;
    }
    let type = dir < 0 ? kClearToLineBeginning : dir > 0 ? kClearToLineEnd : kClearLine;
    return stream.write(type, callback);
}
function clearScreenDown(stream, callback) {
    if (callback !== intrinsics.undefined)
        validateFunction(callback, "callback");
    if (stream === null || stream === intrinsics.undefined) {
        if (typeof callback === "function")
            process.nextTick(callback, null);
        return !0;
    }
    return stream.write(kClearScreenDown, callback);
}
__node_module__.exports = {
    clearLine,
    clearScreenDown,
    cursorTo,
    moveCursor
};
$ = __node_module__.exports;
return $;
})
