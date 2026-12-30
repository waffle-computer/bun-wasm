// undici marks its Request, Response, Headers and FormData, and calls it as soon as it is loaded.
import { MessageChannel, markAsUncloneable } from "node:worker_threads";

function outcome(use) {
  try {
    use();
    return "cloned";
  } catch (error) {
    return error.name;
  }
}

class Marked {
  constructor() {
    markAsUncloneable(this);
  }
}
const values = { instance: new Marked(), date: new Date(0), map: new Map(), buffer: new ArrayBuffer(4), view: new Uint8Array(4), shared: new SharedArrayBuffer(4), sharedView: new Uint8Array(new SharedArrayBuffer(4)), other: { a: 1 } };
markAsUncloneable(values.date);
markAsUncloneable(values.map);
markAsUncloneable(values.buffer);
markAsUncloneable(values.view);
markAsUncloneable(values.shared);
markAsUncloneable(values.sharedView.buffer);
const { port1 } = new MessageChannel();
for (const [name, value] of Object.entries(values)) {
  console.log(name, outcome(() => structuredClone(value)), outcome(() => structuredClone([{ value }])), outcome(() => port1.postMessage({ value })));
}
port1.close();
console.log(markAsUncloneable.length, markAsUncloneable(1), markAsUncloneable(null), markAsUncloneable());
console.log(Object.getOwnPropertySymbols(values.instance).length);
