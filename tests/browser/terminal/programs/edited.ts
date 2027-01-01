/** A program with raw mode, which is edited while `bun --watch` runs it. */
process.stdin.setRawMode(true);
process.stdin.once("data", key => { console.log("first has", JSON.stringify(String(key))); });
console.log("first is ready");
