// The kernel's inotify as natives.rs surfaces it, in memory: descriptors with numbered watches, one
// for each file, and a queue of records that `procRead` takes from.
export const In = {
  MODIFY: 0x2, ATTRIB: 0x4, MOVED_FROM: 0x40, MOVED_TO: 0x80, CREATE: 0x100, DELETE: 0x200,
  DELETE_SELF: 0x400, MOVE_SELF: 0x800, OVERFLOW: 0x4000, IGNORED: 0x8000,
  RECURSIVE: 0x08000000, MASK_ADD: 0x20000000,
} as const;
const EAGAIN = -6;
const EBADF = -8;
const EINVAL = -28;
/** Names are filled up with zeros to a multiple of this, one zero at least. */
const NAME_UNIT = 16;

/** One `struct inotify_event` with its name. */
export function inotifyRecord(watch: number, mask: number, name?: string): Uint8Array {
  const text = name === undefined ? new Uint8Array(0) : new TextEncoder().encode(name);
  const room = name === undefined ? 0 : (Math.floor(text.length / NAME_UNIT) + 1) * NAME_UNIT;
  const record = new Uint8Array(16 + room);
  const view = new DataView(record.buffer);
  view.setInt32(0, watch, true);
  view.setUint32(4, mask, true);
  view.setUint32(12, room, true);
  record.set(text, 16);
  return record;
}

interface Descriptor { readonly watches: Map<number, { readonly file: string; mask: number }>; readonly queue: (Uint8Array | number)[]; next: number }

/** `fileOf` names the file that a path leads to, when two paths lead to one. */
export function fakeInotify({ fileOf = String, firstDescriptor = 40 }: { fileOf?: (path: string) => string; firstDescriptor?: number } = {}) {
  const descriptors = new Map<number, Descriptor>();
  const traffic = { opens: 0, adds: 0, removes: 0, reads: 0, closes: 0 };
  let nextDescriptor = firstDescriptor;
  let refused: { call: "open" | "add"; errno: number } | undefined;

  const native = {
    inotifyOpen(): number {
      if (refused?.call === "open") return -refused.errno;
      traffic.opens++;
      descriptors.set(nextDescriptor, { watches: new Map(), queue: [], next: 1 });
      return nextDescriptor++;
    },
    inotifyAdd(fd: number, path: string, mask: number): number {
      const descriptor = descriptors.get(fd);
      if (!descriptor) return EBADF;
      if (refused?.call === "add") return -refused.errno;
      traffic.adds++;
      const file = fileOf(path);
      for (const [number, watch] of descriptor.watches) {
        if (watch.file !== file) continue;
        watch.mask = mask & In.MASK_ADD ? watch.mask | mask : mask;
        return number;
      }
      descriptor.watches.set(descriptor.next, { file, mask });
      return descriptor.next++;
    },
    inotifyRemove(fd: number, number: number): number {
      const descriptor = descriptors.get(fd);
      if (!descriptor?.watches.delete(number)) return EINVAL;
      traffic.removes++;
      descriptor.queue.push(inotifyRecord(number, In.IGNORED));
      return 0;
    },
    procRead(fd: number): Uint8Array | number {
      const descriptor = descriptors.get(fd);
      if (!descriptor) return EBADF;
      traffic.reads++;
      return descriptor.queue.shift() ?? EAGAIN;
    },
    procClose(fd: number): number {
      traffic.closes++;
      return descriptors.delete(fd) ? 0 : EBADF;
    },
  };

  function each(file: string, visit: (descriptor: Descriptor, number: number, mask: number) => void) {
    for (const descriptor of descriptors.values()) {
      for (const [number, watch] of descriptor.watches) if (watch.file === file) visit(descriptor, number, watch.mask);
    }
  }
  return {
    native, traffic,
    isOpen: () => descriptors.size > 0,
    /** File and mask of each watch, in the order of their numbers. */
    watches: () => Array.from(descriptors.values()).flatMap(({ watches }) => Array.from(watches, ([number, watch]) => ({ number, ...watch }))),
    /** Something happened to `file`, or to what `name` leads to from it. Several of them come in one read. */
    happen(file: string, ...events: [mask: number, name?: string][]) {
      each(file, (descriptor, number, mask) => {
        const heard = events.filter(([event]) => event & mask).map(([event, name]) => inotifyRecord(number, event, name));
        if (heard.length > 0) descriptor.queue.push(new Uint8Array(Buffer.concat(heard)));
      });
    },
    /** The file is gone, and with it its watch. */
    vanish(file: string) {
      each(file, (descriptor, number) => {
        descriptor.queue.push(inotifyRecord(number, In.DELETE_SELF), inotifyRecord(number, In.IGNORED));
        descriptor.watches.delete(number);
      });
    },
    /** What the next read answers: records, or a negative errno. */
    answer(result: Uint8Array | number) { for (const { queue } of descriptors.values()) queue.push(result); },
    refuse(call: "open" | "add", errno: number) { refused = { call, errno }; },
    accept() { refused = undefined; },
  };
}
