// Generated from Bun a7733435cf40429e3b35c36072769df2052b80f1, src/js/internal/serialization_buffers.ts.
(function (intrinsics) {
"use strict";
var $, { Buffer } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 204) || intrinsics.createInternalModuleById(204), { isUint8Array } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 208) || intrinsics.createInternalModuleById(208), { prototype: BufferPrototype, isBuffer } = Buffer, { keys: ObjectKeys, getOwnPropertyDescriptor: ObjectGetOwnPropertyDescriptor, setPrototypeOf: ObjectSetPrototypeOf } = Object, ObjectPrototypeHasOwnProperty = Object.prototype.hasOwnProperty, SafeSet = Set;
function tagBuffers(value) {
    let buffers = null, visited = null, stack = [value];
    while (stack.length !== 0) {
        let current = stack[stack.length - 1];
        if (stack.length--, current === null || typeof current !== "object")
            continue;
        if (visited ??= new SafeSet, visited.has(current))
            continue;
        if (visited.add(current), intrinsics.isTypedArrayView(current)) {
            if (isBuffer(current))
                intrinsics.arrayPush(buffers ??= [], current);
            continue;
        }
        if (intrinsics.isMap(current)) {
            current.forEach((entry, key) => {
                intrinsics.arrayPush(stack, key), intrinsics.arrayPush(stack, entry);
            });
            continue;
        }
        if (intrinsics.isSet(current)) {
            current.forEach((entry) => intrinsics.arrayPush(stack, entry));
            continue;
        }
        let keys = ObjectKeys(current);
        for (let i = 0; i < keys.length; i++) {
            let desc = ObjectGetOwnPropertyDescriptor(current, keys[i]);
            if (desc && intrinsics.uncurry(ObjectPrototypeHasOwnProperty, "call")(desc, "value"))
                intrinsics.arrayPush(stack, desc.value);
        }
    }
    return buffers === null ? null : [value, buffers];
}
function restoreBuffers(envelope) {
    if (!intrinsics.isJSArray(envelope) || envelope.length !== 2 || !intrinsics.isJSArray(envelope[1]))
        throw Error("failed to parse serialized buffer envelope");
    let buffers = envelope[1];
    for (let i = 0; i < buffers.length; i++)
        if (!isUint8Array(buffers[i]))
            throw Error("failed to parse serialized buffer envelope");
    for (let i = 0; i < buffers.length; i++)
        ObjectSetPrototypeOf(buffers[i], BufferPrototype);
    return envelope[0];
}
$ = { tagBuffers, restoreBuffers };
return $;
})
