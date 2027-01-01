// Generated from Bun a7733435cf40429e3b35c36072769df2052b80f1, src/js/node/tty.ts.
(function (intrinsics) {
"use strict";
var $, { setRawMode: ttySetMode, isatty, getWindowSize: _getWindowSize, rawModeStateSize } = intrinsics.lazy(149), { validateInteger } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 127) || intrinsics.createInternalModuleById(127), fs = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 29) || intrinsics.createInternalModuleById(29), kRawModeState = Symbol("rawModeState");
function ReadStream(fd) {
    if (!(this instanceof ReadStream))
        return new ReadStream(fd);
    intrinsics.uncurry(fs.ReadStream, "apply")(this, ["", { fd }]), this.isRaw = !1, this.isTTY = isatty(fd);
}
intrinsics.toClass(ReadStream, "ReadStream", fs.ReadStream);
intrinsics.definePrototypeGetter(ReadStream, {
    get() {
        let Prototype = Object.create(fs.ReadStream.prototype);
        return Prototype.ref = function () {
            let source = this[intrinsics.privateName("bunNativePtr")];
            if (source?.updateRef)
                source.updateRef(!0);
            return this;
        }, Prototype.unref = function () {
            let source = this[intrinsics.privateName("bunNativePtr")];
            if (source?.updateRef)
                source.updateRef(!1);
            return this;
        }, Prototype.setRawMode = function (flag) {
            flag = !!flag;
            {
                let state = this[kRawModeState] ??= new intrinsics.Uint8Array(rawModeStateSize), err = ttySetMode(this.fd, flag, state);
                if (err)
                    return this.emit("error", Error("setRawMode failed with errno: " + err)), this;
            }
            return this.isRaw = flag, this;
        }, Object.defineProperty(ReadStream, "prototype", { value: Prototype }), Prototype;
    },
    enumerable: !0,
    configurable: !0
});
function WriteStream(fd) {
    if (!(this instanceof WriteStream))
        return new WriteStream(fd);
    let stream = intrinsics.uncurry(fs.WriteStream, "call")(this, null, { fd, [intrinsics.privateName("fastPath")]: !0, autoClose: !1 });
    if (stream.columns = intrinsics.undefined, stream.rows = intrinsics.undefined, stream.isTTY = isatty(stream.fd), stream.isTTY) {
        let windowSizeArray = [0, 0];
        if (_getWindowSize(fd, windowSizeArray) === !0)
            stream.columns = windowSizeArray[0], stream.rows = windowSizeArray[1];
    }
    return stream;
}
intrinsics.definePrototypeGetter(WriteStream, {
    get() {
        let Real = fs.WriteStream.prototype;
        return Object.defineProperty(WriteStream, "prototype", { value: Real }), WriteStream.prototype._refreshSize = function () {
            let oldCols = this.columns, oldRows = this.rows, windowSizeArray = [0, 0];
            if (_getWindowSize(this.fd, windowSizeArray) === !0) {
                if (oldCols !== windowSizeArray[0] || oldRows !== windowSizeArray[1])
                    this.columns = windowSizeArray[0], this.rows = windowSizeArray[1], this.emit("resize");
            }
        }, WriteStream.prototype.clearLine = function (dir, cb) {
            return (intrinsics.getInternalField(intrinsics.internalModuleRegistry, 174) || intrinsics.createInternalModuleById(174)).clearLine(this, dir, cb);
        }, WriteStream.prototype.clearScreenDown = function (cb) {
            return (intrinsics.getInternalField(intrinsics.internalModuleRegistry, 174) || intrinsics.createInternalModuleById(174)).clearScreenDown(this, cb);
        }, WriteStream.prototype.cursorTo = function (x, y, cb) {
            return (intrinsics.getInternalField(intrinsics.internalModuleRegistry, 174) || intrinsics.createInternalModuleById(174)).cursorTo(this, x, y, cb);
        }, WriteStream.prototype.getColorDepth = function (env = process.env) {
            return (intrinsics.getInternalField(intrinsics.internalModuleRegistry, 119) || intrinsics.createInternalModuleById(119)).getColorDepth(env);
        }, WriteStream.prototype.getWindowSize = function () {
            return [this.columns, this.rows];
        }, WriteStream.prototype.hasColors = function (count, env) {
            if (env === intrinsics.undefined && (count === intrinsics.undefined || typeof count === "object" && count !== null))
                env = count, count = 16;
            else
                validateInteger(count, "count", 2);
            return count <= 2 ** this.getColorDepth(env);
        }, WriteStream.prototype.moveCursor = function (dx, dy, cb) {
            return (intrinsics.getInternalField(intrinsics.internalModuleRegistry, 174) || intrinsics.createInternalModuleById(174)).moveCursor(this, dx, dy, cb);
        }, WriteStream.prototype[Symbol.asyncIterator] = function () {
            return async function* () { }();
        }, Real;
    },
    enumerable: !0,
    configurable: !0
});
$ = { ReadStream, WriteStream, isatty };
return $;
})
