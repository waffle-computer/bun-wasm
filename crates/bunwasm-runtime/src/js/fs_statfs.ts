type FileSystemStats = Record<string, number | bigint>;

// What fs.statfs answers: a plain object that is shown as a StatFs, as Bun's is.
(() => {
  "use strict";
  const kind = (name: string): object => Object.defineProperty({}, Symbol.toStringTag, { value: name, configurable: true });
  const numbers = kind("StatFs");
  const bigints = kind("BigIntStatFs");
  return (found: FileSystemStats, bigint: boolean): FileSystemStats => Object.assign(Object.create(bigint ? bigints : numbers), found);
})
