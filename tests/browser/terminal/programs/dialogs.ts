console.log(JSON.stringify([prompt("Name?"), prompt("City?", "Haifa"), confirm("Sure?"), alert("Read this.")]));
// The end of the input is an answer to one question, and not to the next.
console.log(JSON.stringify([prompt("Nothing?"), prompt("And now?")]));
process.stdout.write("lines: ");
for await (const line of console) {
  console.log(`got ${line}`);
  if (line === "end") break;
}
process.exit(0);
export {};
