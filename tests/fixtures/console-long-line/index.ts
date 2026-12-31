// A line of some megabytes comes in many chunks. Each is looked at once, and copied at most when the line is complete.
const CHILD = `
const set = Uint8Array.prototype.set;
let copied = 0;
Uint8Array.prototype.set = function (from, at) {
  copied += from.length;
  return set.call(this, from, at);
};
const sizes = [];
for await (const line of console) sizes.push(line.length);
Uint8Array.prototype.set = set;
console.log(JSON.stringify(sizes), copied <= 2 * Math.max(...sizes));
`;
const MEGABYTE = 1024 * 1024;
for (const megabytes of [1, 3]) {
  const child = Bun.spawn([process.execPath, "-e", CHILD], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
  child.stdin.write(`${"a".repeat(megabytes * MEGABYTE)}\nshort\n`);
  await child.stdin.end();
  console.log((await child.stdout.text()).trim(), await child.exited);
}
export {};
