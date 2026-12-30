import { parentPort, workerData } from "node:worker_threads";
import { openObjectPort } from "../../../web/src/shared-objects/program";
import { PARENT } from "../../../web/src/shared-objects/protocol";

/** A program that never returns to its event loop while it sends, and then ends at once. */
const { port, count } = workerData as { port: MessagePort; count: number };
const objects = openObjectPort(port), parent = objects.linkToParent();
for (let index = 0; index < count; index++) {
  const buffer = new SharedArrayBuffer(4);
  new Int32Array(buffer)[0] = index;
  parent.send([buffer]);
}
objects.settle();
parentPort!.postMessage({ parent: PARENT });
