// Generated from Bun a7733435cf40429e3b35c36072769df2052b80f1, src/js/internal/shared.ts.
(function (intrinsics) {
"use strict";
var $, ObjectFreeze = Object.freeze;
class NotImplementedError extends Error {
    code;
    constructor(feature, issue, extra) {
        super(feature + " is not yet implemented in Bun." + (issue ? " Track the status & thumbs up the issue: https://github.com/oven-sh/bun/issues/" + issue : "") + (extra ? ". " + extra : ""));
        this.name = "NotImplementedError", this.code = "ERR_NOT_IMPLEMENTED", hideFromStack(NotImplementedError);
    }
    get ["constructor"]() {
        return Error;
    }
}
function throwNotImplemented(feature, issue, extra) {
    throw hideFromStack(throwNotImplemented), new NotImplementedError(feature, issue, extra);
}
function hideFromStack(...fns) {
    for (let fn of fns)
        Object.defineProperty(fn, "name", {
            value: "::bunternal::"
        });
}
var warned;
function warnNotImplementedOnce(feature, issue) {
    if (!warned)
        warned = new Set;
    if (warned.has(feature))
        return;
    warned.add(feature), console.warn(new NotImplementedError(feature, issue));
}
var util;
class ExceptionWithHostPort extends Error {
    errno;
    syscall;
    port;
    address;
    constructor(err, syscall, address, port, additional) {
        util ??= intrinsics.getInternalField(intrinsics.internalModuleRegistry, 189) || intrinsics.createInternalModuleById(189);
        let code = util.getSystemErrorName(err), details = "";
        if (port && port > 0)
            details = ` ${address}:${port}`;
        else if (address)
            details = ` ${address}`;
        if (additional)
            details += ` - Local (${additional})`;
        super(`${syscall} ${code}${details}`);
        if (this.errno = err, this.code = code, this.syscall = syscall, this.address = address, port)
            this.port = port;
    }
    get ["constructor"]() {
        return Error;
    }
}
class NodeAggregateError extends AggregateError {
    constructor(errors, message) {
        super(new (intrinsics.getInternalField(intrinsics.internalModuleRegistry, 42) || intrinsics.createInternalModuleById(42)).SafeArrayIterator(errors), message);
        this.code = errors[0]?.code;
    }
    get ["constructor"]() {
        return AggregateError;
    }
}
class ConnResetException extends Error {
    constructor(msg) {
        super(msg);
        this.code = "ECONNRESET";
    }
    get ["constructor"]() {
        return Error;
    }
}
class ErrnoException extends Error {
    errno;
    syscall;
    constructor(err, syscall, original) {
        util ??= intrinsics.getInternalField(intrinsics.internalModuleRegistry, 189) || intrinsics.createInternalModuleById(189);
        let code = util.getSystemErrorName(err), message = original ? `${syscall} ${code} ${original}` : `${syscall} ${code}`;
        super(message);
        this.errno = err, this.code = code, this.syscall = syscall;
    }
    get ["constructor"]() {
        return Error;
    }
}
function once(callback, { preserveReturnValue = !1 } = kEmptyObject) {
    let called = !1, returnValue;
    return function (...args) {
        if (called)
            return returnValue;
        called = !0;
        let fn = callback;
        callback = intrinsics.undefined;
        let result = intrinsics.uncurry(fn, "apply")(this, args);
        return returnValue = preserveReturnValue ? result : intrinsics.undefined, result;
    };
}
var kEmptyObject = ObjectFreeze(Object.create(null)), kInternalSendOptions = Object.create(null);
intrinsics.putByIdDirectPrivate(kInternalSendOptions, "internal", !0);
ObjectFreeze(kInternalSendOptions);
var reportUncaughtException = intrinsics.lazy(38);
function guardCallback(callback) {
    return function guarded(a, b, c) {
        try {
            switch (arguments.length) {
                case 0:
                    return callback();
                case 1:
                    return callback(a);
                case 2:
                    return callback(a, b);
                case 3:
                    return callback(a, b, c);
                default:
                    return intrinsics.uncurry(callback, "apply")(intrinsics.undefined, arguments);
            }
        }
        catch (e) {
            reportUncaughtException(e);
        }
    };
}
var nodeModulesRE = /[\\/]node_modules[\\/]/, ErrorCaptureStackTrace = Error.captureStackTrace;
function returnStackFrames(_err, frames) {
    return frames;
}
function isInsideNodeModules(frameLimit) {
    let prevLimit, prevPrepare, frames;
    try {
        prevLimit = Error.stackTraceLimit, prevPrepare = Error.prepareStackTrace, Error.stackTraceLimit = frameLimit, Error.prepareStackTrace = returnStackFrames;
        let target = {};
        ErrorCaptureStackTrace(target, isInsideNodeModules), frames = target.stack;
    }
    catch { }
    finally {
        try {
            Error.stackTraceLimit = prevLimit, Error.prepareStackTrace = prevPrepare;
        }
        catch { }
    }
    if (!intrinsics.isJSArray(frames))
        return !1;
    try {
        for (let frame of frames) {
            let filename = frame.getFileName();
            if (!filename || filename.startsWith("node:") || filename.startsWith("internal:") || filename === "native")
                continue;
            return nodeModulesRE.test(filename);
        }
    }
    catch { }
    return !1;
}
function resistStopPropagation(options) {
    return options[intrinsics.privateName("kResistStopPropagation")] = !0, options;
}
function getLazy(initializer) {
    let value, initialized = !1;
    return function () {
        if (initialized)
            return value;
        return value = initializer(), initialized = !0, value;
    };
}
var observerCounts = new Map, kObservers = new Set, kNodeEntryTypes = new Set(["net", "dns", "http", "http2", "function", "quic"]);
function hasObserver(type) {
    return (observerCounts.get(type) ?? 0) > 0;
}
function enqueueNodeEntry(entry) {
    for (let observer of kObservers)
        observer.bufferEntry(entry);
}
class PerformanceNodeEntry {
    name;
    entryType;
    startTime;
    duration;
    detail;
    constructor(name, entryType, startTime, duration, detail) {
        this.name = name, this.entryType = entryType, this.startTime = startTime, this.duration = duration, this.detail = detail;
    }
    toJSON() {
        return {
            name: this.name,
            entryType: this.entryType,
            startTime: this.startTime,
            duration: this.duration,
            detail: this.detail
        };
    }
}
function startPerf(target, key, context) {
    context.startTime = performance.now(), target[key] = context;
}
function stopPerf(target, key, context) {
    let ctx = target[key];
    if (!ctx)
        return;
    target[key] = intrinsics.undefined;
    let startTime = ctx.startTime, detail = ctx.detail !== intrinsics.undefined || context?.detail !== intrinsics.undefined ? { ...ctx.detail, ...context?.detail } : intrinsics.undefined;
    enqueueNodeEntry(new PerformanceNodeEntry(ctx.name, ctx.type, startTime, performance.now() - startTime, detail));
}
var isFrameOfStoppedModuleGraph = intrinsics.lazy(39);
function isStoppedModuleGraphRunning() {
    return isFrameOfStoppedModuleGraph((intrinsics.getInternalField(intrinsics.internalModuleRegistry, 9) || intrinsics.createInternalModuleById(9)).current());
}
class NodeEntryObserver {
    callback;
    owner;
    types = new Set;
    buffer = [];
    scheduled = !1;
    frame;
    constructor(callback, owner) {
        this.callback = callback, this.owner = owner, this.frame = (intrinsics.getInternalField(intrinsics.internalModuleRegistry, 9) || intrinsics.createInternalModuleById(9)).currentGraphFrame();
    }
    observe(types) {
        for (let type of this.types)
            observerCounts.set(type, (observerCounts.get(type) ?? 1) - 1);
        this.types = new Set(types);
        for (let type of this.types)
            observerCounts.set(type, (observerCounts.get(type) ?? 0) + 1);
        kObservers.add(this);
    }
    disconnect() {
        for (let type of this.types)
            observerCounts.set(type, (observerCounts.get(type) ?? 1) - 1);
        this.types.clear(), this.buffer = [], kObservers.delete(this);
    }
    bufferEntry(entry) {
        if (!this.types.has(entry.entryType))
            return;
        if (isFrameOfStoppedModuleGraph(this.frame)) {
            this.disconnect();
            return;
        }
        if (this.buffer.push(entry), !this.scheduled) {
            this.scheduled = !0;
            let deliver = () => {
                this.scheduled = !1;
                let entries = this.buffer;
                if (entries.length === 0)
                    return;
                this.buffer = [], intrinsics.uncurry(this.callback, "call")(intrinsics.undefined, makeNodeEntryList(entries), this.owner);
            }, AsyncContextFrame = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 9) || intrinsics.createInternalModuleById(9);
            if (this.frame === intrinsics.undefined && AsyncContextFrame.currentGraph() === intrinsics.undefined)
                setImmediate(deliver);
            else
                AsyncContextFrame.run(this.frame, setImmediate, intrinsics.undefined, deliver);
        }
    }
}
function makeNodeEntryList(entries) {
    let sorted = entries.slice().sort((a, b) => a.startTime - b.startTime);
    return {
        getEntries() {
            return sorted.slice();
        },
        getEntriesByType(type) {
            return sorted.filter((entry) => entry.entryType === type);
        },
        getEntriesByName(name, type) {
            return sorted.filter((entry) => entry.name === name && (type === intrinsics.undefined || entry.entryType === type));
        }
    };
}
var kInternalAssertionSuffix = `
This is caused by either a bug in Node.js or incorrect usage of Node.js internals.
Please open an issue with this stack trace at https://github.com/nodejs/node/issues
`;
$ = {
    isStoppedModuleGraphRunning,
    kInternalAssertionSuffix,
    throwNotImplemented,
    hideFromStack,
    warnNotImplementedOnce,
    ExceptionWithHostPort,
    NodeAggregateError,
    ConnResetException,
    ErrnoException,
    once,
    getLazy,
    guardCallback,
    isInsideNodeModules,
    resistStopPropagation,
    hasObserver,
    startPerf,
    stopPerf,
    enqueueNodeEntry,
    kNodeEntryTypes,
    NodeEntryObserver,
    PerformanceNodeEntry,
    kHandle: Symbol("kHandle"),
    kClusterOwner: Symbol("kClusterOwner"),
    kAutoDestroyed: Symbol("kAutoDestroyed"),
    kWeakHandler: Symbol("kWeak"),
    kCustomPromisifyArgsSymbol: Symbol("customPromisifyArgs"),
    kEmptyObject,
    kInternalSendOptions
};
return $;
})
