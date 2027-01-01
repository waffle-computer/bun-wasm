// Generated from Bun a7733435cf40429e3b35c36072769df2052b80f1, src/js/internal/validators.ts.
(function (intrinsics) {
"use strict";
var $, { hideFromStack } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 71) || intrinsics.createInternalModuleById(71), RegExpPrototypeExec = intrinsics.RegExp.prototype.exec, ArrayIsArray = intrinsics.Array.isArray, tokenRegExp = /^[\^_`a-zA-Z\-0-9!#$%&'*+.|~]+$/;
function checkIsHttpToken(val) {
    return intrinsics.uncurry(RegExpPrototypeExec, "call")(tokenRegExp, val) !== null;
}
var linkValueRegExp = /^(?:<[^>]*>)(?:\s*;\s*[^;"\s=]+(?:=(")?[^;"\s]*\1)?)*$/, linkValueForbiddenCharsRegExp = /[\r\n]/;
function validateLinkHeaderFormat(value, name) {
    if (typeof value > "u" || !intrinsics.uncurry(RegExpPrototypeExec, "call")(linkValueRegExp, value) || intrinsics.uncurry(RegExpPrototypeExec, "call")(linkValueForbiddenCharsRegExp, value) !== null)
        throw intrinsics.makeErrorWithCode(113, name, value, 'must be an array or string of format "</styles.css>; rel=preload; as=style"');
}
function validateLinkHeaderValue(hints) {
    if (typeof hints === "string")
        return validateLinkHeaderFormat(hints, "hints"), hints;
    else if (ArrayIsArray(hints)) {
        let hintsLength = hints.length, result = "";
        if (hintsLength === 0)
            return result;
        for (let i = 0; i < hintsLength; i++) {
            let link = hints[i];
            if (validateLinkHeaderFormat(link, "hints"), result += link, i !== hintsLength - 1)
                result += ", ";
        }
        return result;
    }
    throw intrinsics.makeErrorWithCode(113, "hints", hints, 'must be an array or string of format "</styles.css>; rel=preload; as=style"');
}
function validateString(value, name) {
    if (typeof value !== "string")
        throw intrinsics.makeErrorWithCode(112, name, "string", value);
}
function validateFunction(value, name) {
    if (typeof value !== "function")
        throw intrinsics.makeErrorWithCode(112, name, "function", value);
}
function validateBoolean(value, name) {
    if (typeof value !== "boolean")
        throw intrinsics.makeErrorWithCode(112, name, "boolean", value);
}
function getValidatedPath(p) {
    if (p instanceof URL)
        return Bun.fileURLToPath(p);
    if (typeof p !== "string")
        throw intrinsics.makeErrorWithCode(112, "path", "string or URL", p);
    if (p.startsWith("file:"))
        return Bun.fileURLToPath(p);
    return (intrinsics.getInternalField(intrinsics.internalModuleRegistry, 168) || intrinsics.createInternalModuleById(168)).resolve(p);
}
function throwIfNullBytesInFileName(filename) {
    if (filename.indexOf("\x00") !== -1)
        throw intrinsics.makeErrorWithCode(113, "path", "string without null bytes", filename);
}
function getValidatedFsPath(p, propName = "path") {
    if (p instanceof URL)
        p = Bun.fileURLToPath(p);
    if (typeof p === "string") {
        if (p.indexOf("\x00") !== -1)
            throw intrinsics.makeErrorWithCode(113, propName, p, "must be a string, Uint8Array, or URL without null bytes");
        return p;
    }
    if (p instanceof intrinsics.Uint8Array) {
        if (p.indexOf(0) !== -1)
            throw intrinsics.makeErrorWithCode(113, propName, p, "must be a string, Uint8Array, or URL without null bytes");
        return p;
    }
    throw intrinsics.makeErrorWithCode(112, propName, ["string", "Buffer", "URL"], p);
}
hideFromStack(validateLinkHeaderValue);
hideFromStack(validateString, validateFunction, validateBoolean);
hideFromStack(getValidatedPath, getValidatedFsPath, throwIfNullBytesInFileName);
var kValidateObjectNone = 0, kValidateObjectAllowNullable = 1, kValidateObjectAllowArray = 2, kValidateObjectAllowFunction = 4;
$ = {
    kValidateObjectNone,
    kValidateObjectAllowNullable,
    kValidateObjectAllowArray,
    kValidateObjectAllowFunction,
    validateObject: intrinsics.lazy(58),
    validateLinkHeaderValue,
    checkIsHttpToken,
    validateInteger: intrinsics.lazy(59),
    validateNumber: intrinsics.lazy(60),
    validateString,
    validateFiniteNumber: intrinsics.lazy(61),
    checkRangesOrGetDefault: intrinsics.lazy(62),
    validateFunction,
    validateBoolean,
    validatePort: intrinsics.lazy(63),
    validateAbortSignal: intrinsics.lazy(64),
    validateArray: intrinsics.lazy(65),
    validateInt32: intrinsics.lazy(66),
    validateUint32: intrinsics.lazy(67),
    validateEncoding: intrinsics.lazy(68),
    validateBuffer: intrinsics.lazy(69),
    validateOneOf: intrinsics.lazy(70),
    isUint8Array: (value) => value instanceof intrinsics.Uint8Array,
    getValidatedPath,
    getValidatedFsPath,
    throwIfNullBytesInFileName
};
return $;
})
