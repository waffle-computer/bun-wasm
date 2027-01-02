// Generated from Bun a7733435cf40429e3b35c36072769df2052b80f1, src/js/internal/readline/emitKeypressEvents.js.
(function (intrinsics) {
"use strict";
var $, primordials = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 66) || intrinsics.createInternalModuleById(66), __node_module__ = { exports: {} }, { SafeStringIterator, Symbol } = primordials, { charLengthAt, CSI, emitKeys } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 56) || intrinsics.createInternalModuleById(56), { kSawKeyPress } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 54) || intrinsics.createInternalModuleById(54), { clearTimeout, setTimeout } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 184) || intrinsics.createInternalModuleById(184), { kEscape } = CSI, { StringDecoder } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 207) || intrinsics.createInternalModuleById(207), KEYPRESS_DECODER = Symbol("keypress-decoder"), ESCAPE_DECODER = Symbol("escape-decoder"), ESCAPE_CODE_TIMEOUT = 500;
function emitKeypressEvents(stream, iface = {}) {
    if (stream[KEYPRESS_DECODER])
        return;
    stream[KEYPRESS_DECODER] = new StringDecoder("utf8"), stream[ESCAPE_DECODER] = emitKeys(stream), stream[ESCAPE_DECODER].next();
    let triggerEscape = () => stream[ESCAPE_DECODER].next(""), { escapeCodeTimeout = ESCAPE_CODE_TIMEOUT } = iface, timeoutId;
    function onData(input) {
        if (stream.listenerCount("keypress") > 0) {
            let string = stream[KEYPRESS_DECODER].write(input);
            if (string) {
                clearTimeout(timeoutId), iface[kSawKeyPress] = charLengthAt(string, 0) === string.length, iface.isCompletionEnabled = !1;
                let length = 0;
                for (let character of new SafeStringIterator(string)) {
                    if (length += character.length, length === string.length)
                        iface.isCompletionEnabled = !0;
                    try {
                        if (stream[ESCAPE_DECODER].next(character), length === string.length && character === kEscape)
                            timeoutId = setTimeout(triggerEscape, escapeCodeTimeout);
                    }
                    catch (err) {
                        throw stream[ESCAPE_DECODER] = emitKeys(stream), stream[ESCAPE_DECODER].next(), err;
                    }
                }
            }
        }
        else
            stream.removeListener("data", onData), stream.on("newListener", onNewListener);
    }
    function onNewListener(event) {
        if (event === "keypress")
            stream.on("data", onData), stream.removeListener("newListener", onNewListener);
    }
    if (stream.listenerCount("keypress") > 0)
        stream.on("data", onData);
    else
        stream.on("newListener", onNewListener);
}
__node_module__.exports = emitKeypressEvents;
$ = __node_module__.exports;
return $;
})
