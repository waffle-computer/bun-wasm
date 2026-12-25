/** Puts the fetch service where programs look for it. */
import { FETCH_SOCKET, serveFetches, type FetchServiceOptions } from "./fetch-service.js";

interface Owner {
  readonly uid: number;
  readonly gid: number;
}

/** What the service needs of a Waffle runtime. */
export interface FetchServiceRuntime {
  readonly filesystem: {
    mkdirp(path: string): Promise<void>;
    remove(path: string): Promise<unknown>;
    directoryHandle(path: string): Promise<{ readonly handle: number; release(): void }>;
  };
  network(): Promise<{
    listenLocal(bind: {
      readonly directory: number;
      readonly name: string;
      readonly credentials: Owner & { readonly pid: number };
    }): Promise<{ readonly port: MessagePort; close(): Promise<void> }>;
  }>;
}

export interface StartFetchServiceOptions extends FetchServiceOptions {
  /** Whose programs may use it. */
  readonly owner?: Owner;
}

const PAGE_PID = 0;
const DEFAULT_OWNER: Owner = { uid: 1000, gid: 1000 };

/** Resolves when programs can connect, with what ends the service. */
export async function startFetchService(
  runtime: FetchServiceRuntime,
  { owner = DEFAULT_OWNER, ...options }: StartFetchServiceOptions = {},
): Promise<() => Promise<void>> {
  const { filesystem } = runtime;
  const { directory: path, name } = FETCH_SOCKET;
  const network = await runtime.network();
  await filesystem.mkdirp(path);
  // A page that was closed without a word leaves its socket in saved files.
  await filesystem.remove(`${path}/${name}`);
  const directory = await filesystem.directoryHandle(path);
  try {
    const credentials = { pid: PAGE_PID, uid: owner.uid, gid: owner.gid };
    const listener = await network.listenLocal({ directory: directory.handle, name, credentials });
    const stop = serveFetches(listener.port, options);
    return async () => {
      // This ends the connections, and the service ends their requests when it hears of that.
      await listener.close();
      stop();
    };
  } finally {
    directory.release();
  }
}
