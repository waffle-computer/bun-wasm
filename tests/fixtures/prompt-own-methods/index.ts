// What a program puts in the place of the public classes and methods changes no answer.
const CHILDREN = {
  "TextDecoder": `globalThis.TextDecoder = class { decode() { return "replaced"; } };`,
  "TextDecoder.prototype.decode": `TextDecoder.prototype.decode = () => "replaced";`,
  "Uint8Array": `globalThis.Uint8Array = class { constructor() { throw new Error("replaced"); } };`,
  "at, pop, push": `for (const name of ["at", "pop", "push"]) Array.prototype[name] = () => 13;`,
  "String": `globalThis.String = () => "replaced";`,
};
for (const [name, change] of Object.entries(CHILDREN)) {
  const source = `const { log } = console, { stringify } = JSON; ${change} const answer = prompt("Name?"); process.stdout.write("\\n" + stringify(answer) + "\\n");`;
  const child = Bun.spawn([process.execPath, "-e", source], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
  child.stdin.write("Añña\r\n");
  await child.stdin.end();
  console.log(name, JSON.stringify(await child.stdout.text()), await child.exited);
}
export {};
