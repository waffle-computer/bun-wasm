// Generated from Bun a7733435cf40429e3b35c36072769df2052b80f1, src/js/internal/async_context_frame.ts.
(function (intrinsics) {
"use strict";
var $, moduleGraphOfFrame = intrinsics.lazy(5), moduleGraphFrameOfFrame = intrinsics.lazy(6), AsyncContextFrame = {
    enabled: !0,
    current() {
        return intrinsics.getInternalField(intrinsics.asyncContext, 0);
    },
    currentGraphFrame() {
        return moduleGraphFrameOfFrame(intrinsics.getInternalField(intrinsics.asyncContext, 0));
    },
    currentGraph() {
        return moduleGraphOfFrame(intrinsics.getInternalField(intrinsics.asyncContext, 0));
    },
    graphOf(frame) {
        return moduleGraphOfFrame(frame);
    },
    exchange(frame) {
        let prev = intrinsics.getInternalField(intrinsics.asyncContext, 0);
        return intrinsics.putInternalField(intrinsics.asyncContext, 0, frame), prev;
    },
    run(frame, fn, thisArg, ...args) {
        let prev = intrinsics.getInternalField(intrinsics.asyncContext, 0);
        if (frame === prev)
            return intrinsics.uncurry(fn, "apply")(thisArg, args);
        intrinsics.putInternalField(intrinsics.asyncContext, 0, frame);
        try {
            return intrinsics.uncurry(fn, "apply")(thisArg, args);
        }
        finally {
            intrinsics.putInternalField(intrinsics.asyncContext, 0, prev);
        }
    }
};
$ = AsyncContextFrame;
return $;
})
