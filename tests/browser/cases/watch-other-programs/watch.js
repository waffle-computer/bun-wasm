const fs = require("node:fs");
const seen = new Set();
const watcher = fs.watch("/watched", (event, name) => {
  seen.add(`${event} ${name}`);
  if (name !== "last") return;
  watcher.close();
  console.log(Array.from(seen).filter(each => !each.includes("last")).toSorted().join("\n"));
});
fs.writeFileSync("up", "1");
