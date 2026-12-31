// Generated from Bun a7733435cf40429e3b35c36072769df2052b80f1, src/js/node/perf_hooks.ts.
(function (intrinsics) {
"use strict";
var $, { kNodeEntryTypes, NodeEntryObserver, enqueueNodeEntry, hasObserver, PerformanceNodeEntry, kEmptyObject } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 71) || intrinsics.createInternalModuleById(71), { validateFunction, validateObject } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 127) || intrinsics.createInternalModuleById(127), cppCreateHistogram = intrinsics.lazy(134), { Performance, PerformanceEntry, PerformanceMark, PerformanceMeasure, PerformanceObserver: NodePerformanceObserver, PerformanceObserverEntryList } = globalThis;
if (PerformanceEntry)
    Object.setPrototypeOf(PerformanceNodeEntry.prototype, PerformanceEntry.prototype), Object.setPrototypeOf(PerformanceNodeEntry, PerformanceEntry);
var constants = {
    NODE_PERFORMANCE_ENTRY_TYPE_DNS: 4,
    NODE_PERFORMANCE_ENTRY_TYPE_GC: 0,
    NODE_PERFORMANCE_ENTRY_TYPE_HTTP: 1,
    NODE_PERFORMANCE_ENTRY_TYPE_HTTP2: 2,
    NODE_PERFORMANCE_ENTRY_TYPE_NET: 3,
    NODE_PERFORMANCE_GC_FLAGS_ALL_AVAILABLE_GARBAGE: 16,
    NODE_PERFORMANCE_GC_FLAGS_ALL_EXTERNAL_MEMORY: 32,
    NODE_PERFORMANCE_GC_FLAGS_CONSTRUCT_RETAINED: 2,
    NODE_PERFORMANCE_GC_FLAGS_FORCED: 4,
    NODE_PERFORMANCE_GC_FLAGS_NO: 0,
    NODE_PERFORMANCE_GC_FLAGS_SCHEDULE_IDLE: 64,
    NODE_PERFORMANCE_GC_FLAGS_SYNCHRONOUS_PHANTOM_PROCESSING: 8,
    NODE_PERFORMANCE_GC_INCREMENTAL: 8,
    NODE_PERFORMANCE_GC_MAJOR: 4,
    NODE_PERFORMANCE_GC_MINOR: 1,
    NODE_PERFORMANCE_GC_WEAKCB: 16,
    NODE_PERFORMANCE_MILESTONE_BOOTSTRAP_COMPLETE: 7,
    NODE_PERFORMANCE_MILESTONE_ENVIRONMENT: 2,
    NODE_PERFORMANCE_MILESTONE_LOOP_EXIT: 6,
    NODE_PERFORMANCE_MILESTONE_LOOP_START: 5,
    NODE_PERFORMANCE_MILESTONE_NODE_START: 3,
    NODE_PERFORMANCE_MILESTONE_TIME_ORIGIN_TIMESTAMP: 0,
    NODE_PERFORMANCE_MILESTONE_TIME_ORIGIN: 1,
    NODE_PERFORMANCE_MILESTONE_V8_START: 4
};
class PerformanceNodeTiming {
    bootstrapComplete = 0;
    environment = 0;
    idleTime = 0;
    loopExit = 0;
    loopStart = 0;
    nodeStart = 0;
    v8Start = 0;
    get name() {
        return "node";
    }
    get entryType() {
        return "node";
    }
    get startTime() {
        return this.nodeStart;
    }
    get duration() {
        return performance.now();
    }
    toJSON() {
        return {
            name: this.name,
            entryType: this.entryType,
            startTime: this.startTime,
            duration: this.duration,
            bootstrapComplete: this.bootstrapComplete,
            environment: this.environment,
            idleTime: this.idleTime,
            loopExit: this.loopExit,
            loopStart: this.loopStart,
            nodeStart: this.nodeStart,
            v8Start: this.v8Start
        };
    }
}
if (PerformanceEntry)
    Object.setPrototypeOf(PerformanceNodeTiming.prototype, PerformanceEntry.prototype), Object.setPrototypeOf(PerformanceNodeTiming, PerformanceEntry);
function createPerformanceNodeTiming() {
    let object = Object.create(PerformanceNodeTiming.prototype);
    return object.bootstrapComplete = object.environment = object.nodeStart = object.v8Start = performance.timeOrigin, object.loopStart = object.idleTime = 1, object.loopExit = -1, object;
}
function eventLoopUtilization(_utilization1, _utilization2) {
    return {
        idle: 0,
        active: 0,
        utilization: 0
    };
}
var { PerformanceResourceTiming } = globalThis, kNodeObserver = Symbol("kNodeObserver"), kObserverCallback = Symbol("kObserverCallback");
class PerformanceObserverForNodeTypes extends NodePerformanceObserver {
    constructor(callback) {
        super(callback);
        this[kObserverCallback] = callback;
    }
    static get supportedEntryTypes() {
        return [...new Set([...NodePerformanceObserver.supportedEntryTypes ?? [], ...kNodeEntryTypes])].sort();
    }
    observe(options) {
        let requested, isTypeMode = !1;
        if (options != null && typeof options === "object") {
            let entryTypes = options.entryTypes, type;
            if (entryTypes !== intrinsics.undefined && intrinsics.Array.isArray(entryTypes))
                requested = entryTypes;
            else if ((type = options.type) !== intrinsics.undefined)
                requested = [type], isTypeMode = !0;
        }
        if (requested) {
            let nodeTypes = requested.filter((type) => kNodeEntryTypes.has(type)), registration = this[kNodeObserver];
            if (nodeTypes.length > 0 && !registration)
                registration = this[kNodeObserver] = new NodeEntryObserver(this[kObserverCallback], this);
            if (registration)
                if (isTypeMode)
                    registration.observe([...registration.types, ...nodeTypes]);
                else
                    registration.observe(nodeTypes);
            if (nodeTypes.length > 0) {
                let webTypes = requested.filter((type) => !kNodeEntryTypes.has(type));
                if (webTypes.length === 0) {
                    if (!isTypeMode)
                        try {
                            super.disconnect();
                        }
                        catch { }
                    return;
                }
                return super.observe({ ...options, entryTypes: webTypes });
            }
        }
        return super.observe(options);
    }
    disconnect() {
        return this[kNodeObserver]?.disconnect(), this[kNodeObserver] = intrinsics.undefined, super.disconnect();
    }
}
Object.defineProperty(PerformanceObserverForNodeTypes, "name", {
    value: "PerformanceObserver",
    configurable: !0
});
function timerify(fn, options = kEmptyObject) {
    validateFunction(fn, "fn"), validateObject(options, "options");
    let { histogram } = options;
    if (histogram !== intrinsics.undefined && (histogram === null || typeof histogram !== "object" || typeof histogram.record !== "function"))
        throw intrinsics.makeErrorWithCode(112, "options.histogram", "RecordableHistogram", histogram);
    function timerified(...args) {
        let isConstructorCall = new.target !== intrinsics.undefined, start = performance.now(), result = isConstructorCall ? Reflect.construct(fn, args, fn) : intrinsics.uncurry(fn, "apply")(this, args);
        if (!isConstructorCall && typeof result?.finally === "function")
            return result.finally(() => {
                processTimerifyComplete(fn.name, start, args, histogram);
            });
        return processTimerifyComplete(fn.name, start, args, histogram), result;
    }
    return Object.defineProperties(timerified, {
        length: {
            __proto__: null,
            configurable: !1,
            enumerable: !0,
            value: fn.length
        },
        name: {
            __proto__: null,
            configurable: !1,
            enumerable: !0,
            value: `timerified ${fn.name}`
        }
    }), timerified;
}
function processTimerifyComplete(name, start, args, histogram) {
    let duration = performance.now() - start;
    if (histogram !== intrinsics.undefined)
        histogram.record(Math.ceil(duration * 1e6));
    if (hasObserver("function")) {
        let entry = new PerformanceNodeEntry(name, "function", start, duration, args);
        for (let n = 0; n < args.length; n++)
            entry[n] = args[n];
        enqueueNodeEntry(entry);
    }
}
var nodeTiming = createPerformanceNodeTiming();
if (Performance)
    Object.defineProperties(Performance.prototype, {
        nodeTiming: {
            __proto__: null,
            configurable: !0,
            enumerable: !1,
            writable: !0,
            value: nodeTiming
        },
        timerify: {
            __proto__: null,
            configurable: !0,
            enumerable: !1,
            writable: !0,
            value: timerify
        },
        eventLoopUtilization: {
            __proto__: null,
            configurable: !0,
            enumerable: !1,
            writable: !0,
            value: eventLoopUtilization
        }
    });
$ = {
    timerify,
    performance,
    constants,
    Performance,
    PerformanceEntry,
    PerformanceMark,
    PerformanceMeasure,
    PerformanceObserver: PerformanceObserverForNodeTypes,
    PerformanceObserverEntryList,
    PerformanceNodeTiming,
    eventLoopUtilization,
    monitorEventLoopDelay: function monitorEventLoopDelay(options) {
        return (intrinsics.getInternalField(intrinsics.internalModuleRegistry, 41) || intrinsics.createInternalModuleById(41))(options);
    },
    createHistogram: function createHistogram(options = kEmptyObject) {
        validateObject(options, "options");
        let lowest = 1, highest = Number.MAX_SAFE_INTEGER, figures = 3, lowestOpt = options.lowest;
        if (lowestOpt !== intrinsics.undefined)
            if (typeof lowestOpt === "bigint")
                lowest = Number(lowestOpt);
            else if (typeof lowestOpt === "number")
                lowest = lowestOpt;
            else
                throw intrinsics.makeErrorWithCode(112, "options.lowest", ["number", "bigint"], lowestOpt);
        let highestOpt = options.highest;
        if (highestOpt !== intrinsics.undefined)
            if (typeof highestOpt === "bigint")
                highest = Number(highestOpt);
            else if (typeof highestOpt === "number")
                highest = highestOpt;
            else
                throw intrinsics.makeErrorWithCode(112, "options.highest", ["number", "bigint"], highestOpt);
        let figuresOpt = options.figures;
        if (figuresOpt !== intrinsics.undefined) {
            if (typeof figuresOpt !== "number")
                throw intrinsics.makeErrorWithCode(112, "options.figures", "number", figuresOpt);
            if (figuresOpt < 1 || figuresOpt > 5)
                throw intrinsics.makeErrorWithCode(149, "options.figures", ">= 1 && <= 5", figuresOpt);
            figures = figuresOpt;
        }
        if (lowest < 1)
            throw intrinsics.makeErrorWithCode(149, "options.lowest", ">= 1 && <= 9007199254740991", lowest);
        if (highest < 2 * lowest)
            throw intrinsics.makeErrorWithCode(149, "options.highest", `>= ${2 * lowest} && <= 9007199254740991`, highest);
        return cppCreateHistogram(lowest, highest, figures);
    },
    PerformanceResourceTiming
};
return $;
})
