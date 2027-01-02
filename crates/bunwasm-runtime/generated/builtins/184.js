// Generated from Bun a7733435cf40429e3b35c36072769df2052b80f1, src/js/node/timers.ts.
(function (intrinsics) {
"use strict";
var $, { throwNotImplemented } = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 71) || intrinsics.createInternalModuleById(71), timersPromisesValue;
$ = {
    setTimeout,
    clearTimeout,
    setInterval,
    setImmediate,
    clearInterval,
    clearImmediate,
    get promises() {
        return timersPromisesValue ??= intrinsics.getInternalField(intrinsics.internalModuleRegistry, 183) || intrinsics.createInternalModuleById(183);
    },
    set promises(value) {
        timersPromisesValue = value;
    },
    active(timer) {
        if (intrinsics.isCallable(timer?.refresh))
            timer.refresh();
        else
            throwNotImplemented("'timers.active'");
    },
    unenroll(timer) {
        if (intrinsics.isCallable(timer?.refresh)) {
            clearTimeout(timer);
            return;
        }
        throwNotImplemented("'timers.unenroll'");
    },
    enroll(timer, _msecs) {
        if (intrinsics.isCallable(timer?.refresh)) {
            timer.refresh();
            return;
        }
        throwNotImplemented("'timers.enroll'");
    }
};
return $;
})
