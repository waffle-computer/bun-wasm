// Types for engine-host.js (plain JS): runs the program in the worker's own JS engine after
// bun-browser.wasm's `_start` returned with `bunwasm_ready() === 1`.

import type { ObjectPort } from "./shared-objects/program";

export interface EngineHostOptions {
  /** The bun-browser.wasm instance, after `_start` returned. */
  instance: WebAssembly.Instance;
  /** Synchronous host diagnostic before a bunwasm_call trap propagates. Observer errors are ignored. */
  onWasmCallTrap?: (error: WebAssembly.RuntimeError, index: number) => void;
  /** Exact native control identity owned by the executor. Reject it back to Worker bootstrap. */
  isExecutionUnwind?: (error: unknown) => boolean;
  /** The URLs native ES modules get with a module store: blob: URLs in browsers, data: URLs in Node. */
  moduleUrls: "blob" | "data";
  /**
   * A module store: named URLs that the host's module loader serves from what was put (module
   * hooks in Node). With it, ES modules load natively; without it, every ES module of the process
   * loads as a registration record (module-records.ts), import cycles included.
   */
  modules?: { url(key: string): string; put(url: string, source: string): void | Promise<void> };
  /** Optional host garbage-collector hook (defaults to globalThis.gc captured before guest startup). */
  gc?: () => void;
  /** Yield once through setTimeout after explicit gc() so Node/V8 FinalizationRegistry callbacks run between MessageChannel turns. */
  yieldAfterGc?: boolean;
  /**
   * The word that the kernel moves when a child ends, a signal comes, or a descriptor changes that
   * this process has looked at without waiting. An idle event loop waits on it.
   */
  news?: Int32Array;
  /** Takes shared memory and modules to the parent and to workers (`worker_threads`). */
  sharedObjects?: ObjectPort;
  /** Engine-native continuation slot. Promise and await jobs must capture and restore it. */
  asyncContext?: {
    get(): unknown;
    set(frame: unknown): void;
    /** Run a host-internal callback outside any guest async context (for example scheduling host timers). */
    runRoot?<T>(fn: () => T): T;
  };
  /** Called exactly once when the program ends: `process.exit()`, an uncaught error, and an empty event loop if there is no `onEnd`. */
  onExit?(code: number): void;
  /** In place of `onExit` when the program has come to its end by itself, so that nothing of it is on the stack. */
  onEnd?(code: number): void;
}

/** Resolves after ordinary exit; rejects with executor-owned native control after cleanup. */
export function startEngineHost(options: EngineHostOptions): Promise<number>;
