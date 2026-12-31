// Generated from Bun a7733435cf40429e3b35c36072769df2052b80f1, src/js/node/v8.ts.
(function (intrinsics) {
"use strict";
var $, { hideFromStack, throwNotImplemented } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 71) || intrinsics.createInternalModuleById(71), { validateString, validateOneOf } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 127) || intrinsics.createInternalModuleById(127), { isDataView, isAnyArrayBuffer } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 208) || intrinsics.createInternalModuleById(208), jsc = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 203) || intrinsics.createInternalModuleById(203), { isStringOneByteRepresentation, startGCProfiler, stopGCProfiler, discardGCProfiler } = intrinsics.lazy(155), DateNow = Date.now, FunctionPrototypeCall = Function.prototype.call, uncurryThis = (func) => FunctionPrototypeCall.bind(func), ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor, Uint8ArrayCtor = intrinsics.Uint8Array, BufferAllocUnsafe = intrinsics.Buffer.allocUnsafe, TypedArrayProto = Object.getPrototypeOf(Uint8ArrayCtor.prototype), TypedArrayPrototypeGetBuffer = uncurryThis(ObjectGetOwnPropertyDescriptor(TypedArrayProto, "buffer").get), TypedArrayPrototypeGetByteOffset = uncurryThis(ObjectGetOwnPropertyDescriptor(TypedArrayProto, "byteOffset").get), TypedArrayPrototypeGetByteLength = uncurryThis(ObjectGetOwnPropertyDescriptor(TypedArrayProto, "byteLength").get), TypedArrayPrototypeSet = uncurryThis(TypedArrayProto.set), DataViewPrototypeGetBuffer = uncurryThis(ObjectGetOwnPropertyDescriptor(DataView.prototype, "buffer").get), DataViewPrototypeGetByteOffset = uncurryThis(ObjectGetOwnPropertyDescriptor(DataView.prototype, "byteOffset").get), DataViewPrototypeGetByteLength = uncurryThis(ObjectGetOwnPropertyDescriptor(DataView.prototype, "byteLength").get), Uint8ArrayPrototypeSubarray = uncurryThis(Uint8ArrayCtor.prototype.subarray);
function notimpl(message) {
    throwNotImplemented("node:v8 " + message);
}
class Deserializer {
    constructor() {
        notimpl("Deserializer");
    }
}
class Serializer {
    constructor() {
        notimpl("Serializer");
    }
}
class DefaultDeserializer extends Deserializer {
}
class DefaultSerializer extends Serializer {
}
function gcHeapSnapshot(used, capacity, external) {
    let available = capacity > used ? capacity - used : 0;
    return {
        heapStatistics: {
            totalHeapSize: capacity,
            totalHeapSizeExecutable: 0,
            totalPhysicalSize: capacity,
            totalAvailableSize: available,
            usedHeapSize: used,
            heapSizeLimit: 0,
            mallocedMemory: 0,
            peakMallocedMemory: 0,
            externalMemory: external,
            totalGlobalHandlesSize: 0,
            usedGlobalHandlesSize: 0
        },
        heapSpaceStatistics: [
            {
                spaceName: "heap",
                spaceSize: capacity,
                spaceUsedSize: used,
                spaceAvailableSize: available,
                physicalSpaceSize: capacity
            }
        ]
    };
}
var kGCProfilerSession = Symbol("kGCProfilerSession"), kGCProfilerStartTime = Symbol("kGCProfilerStartTime"), gcProfilerRegistry;
class GCProfiler {
    constructor() {
        this[kGCProfilerSession] = null, this[kGCProfilerStartTime] = 0;
    }
    start() {
        if (this[kGCProfilerSession] !== null)
            return;
        this[kGCProfilerStartTime] = DateNow();
        let id = startGCProfiler();
        this[kGCProfilerSession] = id, (gcProfilerRegistry ??= new FinalizationRegistry(discardGCProfiler)).register(this, id, this);
    }
    stop() {
        let session = this[kGCProfilerSession];
        if (session === null)
            return intrinsics.undefined;
        this[kGCProfilerSession] = null, gcProfilerRegistry.unregister(this);
        let events = stopGCProfiler(session), statistics = [];
        for (let i = 0; i < events.length; i++) {
            let event = events[i];
            intrinsics.arrayPush(statistics, {
                gcType: event.isFullCollection ? "MarkSweepCompact" : "Scavenge",
                cost: event.cost,
                beforeGC: gcHeapSnapshot(event.usedBefore, event.capacityBefore, event.externalBefore),
                afterGC: gcHeapSnapshot(event.usedAfter, event.capacityAfter, event.externalAfter)
            });
        }
        return {
            version: 1,
            startTime: this[kGCProfilerStartTime],
            endTime: DateNow(),
            statistics
        };
    }
    [Symbol.dispose]() {
        this.stop();
    }
}
var versionTagFlags = "", versionTag;
function cachedDataVersionTag() {
    return versionTag ??= Bun.hash.crc32(`bun ${Bun.version}-${Bun.revision}${versionTagFlags}`), versionTag;
}
var HeapSnapshotReadable_;
function getHeapSnapshot() {
    if (!HeapSnapshotReadable_) {
        let Readable = (intrinsics.getInternalField(intrinsics.internalModuleRegistry, 180) || intrinsics.createInternalModuleById(180)).Readable;
        class HeapSnapshotReadable extends Readable {
            constructor() {
                super();
                this.push(Bun.generateHeapSnapshot("v8")), this.push(null);
            }
        }
        HeapSnapshotReadable_ = HeapSnapshotReadable;
    }
    return new HeapSnapshotReadable_;
}
var totalmem_ = -1;
function totalmem() {
    if (totalmem_ === -1)
        totalmem_ = (intrinsics.getInternalField(intrinsics.internalModuleRegistry, 166) || intrinsics.createInternalModuleById(166)).totalmem();
    return totalmem_;
}
function getHeapStatistics() {
    let stats = jsc.heapStats(), memory = jsc.memoryUsage();
    return {
        total_heap_size: stats.heapSize,
        total_heap_size_executable: stats.heapSize >> 1,
        total_physical_size: memory.peak,
        total_available_size: totalmem() - stats.heapSize,
        used_heap_size: stats.heapSize,
        total_allocated_bytes: stats.heapCapacity,
        heap_size_limit: Math.min(memory.peak * 10, totalmem()),
        malloced_memory: stats.heapSize,
        peak_malloced_memory: memory.peak,
        does_zap_garbage: 0,
        number_of_native_contexts: stats.globalObjectCount,
        number_of_detached_contexts: 0,
        total_global_handles_size: 8192,
        used_global_handles_size: 2208,
        external_memory: stats.extraMemorySize
    };
}
var kHeapSpaces = [
    "read_only_space",
    "new_space",
    "old_space",
    "code_space",
    "shared_space",
    "trusted_space",
    "new_large_object_space",
    "large_object_space",
    "code_large_object_space",
    "shared_large_object_space",
    "shared_trusted_space",
    "shared_trusted_large_object_space",
    "trusted_large_object_space"
];
function getHeapSpaceStatistics() {
    let stats = jsc.heapStats(), spaces = [];
    for (let i = 0; i < kHeapSpaces.length; i++) {
        let space_name = kHeapSpaces[i], isHeap = space_name === "old_space", used = isHeap ? stats.heapSize : 0, size = isHeap ? stats.heapCapacity : 0;
        intrinsics.arrayPush(spaces, {
            space_name,
            space_size: size,
            space_used_size: used,
            space_available_size: size > used ? size - used : 0,
            physical_space_size: size
        });
    }
    return spaces;
}
function getHeapCodeStatistics() {
    return {
        code_and_metadata_size: 0,
        bytecode_and_metadata_size: 0,
        external_script_source_size: 0,
        cpu_profiler_metadata_size: 0
    };
}
function setFlagsFromString(flags) {
    validateString(flags, "flags"), versionTagFlags += ` ${flags}`, versionTag = intrinsics.undefined;
}
function getCppHeapStatistics(type = "detailed") {
    return validateOneOf(type, "type", ["brief", "detailed"]), {
        committed_size_bytes: 0,
        resident_size_bytes: 0,
        used_size_bytes: 0,
        space_statistics: [],
        type_names: [],
        detail_level: type
    };
}
var kBufferEnvelopeMagic = [255, 66, 85, 78, 1];
function hasBufferEnvelopeMagic(view) {
    if (TypedArrayPrototypeGetByteLength(view) < kBufferEnvelopeMagic.length)
        return !1;
    for (let i = 0; i < kBufferEnvelopeMagic.length; i++)
        if (view[i] !== kBufferEnvelopeMagic[i])
            return !1;
    return !0;
}
function deserialize(value) {
    let view;
    if (intrinsics.isTypedArrayView(value))
        view = new Uint8ArrayCtor(TypedArrayPrototypeGetBuffer(value), TypedArrayPrototypeGetByteOffset(value), TypedArrayPrototypeGetByteLength(value));
    else if (isDataView(value))
        view = new Uint8ArrayCtor(DataViewPrototypeGetBuffer(value), DataViewPrototypeGetByteOffset(value), DataViewPrototypeGetByteLength(value));
    else if (isAnyArrayBuffer(value))
        view = new Uint8ArrayCtor(value);
    else
        return jsc.deserialize(value);
    if (hasBufferEnvelopeMagic(view)) {
        let envelope = jsc.deserialize(Uint8ArrayPrototypeSubarray(view, kBufferEnvelopeMagic.length));
        return (intrinsics.getInternalField(intrinsics.internalModuleRegistry, 69) || intrinsics.createInternalModuleById(69)).restoreBuffers(envelope);
    }
    return jsc.deserialize(value);
}
function takeCoverage() {
    notimpl("takeCoverage");
}
function stopCoverage() {
    notimpl("stopCoverage");
}
function serialize(arg1) {
    let tagged = (intrinsics.getInternalField(intrinsics.internalModuleRegistry, 69) || intrinsics.createInternalModuleById(69)).tagBuffers(arg1);
    if (tagged === null)
        return jsc.serialize(arg1, { binaryType: "nodebuffer" });
    let payload = jsc.serialize(tagged, { binaryType: "nodebuffer" }), framed = BufferAllocUnsafe(kBufferEnvelopeMagic.length + TypedArrayPrototypeGetByteLength(payload));
    for (let i = 0; i < kBufferEnvelopeMagic.length; i++)
        framed[i] = kBufferEnvelopeMagic[i];
    return TypedArrayPrototypeSet(framed, payload, kBufferEnvelopeMagic.length), framed;
}
function getDefaultHeapSnapshotPath() {
    let date = new Date, thread_id = (intrinsics.getInternalField(intrinsics.internalModuleRegistry, 193) || intrinsics.createInternalModuleById(193)).threadId, yyyy = date.getFullYear(), mm = date.getMonth().toString().padStart(2, "0"), dd = date.getDate().toString().padStart(2, "0"), hh = date.getHours().toString().padStart(2, "0"), MM = date.getMinutes().toString().padStart(2, "0"), ss = date.getSeconds().toString().padStart(2, "0");
    return `Heap-${yyyy}${mm}${dd}-${hh}${MM}${ss}-${process.pid}-${thread_id}.heapsnapshot`;
}
var fs;
function writeHeapSnapshot(path, _options) {
    if (path !== intrinsics.undefined) {
        if (typeof path !== "string")
            throw intrinsics.makeErrorWithCode(112, "path", "string", path);
        if (!path)
            throw intrinsics.makeErrorWithCode(113, "path", path, "must be a non-empty string");
    }
    else
        path = getDefaultHeapSnapshotPath();
    if (!fs)
        fs = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 159) || intrinsics.createInternalModuleById(159);
    return fs.writeFileSync(path, Bun.generateHeapSnapshot("v8"), "utf-8"), path;
}
function setHeapSnapshotNearHeapLimit() {
    notimpl("setHeapSnapshotNearHeapLimit");
}
function throwNotBuildingSnapshot() {
    throw intrinsics.makeErrorWithCode(334, "Operation cannot be invoked when not building startup snapshot");
}
var promiseHooks = {
    createHook: () => {
        notimpl("createHook");
    },
    onInit: () => {
        notimpl("onInit");
    },
    onBefore: () => {
        notimpl("onBefore");
    },
    onAfter: () => {
        notimpl("onAfter");
    },
    onSettled: () => {
        notimpl("onSettled");
    }
}, startupSnapshot = {
    addDeserializeCallback: throwNotBuildingSnapshot,
    addSerializeCallback: throwNotBuildingSnapshot,
    setDeserializeMainFunction: throwNotBuildingSnapshot,
    isBuildingSnapshot: () => !1
};
$ = {
    cachedDataVersionTag,
    GCProfiler,
    isStringOneByteRepresentation,
    getHeapSnapshot,
    getHeapStatistics,
    getHeapSpaceStatistics,
    getHeapCodeStatistics,
    getCppHeapStatistics,
    setFlagsFromString,
    deserialize,
    takeCoverage,
    stopCoverage,
    serialize,
    writeHeapSnapshot,
    setHeapSnapshotNearHeapLimit,
    promiseHooks,
    startupSnapshot,
    Deserializer,
    Serializer,
    DefaultDeserializer,
    DefaultSerializer
};
hideFromStack(notimpl, throwNotBuildingSnapshot, cachedDataVersionTag, getHeapSnapshot, getHeapStatistics, getHeapSpaceStatistics, getHeapCodeStatistics, getCppHeapStatistics, setFlagsFromString, deserialize, takeCoverage, stopCoverage, serialize, writeHeapSnapshot, setHeapSnapshotNearHeapLimit, Deserializer, Serializer, DefaultDeserializer, DefaultSerializer);
return $;
})
