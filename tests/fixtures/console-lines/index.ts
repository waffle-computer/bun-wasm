// `for await (const line of console)`: a loop that ends early leaves the rest to the next, and timers go on while it waits.
const CHILD = `
const seen = [];
for await (const line of console) {
  seen.push(line);
  if (line === "stop") break;
}
seen.push("--");
const timer = setInterval(() => { clearInterval(timer); console.log("a timer"); }, 1);
for await (const line of console) {
  console.log("line", JSON.stringify(line));
  seen.push(line);
}
console.log(JSON.stringify(seen));
`;
const child = Bun.spawn([process.execPath, "-e", CHILD], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
child.stdin.write("one\n\ntwo\r\nstop\nleft\n");
await child.stdin.flush();
let printed = "", hasEnded = false;
const decoder = new TextDecoder();
for await (const chunk of child.stdout) {
  printed += decoder.decode(chunk, { stream: true });
  if (hasEnded || !printed.includes("a timer")) continue;
  hasEnded = true;
  child.stdin.write("ha");
  await child.stdin.flush();
  await Bun.sleep(20);
  child.stdin.write("lf\nlast");
  await child.stdin.end();
}
console.log(printed.split("\n").toSorted().join("\n").trim(), await child.exited);
