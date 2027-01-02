(function (internal: BunWasm.Internal) {
  "use strict";
  const defaultPrepare = Error.prepareStackTrace;
  const wrappers = new WeakMap<Function, NonNullable<ErrorConstructor["prepareStackTrace"]>>();
  let prepare = defaultPrepare;

  interface NativeCallSite extends BunWasm.StackCallSite {
    getEnclosingLineNumber?(): number | null;
    getEnclosingColumnNumber?(): number | null;
    getScriptHash?(): string;
  }

  function programFrame(site: NativeCallSite) {
    const hash = site.getScriptHash?.();
    if (typeof hash !== "string" || internal.isProgramScriptHash?.(hash) !== true) return false;
    const line = site.getEnclosingLineNumber?.();
    const column = site.getEnclosingColumnNumber?.();
    return !site.getFunctionName() && line === 1 && column === 1;
  }

  function adapt(site: NativeCallSite) {
    return new Proxy(site, {
      get(target, key) {
        if (key === "isToplevel") return () => !target.getFunctionName();
        // V8 includes the suspended module program among its async frames.
        if (key === "isAsync") return () => target.isAsync() && programFrame(target) !== true;
        // Bun's call sites name the program's own file and position, and print them.
        if (key === "getFileName" || key === "getScriptNameOrSourceURL") return () => internal.callSiteLocation(target).file;
        if (key === "getLineNumber") return () => internal.callSiteLocation(target).line;
        if (key === "getColumnNumber") return () => internal.callSiteLocation(target).column;
        if (key === "toString") return () => internal.formatCallSite(target);
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }

  // Bun has one native frame for a failing call of the runtime: the function that the program
  // called. The runtime's frames inside of it go before the limit counts them.
  function programSites(error: object, sites: readonly NativeCallSite[]) {
    const caller = sites.findIndex(site => !internal.isRuntimeCallSite(site) && !internal.isNativeCallSite(site));
    const called = caller < 0 ? -1 : sites.slice(0, caller).map(internal.isRuntimeCallSite).lastIndexOf(true);
    const start = Math.max(called, 0);
    const limit = internal.programStackLimit(error);
    return sites.slice(start, limit === undefined ? undefined : start + limit).map(adapt);
  }

  function wrap(value: ErrorConstructor["prepareStackTrace"]) {
    if (typeof value !== "function" || value === defaultPrepare) return value;
    const previous = wrappers.get(value);
    if (previous) return previous;
    const wrapped = function (this: unknown, error: object, sites: unknown) {
      return Reflect.apply(value, this, [error, Array.isArray(sites) ? programSites(error, sites) : sites]);
    };
    wrappers.set(value, wrapped);
    wrappers.set(wrapped, wrapped);
    return wrapped;
  }

  const descriptor = {
    __proto__: null,
    configurable: true,
    enumerable: false,
    get() { return prepare; },
    set(value: ErrorConstructor["prepareStackTrace"]) { prepare = wrap(value); },
  };
  Object.defineProperty(Error, "prepareStackTrace", descriptor);
  return {};
})
