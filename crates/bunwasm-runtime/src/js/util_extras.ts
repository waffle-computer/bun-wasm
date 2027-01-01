// The parts of node:util that few programs use, after Bun's src/js/node/util.ts; see
// docs/bun-patches/node-util-exports.md. `util.ts` loads them on first use.
(function (internal: BunWasm.Internal) {
  "use strict";
  const { error, validateBoolean, validateInteger, validateObject, validateOneOf } = internal.require("node_checks");
  const uv = internal.require("uv_errors");
  type CallSite = BunWasm.StackCallSite & { getScriptId?(): unknown };
  type CallSiteObject = { functionName: string; scriptId: string; scriptName: string; lineNumber: number; columnNumber: number; column: number };
  type SiteOptions = { sourceMap?: boolean };

  const errors = Error as ErrorConstructor & { stackTraceLimit: number };
  const DEFAULT_FRAMES = 10;
  const MAX_FRAMES = 200;
  /** A shell's exit status for a process that a signal ended is this plus the signal's number. */
  const SIGNAL_EXIT = 128;
  const NO_SCRIPT_ID = 0;

  function checkErrno(err: unknown): number {
    if (typeof err !== "number") throw error("ERR_INVALID_ARG_TYPE", "TypeError", "err", "number", err);
    if (err >= 0 || !Number.isSafeInteger(err)) throw error("ERR_OUT_OF_RANGE", "RangeError", "err", "a negative integer", err);
    return err;
  }

  function getSystemErrorName(err: unknown): string {
    return uv.name(checkErrno(err));
  }

  function getSystemErrorMap() {
    return uv.errorMap();
  }

  function getSystemErrorMessage(err: unknown): string {
    const errno = checkErrno(err);
    return uv.errorMap().get(errno)?.[1] ?? `Unknown system error ${errno}`;
  }

  function prepareCallSites(_error: unknown, sites: CallSite[]): CallSiteObject[] {
    return sites.map(site => {
      const column = site.getColumnNumber() ?? 0;
      return {
        functionName: site.getFunctionName() ?? "",
        scriptId: `${site.getScriptId?.() ?? NO_SCRIPT_ID}`,
        scriptName: site.getFileName() ?? "",
        lineNumber: site.getLineNumber() ?? 0,
        columnNumber: column,
        column,
      };
    });
  }

  function checkSiteOptions(options: unknown) {
    validateObject(options, "options");
    const { sourceMap } = options as SiteOptions;
    if (sourceMap !== undefined) validateBoolean(sourceMap, "options.sourceMap");
  }

  function setStackLimit(limit: number) {
    // A program may have made the limit read-only; the capture still runs.
    try {
      errors.stackTraceLimit = limit;
    } catch {}
  }

  function getCallSites(frameCount: number | SiteOptions = DEFAULT_FRAMES, options?: SiteOptions) {
    if (options === undefined && typeof frameCount === "object" && frameCount !== null) {
      options = frameCount;
      frameCount = DEFAULT_FRAMES;
    }
    if (options !== undefined) checkSiteOptions(options);
    validateInteger(frameCount, "frameCount", 1, MAX_FRAMES);
    // The program's own Error.prepareStackTrace and limit do not apply here.
    const target: { stack?: unknown } = {};
    const { prepareStackTrace, stackTraceLimit } = errors;
    try {
      Error.prepareStackTrace = prepareCallSites as unknown as typeof Error.prepareStackTrace;
      setStackLimit(frameCount as number);
      Error.captureStackTrace(target, getCallSites);
      return target.stack;
    } finally {
      Error.prepareStackTrace = prepareStackTrace;
      setStackLimit(stackTraceLimit);
    }
  }

  function convertProcessSignalToExitCode(signalCode: string): number {
    const { signals } = (internal.builtin("node:os") as { constants: { signals: Record<string, number> } }).constants;
    validateOneOf(signalCode, "signalCode", Object.keys(signals));
    return SIGNAL_EXIT + signals[signalCode];
  }

  let abandoned: FinalizationRegistry<() => void> | undefined;

  /** Resolves when `signal` aborts. The wait ends with `resource`, which only the registry holds. */
  function aborted(signal: AbortSignal, resource: object): Promise<void> {
    if (!(signal instanceof internal.web.AbortSignal)) throw error("ERR_INVALID_ARG_TYPE", "TypeError", "signal", "AbortSignal", signal);
    const isObject = resource !== null && (typeof resource === "object" || typeof resource === "function");
    if (!isObject) throw error("ERR_INVALID_ARG_TYPE", "TypeError", "resource", "object", resource);
    if (signal.aborted) return Promise.resolve();
    let resolve!: () => void;
    const promise = new Promise<void>(done => { resolve = done; });
    const reference = new WeakRef(signal);
    const listener = () => {
      abandoned?.unregister(listener);
      resolve();
    };
    internal.eventTargets.addAbortListener(signal, listener);
    abandoned ??= new FinalizationRegistry(stop => stop());
    abandoned.register(resource, () => reference.deref()?.removeEventListener("abort", listener), listener);
    return promise;
  }

  function setTraceSigInt(enable: boolean) {
    validateBoolean(enable, "enable");
    if (!(internal.builtin("node:worker_threads") as { isMainThread: boolean }).isMainThread) {
      throw error("ERR_WORKER_UNSUPPORTED_OPERATION", "TypeError", "Calling util.setTraceSigInt is not supported in workers");
    }
    // Bun too accepts this and prints nothing at a SIGINT.
  }

  /** The error of a system call by its number, as Bun's internal ErrnoException. */
  function _errnoException(err: number, syscall: string, original?: string): Error {
    const code = getSystemErrorName(err);
    const message = original ? `${syscall} ${code} ${original}` : `${syscall} ${code}`;
    return Object.assign(new Error(message), { errno: err, syscall, code });
  }

  const mime = internal.require("mime_type")(error);
  return { _errnoException, aborted, convertProcessSignalToExitCode, getCallSites, getSystemErrorMap, getSystemErrorMessage, getSystemErrorName, setTraceSigInt, MIMEType: mime.MIMEType, MIMEParams: mime.MIMEParams };
})
