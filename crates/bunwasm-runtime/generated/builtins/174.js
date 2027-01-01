// Generated from Bun a7733435cf40429e3b35c36072769df2052b80f1, src/js/node/readline.js.
(function (intrinsics) {
"use strict";
var $, primordials = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 66) || intrinsics.createInternalModuleById(66), __node_module__ = { exports: {} }, { DateNow, FunctionPrototypeBind, FunctionPrototypeCall, ObjectDefineProperties, Promise: Promise2, PromiseReject, StringPrototypeSlice, SymbolDispose } = primordials, { clearLine, clearScreenDown, cursorTo, moveCursor } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 52) || intrinsics.createInternalModuleById(52), emitKeypressEvents = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 53) || intrinsics.createInternalModuleById(53), { AbortError } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 64) || intrinsics.createInternalModuleById(64), nodeInspect = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 65) || intrinsics.createInternalModuleById(65), { kEmptyObject } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 71) || intrinsics.createInternalModuleById(71), kCustomPromisifiedSymbol = Symbol.for("nodejs.util.promisify.custom"), { validateAbortSignal } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 127) || intrinsics.createInternalModuleById(127), { Interface: _Interface, InterfaceConstructor, kAddHistory, kDecoder, kDeleteLeft, kDeleteLineLeft, kDeleteLineRight, kDeleteRight, kDeleteWordLeft, kDeleteWordRight, kGetDisplayPos, kHistoryNext, kHistoryPrev, kInsertString, kLine, kLine_buffer, kMoveCursor, kNormalWrite, kOldPrompt, kOnLine, kPreviousKey, kPrompt, kQuestion, kQuestionCallback, kQuestionCancel, kRefreshLine, kSawKeyPress, kSawReturnAt, kSetRawMode, kTabComplete, kTabCompleter, kTtyWrite, kWordLeft, kWordRight, kWriteToOutput } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 54) || intrinsics.createInternalModuleById(54), addAbortListener;
function Interface(input, output, completer, terminal) {
    if (!(this instanceof Interface))
        return new Interface(input, output, completer, terminal);
    if (input?.input && typeof input.completer === "function" && input.completer.length !== 2) {
        let { completer } = input;
        input.completer = (v, cb) => cb(null, completer(v));
    }
    else if (typeof completer === "function" && completer.length !== 2) {
        let realCompleter = completer;
        completer = (v, cb) => cb(null, realCompleter(v));
    }
    if (FunctionPrototypeCall(InterfaceConstructor, this, input, output, completer, terminal), process.env.TERM === "dumb")
        this._ttyWrite = FunctionPrototypeBind(_ttyWriteDumb, this);
}
intrinsics.toClass(Interface, "Interface", _Interface);
Interface.prototype.question = function question(query, options, cb) {
    if (cb = typeof options === "function" ? options : cb, options === null || typeof options !== "object")
        options = kEmptyObject;
    if (options.signal) {
        if (validateAbortSignal(options.signal, "options.signal"), options.signal.aborted)
            return;
        let onAbort = () => {
            this[kQuestionCancel]();
        };
        addAbortListener ??= (intrinsics.getInternalField(intrinsics.internalModuleRegistry, 4) || intrinsics.createInternalModuleById(4)).addAbortListener;
        let disposable = addAbortListener(options.signal, onAbort), originalCb = cb;
        cb = typeof cb === "function" ? (answer) => (disposable[SymbolDispose](), originalCb(answer)) : disposable[SymbolDispose];
    }
    if (typeof cb === "function")
        this[kQuestion](query, cb);
};
Interface.prototype.question[kCustomPromisifiedSymbol] = function question(query, options) {
    if (options === null || typeof options !== "object")
        options = kEmptyObject;
    if (options.signal?.aborted)
        return PromiseReject(new AbortError(intrinsics.undefined, { cause: options.signal.reason }));
    return new Promise2((resolve, reject) => {
        let cb = resolve;
        if (options.signal) {
            let onAbort = () => {
                reject(new AbortError(intrinsics.undefined, { cause: options.signal.reason }));
            };
            addAbortListener ??= (intrinsics.getInternalField(intrinsics.internalModuleRegistry, 4) || intrinsics.createInternalModuleById(4)).addAbortListener;
            let disposable = addAbortListener(options.signal, onAbort);
            cb = (answer) => {
                disposable[SymbolDispose](), resolve(answer);
            };
        }
        this.question(query, options, cb);
    });
};
function createInterface(input, output, completer, terminal) {
    return new Interface(input, output, completer, terminal);
}
ObjectDefineProperties(Interface.prototype, {
    [kSetRawMode]: {
        __proto__: null,
        get() {
            return this._setRawMode;
        }
    },
    [kOnLine]: {
        __proto__: null,
        get() {
            return this._onLine;
        }
    },
    [kWriteToOutput]: {
        __proto__: null,
        get() {
            return this._writeToOutput;
        }
    },
    [kAddHistory]: {
        __proto__: null,
        get() {
            return this._addHistory;
        }
    },
    [kRefreshLine]: {
        __proto__: null,
        get() {
            return this._refreshLine;
        }
    },
    [kNormalWrite]: {
        __proto__: null,
        get() {
            return this._normalWrite;
        }
    },
    [kInsertString]: {
        __proto__: null,
        get() {
            return this._insertString;
        }
    },
    [kTabComplete]: {
        __proto__: null,
        get() {
            return this._tabComplete;
        }
    },
    [kWordLeft]: {
        __proto__: null,
        get() {
            return this._wordLeft;
        }
    },
    [kWordRight]: {
        __proto__: null,
        get() {
            return this._wordRight;
        }
    },
    [kDeleteLeft]: {
        __proto__: null,
        get() {
            return this._deleteLeft;
        }
    },
    [kDeleteRight]: {
        __proto__: null,
        get() {
            return this._deleteRight;
        }
    },
    [kDeleteWordLeft]: {
        __proto__: null,
        get() {
            return this._deleteWordLeft;
        }
    },
    [kDeleteWordRight]: {
        __proto__: null,
        get() {
            return this._deleteWordRight;
        }
    },
    [kDeleteLineLeft]: {
        __proto__: null,
        get() {
            return this._deleteLineLeft;
        }
    },
    [kDeleteLineRight]: {
        __proto__: null,
        get() {
            return this._deleteLineRight;
        }
    },
    [kLine]: {
        __proto__: null,
        get() {
            return this._line;
        }
    },
    [kHistoryNext]: {
        __proto__: null,
        get() {
            return this._historyNext;
        }
    },
    [kHistoryPrev]: {
        __proto__: null,
        get() {
            return this._historyPrev;
        }
    },
    [kGetDisplayPos]: {
        __proto__: null,
        get() {
            return this._getDisplayPos;
        }
    },
    [kMoveCursor]: {
        __proto__: null,
        get() {
            return this._moveCursor;
        }
    },
    [kTtyWrite]: {
        __proto__: null,
        get() {
            return this._ttyWrite;
        }
    },
    _decoder: {
        __proto__: null,
        get() {
            return this[kDecoder];
        },
        set(value) {
            this[kDecoder] = value;
        }
    },
    _line_buffer: {
        __proto__: null,
        get() {
            return this[kLine_buffer];
        },
        set(value) {
            this[kLine_buffer] = value;
        }
    },
    _oldPrompt: {
        __proto__: null,
        get() {
            return this[kOldPrompt];
        },
        set(value) {
            this[kOldPrompt] = value;
        }
    },
    _previousKey: {
        __proto__: null,
        get() {
            return this[kPreviousKey];
        },
        set(value) {
            this[kPreviousKey] = value;
        }
    },
    _prompt: {
        __proto__: null,
        get() {
            return this[kPrompt];
        },
        set(value) {
            this[kPrompt] = value;
        }
    },
    _questionCallback: {
        __proto__: null,
        get() {
            return this[kQuestionCallback];
        },
        set(value) {
            this[kQuestionCallback] = value;
        }
    },
    _sawKeyPress: {
        __proto__: null,
        get() {
            return this[kSawKeyPress];
        },
        set(value) {
            this[kSawKeyPress] = value;
        }
    },
    _sawReturnAt: {
        __proto__: null,
        get() {
            return this[kSawReturnAt];
        },
        set(value) {
            this[kSawReturnAt] = value;
        }
    }
});
Interface.prototype._setRawMode = _Interface.prototype[kSetRawMode];
Interface.prototype._onLine = _Interface.prototype[kOnLine];
Interface.prototype._writeToOutput = _Interface.prototype[kWriteToOutput];
Interface.prototype._addHistory = _Interface.prototype[kAddHistory];
Interface.prototype._refreshLine = _Interface.prototype[kRefreshLine];
Interface.prototype._normalWrite = _Interface.prototype[kNormalWrite];
Interface.prototype._insertString = _Interface.prototype[kInsertString];
Interface.prototype._tabComplete = function (lastKeypressWasTab) {
    this.pause();
    let string = StringPrototypeSlice(this.line, 0, this.cursor);
    this.completer(string, (err, value) => {
        if (this.resume(), err) {
            this._writeToOutput(`Tab completion error: ${nodeInspect.inspect(err)}`);
            return;
        }
        this[kTabCompleter](lastKeypressWasTab, value);
    });
};
Interface.prototype._wordLeft = _Interface.prototype[kWordLeft];
Interface.prototype._wordRight = _Interface.prototype[kWordRight];
Interface.prototype._deleteLeft = _Interface.prototype[kDeleteLeft];
Interface.prototype._deleteRight = _Interface.prototype[kDeleteRight];
Interface.prototype._deleteWordLeft = _Interface.prototype[kDeleteWordLeft];
Interface.prototype._deleteWordRight = _Interface.prototype[kDeleteWordRight];
Interface.prototype._deleteLineLeft = _Interface.prototype[kDeleteLineLeft];
Interface.prototype._deleteLineRight = _Interface.prototype[kDeleteLineRight];
Interface.prototype._line = _Interface.prototype[kLine];
Interface.prototype._historyNext = _Interface.prototype[kHistoryNext];
Interface.prototype._historyPrev = _Interface.prototype[kHistoryPrev];
Interface.prototype._getDisplayPos = _Interface.prototype[kGetDisplayPos];
Interface.prototype._getCursorPos = _Interface.prototype.getCursorPos;
Interface.prototype._moveCursor = _Interface.prototype[kMoveCursor];
Interface.prototype._ttyWrite = _Interface.prototype[kTtyWrite];
function _ttyWriteDumb(s, key) {
    if (key ||= kEmptyObject, key.name === "escape")
        return;
    if (this[kSawReturnAt] && key.name !== "enter")
        this[kSawReturnAt] = 0;
    if (key.ctrl) {
        if (key.name === "c") {
            if (this.listenerCount("SIGINT") > 0)
                this.emit("SIGINT");
            else
                this.close();
            return;
        }
        else if (key.name === "d") {
            this.close();
            return;
        }
    }
    switch (key.name) {
        case "return":
            this[kSawReturnAt] = DateNow(), this._line();
            break;
        case "enter":
            if (this[kSawReturnAt] === 0 || DateNow() - this[kSawReturnAt] > this.crlfDelay)
                this._line();
            this[kSawReturnAt] = 0;
            break;
        default:
            if (typeof s === "string" && s)
                this.line += s, this.cursor += s.length, this._writeToOutput(s);
    }
}
__node_module__.exports = {
    Interface,
    clearLine,
    clearScreenDown,
    createInterface,
    cursorTo,
    emitKeypressEvents,
    moveCursor
};
var promises;
Object.defineProperty(__node_module__.exports, "promises", {
    __proto__: null,
    configurable: !0,
    enumerable: !0,
    get() {
        return promises ??= intrinsics.getInternalField(intrinsics.internalModuleRegistry, 175) || intrinsics.createInternalModuleById(175);
    },
    set(value) {
        Object.defineProperty(__node_module__.exports, "promises", { value, writable: !0, enumerable: !0, configurable: !0 });
    }
});
Object.defineProperty(__node_module__.exports, Symbol.for("__BUN_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED__"), {
    __proto__: null,
    get() {
        return {
            CSI: (intrinsics.getInternalField(intrinsics.internalModuleRegistry, 56) || intrinsics.createInternalModuleById(56)).CSI,
            utils: {
                getStringWidth: (intrinsics.getInternalField(intrinsics.internalModuleRegistry, 125) || intrinsics.createInternalModuleById(125)).getStringWidth,
                stripVTControlCharacters: (intrinsics.getInternalField(intrinsics.internalModuleRegistry, 189) || intrinsics.createInternalModuleById(189)).stripVTControlCharacters
            }
        };
    }
});
Object.defineProperty(Interface.prototype.question[kCustomPromisifiedSymbol], "name", { value: "question" });
$ = __node_module__.exports;
return $;
})
