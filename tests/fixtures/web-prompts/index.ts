const show = (...answers: unknown[]) => console.log(JSON.stringify(answers));

show(confirm("Sure?"), confirm("Capital?"), confirm("Windows?"), confirm("Empty?"), confirm("A word?"), confirm());
show(alert("Read this."), alert());
// These two take no more than their lines, so the rest is there for prompt().
show(prompt("Name?"), prompt("Empty?"), prompt("Empty, with a default?", "Ann"), prompt("Windows?", "x"), prompt("Empty on Windows?", "x"), prompt());
show(prompt("Long?")!.length, prompt("Not ended?"), prompt("At the end?", "x"), confirm("At the end?"));
for (const name of ["alert", "confirm", "prompt"] as const) {
  const ask = globalThis[name];
  console.log(name, typeof ask, ask.name, ask.length, Object.hasOwn(globalThis, name), Object.keys(globalThis).includes(name));
}
