declare namespace BunWasm {
  interface IpcDescriptors { input: number; output: number }
  type IpcSerialization = "json" | "advanced";
  /** Both ends write messages as the parent has asked for. */
  interface IpcEnds extends IpcDescriptors { serialization: IpcSerialization }
  interface ChildIpc {
    readonly connected: boolean;
    /** Both of its descriptors are open and in use, so that another program of this process can go on with them. */
    readonly isWhole: boolean;
    send(message: unknown, handle?: unknown, options?: unknown, callback?: unknown): boolean;
    disconnect(): void;
    /** Reads what the child left, then ends the channel as `end` does. */
    finish(): void;
    close(error?: Error): void;
    /** Closes as the channel's own terminal event, its disconnect in the channel's frame (the child's exit). */
    end(error?: Error): void;
    ref(): ChildIpc;
    unref(): ChildIpc;
    /** Whether the child itself keeps its parent alive, which the channel does too until it is told otherwise. */
    followChild(referenced: boolean): void;
  }
  interface Internal {
    require(name: "child_ipc"): {
      open(target: NodeEmitter, ends: IpcEnds, childSide?: boolean): ChildIpc;
      initialize(): void;
      bunSerialization(value: unknown): IpcSerialization;
      nodeSerialization(value: unknown): IpcSerialization;
    };
    nextTick(callback: () => unknown): void;
    concatBytes(chunks: Uint8Array[]): Uint8Array;
  }
  interface GuestProcess extends NodeEmitter {}
}
