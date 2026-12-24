/**
 * The JavaScript that Waffle loads beside `bun.wasm`. The program's scripts run on the engine of
 * their own Worker: `bun.wasm` prepares them in `_start`, and this goes on when that has returned.
 */
import { startEngineHost } from "./engine-host.js";

/** What Waffle gives an adapter for its calls to the kernel. */
interface Lane {
  /** Its first word moves when a child ends, a signal comes, or a descriptor changes that was looked at. */
  readonly news: Int32Array;
  /** Whether an error is the end of this program, which nothing may catch. */
  isOver(error: unknown): boolean;
}

interface ProgramAdapter {
  readonly imports: Record<string, never>;
  after(instance: WebAssembly.Instance): Promise<number>;
}

const HAS_SCRIPTS = 1;

/** Commands like `bun --version` and `bun build` are done with `_start`. */
function hasScripts({ exports }: WebAssembly.Instance): boolean {
  const isReady = exports.bunwasm_ready;
  return typeof isReady === "function" && isReady() === HAS_SCRIPTS;
}

export default function makeAdapter(_memory: unknown, lane: Lane): ProgramAdapter {
  return {
    imports: {},
    async after(instance) {
      if (!hasScripts(instance)) return 0;
      return startEngineHost({
        instance,
        news: lane.news,
        moduleUrls: "blob",
        isExecutionUnwind: error => lane.isOver(error),
      });
    },
  };
}
