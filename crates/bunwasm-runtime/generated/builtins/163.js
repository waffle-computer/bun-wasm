// Generated from Bun a7733435cf40429e3b35c36072769df2052b80f1, src/js/node/inspector.promises.ts.
(function (intrinsics) {
"use strict";
var $, inspector = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 164) || intrinsics.createInternalModuleById(164), { Session: BaseSession, console, open, close, url, waitForDebugger } = inspector;
class Session extends BaseSession {
    post(method, params) {
        return new intrinsics.Promise((resolve, reject) => {
            super.post(method, params, (err, result) => {
                if (err)
                    reject(err);
                else
                    resolve(result);
            });
        });
    }
}
$ = {
    console,
    open,
    close,
    url,
    waitForDebugger,
    Session
};
return $;
})
