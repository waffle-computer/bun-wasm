// Generated from Bun a7733435cf40429e3b35c36072769df2052b80f1, src/js/internal/cluster/Worker.ts.
(function (intrinsics) {
"use strict";
var $, EventEmitter = intrinsics.getInternalField(intrinsics.internalModuleRegistry, 157) || intrinsics.createInternalModuleById(157), ObjectFreeze = Object.freeze, kEmptyObject = ObjectFreeze(Object.create(null));
function Worker(options) {
    if (!(this instanceof Worker))
        return new Worker(options);
    if (intrinsics.uncurry(EventEmitter, "apply")(this, []), options === null || typeof options !== "object")
        options = kEmptyObject;
    this.exitedAfterDisconnect = intrinsics.undefined, this.state = options.state || "none", this.id = options.id | 0;
    let workerProcess = options.process;
    if (workerProcess)
        this.process = workerProcess, workerProcess.on("error", (code, signal) => this.emit("error", code, signal)), workerProcess.on("message", (message, handle) => this.emit("message", message, handle));
}
intrinsics.toClass(Worker, "Worker", EventEmitter);
Worker.prototype.kill = function () {
    intrinsics.uncurry(this.destroy, "apply")(this, arguments);
};
Worker.prototype.send = function () {
    return intrinsics.uncurry(this.process.send, "apply")(this.process, arguments);
};
Worker.prototype.isDead = function () {
    return this.process.exitCode != null || this.process.signalCode != null;
};
Worker.prototype.isConnected = function () {
    return this.process.connected;
};
$ = Worker;
return $;
})
