// Who reads standard input, for how long the program lives for it, and what is left for the next reader.
const READER = `${import.meta.dir}/reader.ts`;
const source = await Bun.file(READER).text();
const ways = Array.from(source.matchAll(/"((?:alive|over|next|given): [^"]+)"/g), match => match[1]!);
const starts = (name: string, stdin: "pipe" | Bun.BunFile) => Bun.spawn([process.execPath, READER, name], { stdin, stdout: "pipe", stderr: "inherit" });

async function onPipe(name: string): Promise<string> {
  const child = starts(name, "pipe") as Bun.Subprocess<"pipe", "pipe", "inherit">;
  if (name.startsWith("given")) {
    child.stdin.write("a\nb");
    await child.stdin.end();
  }
  const decoder = new TextDecoder();
  let printed = "", isSent = false;
  for await (const chunk of child.stdout) {
    printed += decoder.decode(chunk, { stream: true });
    if (isSent || !printed.includes("READY")) continue;
    isSent = true;
    child.stdin.write("next\n");
    await child.stdin.flush();
    // The end comes later than who takes what.
    setTimeout(() => void child.stdin.end(), 600);
  }
  const status = await child.exited;
  if (!isSent) await child.stdin.end();
  return `${name}: ${printed.trim().replaceAll("\n", ", ")} (${status})`;
}
async function onFile(name: string): Promise<string> {
  await Bun.write("input", "a\nb");
  const child = starts(name, Bun.file("input"));
  return `file, ${name}: ${(await child.stdout.text()).trim().replaceAll("\n", ", ")} (${await child.exited})`;
}

const AT_ONCE = 4;
const runs = ways.map(name => () => onPipe(name)).concat(ways.filter(name => name.startsWith("given")).map(name => () => onFile(name)));
for (let at = 0; at < runs.length; at += AT_ONCE) console.log((await Promise.all(runs.slice(at, at + AT_ONCE).map(run => run()))).join("\n"));
await Bun.file("input").delete();
export {};
