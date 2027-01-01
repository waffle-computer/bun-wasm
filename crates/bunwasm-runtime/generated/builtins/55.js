// Generated from Bun a7733435cf40429e3b35c36072769df2052b80f1, src/js/internal/readline/promises.js.
(function (intrinsics) {
"use strict";
var $, primordials = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 66) || intrinsics.createInternalModuleById(66), __node_module__ = { exports: {} }, { ArrayPrototypeJoin, ArrayPrototypePush, Promise: Promise2 } = primordials, { CSI } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 56) || intrinsics.createInternalModuleById(56), { validateBoolean, validateInteger } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 127) || intrinsics.createInternalModuleById(127), { codes: { ERR_INVALID_ARG_TYPE } } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 64) || intrinsics.createInternalModuleById(64), isWritable = (stream) => typeof stream?.write === "function", { kClearToLineBeginning, kClearToLineEnd, kClearLine, kClearScreenDown } = CSI;
class Readline {
    #autoCommit = !1;
    #stream;
    #todo = [];
    constructor(stream, options = intrinsics.undefined) {
        if (!isWritable(stream))
            throw new ERR_INVALID_ARG_TYPE("stream", "Writable", stream);
        if (this.#stream = stream, options?.autoCommit != null)
            validateBoolean(options.autoCommit, "options.autoCommit"), this.#autoCommit = options.autoCommit;
    }
    cursorTo(x, y = intrinsics.undefined) {
        if (validateInteger(x, "x"), y != null)
            validateInteger(y, "y");
        let data = y == null ? CSI `${x + 1}G` : CSI `${y + 1};${x + 1}H`;
        if (this.#autoCommit)
            process.nextTick(() => this.#stream.write(data));
        else
            ArrayPrototypePush(this.#todo, data);
        return this;
    }
    moveCursor(dx, dy) {
        if (dx || dy) {
            validateInteger(dx, "dx"), validateInteger(dy, "dy");
            let data = "";
            if (dx < 0)
                data += CSI `${-dx}D`;
            else if (dx > 0)
                data += CSI `${dx}C`;
            if (dy < 0)
                data += CSI `${-dy}A`;
            else if (dy > 0)
                data += CSI `${dy}B`;
            if (this.#autoCommit)
                process.nextTick(() => this.#stream.write(data));
            else
                ArrayPrototypePush(this.#todo, data);
        }
        return this;
    }
    clearLine(dir) {
        validateInteger(dir, "dir", -1, 1);
        let data = dir < 0 ? kClearToLineBeginning : dir > 0 ? kClearToLineEnd : kClearLine;
        if (this.#autoCommit)
            process.nextTick(() => this.#stream.write(data));
        else
            ArrayPrototypePush(this.#todo, data);
        return this;
    }
    clearScreenDown() {
        if (this.#autoCommit)
            process.nextTick(() => this.#stream.write(kClearScreenDown));
        else
            ArrayPrototypePush(this.#todo, kClearScreenDown);
        return this;
    }
    commit() {
        return new Promise2((resolve) => {
            this.#stream.write(ArrayPrototypeJoin(this.#todo, ""), resolve), this.#todo = [];
        });
    }
    rollback() {
        return this.#todo = [], this;
    }
}
__node_module__.exports = {
    Readline
};
$ = __node_module__.exports;
return $;
})
