// Generated from Bun a7733435cf40429e3b35c36072769df2052b80f1, src/js/internal/perf_hooks/monitorEventLoopDelay.ts.
(function (intrinsics) {
"use strict";
var $, { validateObject, validateInteger } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 127) || intrinsics.createInternalModuleById(127), cppMonitorEventLoopDelay = intrinsics.lazy(31), cppEnableEventLoopDelay = intrinsics.lazy(32), cppDisableEventLoopDelay = intrinsics.lazy(33), eventLoopDelayHistogram, enabled = !1, resolution = 10;
function enable() {
    if (enabled)
        return !1;
    return enabled = !0, cppEnableEventLoopDelay(eventLoopDelayHistogram, resolution), !0;
}
function disable() {
    if (!enabled)
        return !1;
    return enabled = !1, cppDisableEventLoopDelay(eventLoopDelayHistogram), !0;
}
function monitorEventLoopDelay(options) {
    if (options !== intrinsics.undefined)
        validateObject(options, "options");
    resolution = 10;
    let resolutionOption = options?.resolution;
    if (typeof resolutionOption < "u")
        validateInteger(resolutionOption, "options.resolution", 1), resolution = resolutionOption;
    if (!eventLoopDelayHistogram)
        eventLoopDelayHistogram = cppMonitorEventLoopDelay(), intrinsics.putByValDirect(eventLoopDelayHistogram, "enable", enable), intrinsics.putByValDirect(eventLoopDelayHistogram, "disable", disable), intrinsics.putByValDirect(eventLoopDelayHistogram, Symbol.dispose, disable);
    return eventLoopDelayHistogram;
}
$ = monitorEventLoopDelay;
return $;
})
