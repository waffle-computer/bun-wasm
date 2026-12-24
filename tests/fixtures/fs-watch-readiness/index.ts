import assert from "node:assert/strict";
import fs from "node:fs";

const path = "watch-readiness.txt";
fs.writeFileSync(path, "before");
let watcher: fs.FSWatcher | undefined;
try {
  const changed = new Promise<void>((resolve, reject) => {
    watcher = fs.watch(path, () => resolve());
    watcher.once("error", reject);
  });
  setTimeout(() => fs.writeFileSync(path, "after"), 0);
  await changed;
  assert.equal(fs.readFileSync(path, "utf8"), "after");
  console.log("a watcher that has just been made sees the next change");
} finally {
  watcher?.close();
  fs.unlinkSync(path);
}
