// Generated from Bun a7733435cf40429e3b35c36072769df2052b80f1, src/js/node/readline.promises.js.
(function (intrinsics) {
"use strict";
var $, primordials = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 66) || intrinsics.createInternalModuleById(66), __node_module__ = { exports: {} }, { Promise: Promise2, SymbolDispose } = primordials, { Readline } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 55) || intrinsics.createInternalModuleById(55), { Interface: _Interface, kQuestion, kQuestionCancel, kQuestionReject } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 54) || intrinsics.createInternalModuleById(54), { AbortError } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 64) || intrinsics.createInternalModuleById(64), { validateAbortSignal } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 127) || intrinsics.createInternalModuleById(127), { kEmptyObject } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 71) || intrinsics.createInternalModuleById(71), addAbortListener;
class Interface extends _Interface {
    question(query, options = kEmptyObject) {
        return new Promise2((resolve, reject) => {
            let cb = resolve;
            if (options?.signal) {
                if (validateAbortSignal(options.signal, "options.signal"), options.signal.aborted)
                    return reject(new AbortError(intrinsics.undefined, { cause: options.signal.reason }));
                let onAbort = () => {
                    this[kQuestionCancel](), reject(new AbortError(intrinsics.undefined, { cause: options.signal.reason }));
                };
                addAbortListener ??= (intrinsics.getInternalField(intrinsics.internalModuleRegistry, 4) || intrinsics.createInternalModuleById(4)).addAbortListener;
                let disposable = addAbortListener(options.signal, onAbort);
                cb = (answer) => {
                    disposable[SymbolDispose](), resolve(answer);
                };
            }
            this[kQuestionReject] = reject, this[kQuestion](query, cb);
        });
    }
}
function createInterface(input, output, completer, terminal) {
    return new Interface(input, output, completer, terminal);
}
__node_module__.exports = {
    Interface,
    Readline,
    createInterface
};
$ = __node_module__.exports;
return $;
})
