// Generated from Bun a7733435cf40429e3b35c36072769df2052b80f1, src/js/internal/abort_listener.ts.
(function (intrinsics) {
"use strict";
var $, { validateAbortSignal, validateFunction } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 127) || intrinsics.createInternalModuleById(127), { resistStopPropagation } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 71) || intrinsics.createInternalModuleById(71);
function addAbortListener(signal, listener) {
    if (signal === intrinsics.undefined)
        throw intrinsics.makeErrorWithCode(112, "signal", "AbortSignal", signal);
    validateAbortSignal(signal, "signal"), validateFunction(listener, "listener");
    let removeEventListener;
    if (signal.aborted)
        queueMicrotask(() => listener());
    else
        signal.addEventListener("abort", listener, resistStopPropagation({ __proto__: null, once: !0 })), removeEventListener = () => {
            signal.removeEventListener("abort", listener);
        };
    return {
        __proto__: null,
        [Symbol.dispose]() {
            removeEventListener?.();
        }
    };
}
$ = {
    addAbortListener
};
return $;
})
