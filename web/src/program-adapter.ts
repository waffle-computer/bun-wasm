/**
 * The JavaScript that Waffle loads beside `bun.wasm`. The program's scripts run on the engine of
 * their own Worker: `bun.wasm` prepares them in `_start`, and this goes on when that has returned.
 */
import { installDisposalSymbols } from "./disposal-symbols.ts";
import { startEngineHost } from "./engine-host.js";
import { openObjectPort } from "./shared-objects/program.ts";
import { replaceConstructor } from "./shared-objects/ready-buffers.ts";

/** What Waffle gives an adapter for its calls to the kernel. */
interface Lane {
  /** Its first word moves when a child ends, a signal comes, or a descriptor changes that was looked at. */
  readonly news: Int32Array;
  /** Leads to the page, if that has registered the adapter with `connect`. */
  readonly port?: MessagePort;
  /** Whether an error is the end of this program, which nothing may catch. */
  isOver(error: unknown): boolean;
  /** Makes a call of the program to the kernel. */
  call(name: string, ...args: readonly number[]): number;
}

interface ProgramAdapter {
  readonly imports: Record<string, never>;
  after(instance: WebAssembly.Instance): Promise<number>;
}

const HAS_SCRIPTS = 1;
const EXIT = "wasi_snapshot_preview1.proc_exit";

/** Commands like `bun --version` and `bun build` are done with `_start`. */
function hasScripts({ exports }: WebAssembly.Instance): boolean {
  const isReady = exports.bunwasm_ready;
  return typeof isReady === "function" && isReady() === HAS_SCRIPTS;
}

/** Ends the process, and throws that it is over. `settle` sends what has to be sent. */
function endWith(lane: Lane, settle: () => void): (code: number) => void {
  return code => {
    settle();
    lane.call(EXIT, code);
  };
}

/**
 * Ends the process in the middle of a script and never returns. The kernel ends this Worker, and until then it
 * stands still: no `finally`, callback or microtask of a script runs after `process.exit()`. In Chromium such a
 * Worker keeps its memory for two more seconds, so a program that has come to its end uses `endWith` and lets go.
 */
function exitWith(lane: Lane, stand: Int32Array, wait: typeof Atomics.wait, end: (code: number) => void): (code: number) => never {
  return code => {
    try {
      end(code);
    } catch (error) {
      if (!lane.isOver(error)) throw error;
    }
    for (;;) wait(stand, 0, 0);
  };
}

export default function makeAdapter(_memory: unknown, lane: Lane): ProgramAdapter {
  const stand = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  const { wait } = Atomics;
  return {
    imports: {},
    async after(instance) {
      if (!hasScripts(instance)) return 0;
      installDisposalSymbols(Symbol);
      const sharedObjects = lane.port && openObjectPort(lane.port);
      if (sharedObjects) replaceConstructor(sharedObjects.stock);
      const end = endWith(lane, () => sharedObjects?.settle());
      return startEngineHost({
        instance,
        news: lane.news,
        moduleUrls: "blob",
        isExecutionUnwind: error => lane.isOver(error),
        onExit: exitWith(lane, stand, wait, end),
        onEnd: end,
        sharedObjects,
      });
    },
  };
}
