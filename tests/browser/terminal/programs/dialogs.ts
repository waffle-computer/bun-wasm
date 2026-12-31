console.log(JSON.stringify([prompt("Name?"), prompt("City?", "Haifa"), confirm("Sure?"), alert("Read this.")]));
process.stdout.write("lines: ");
for await (const line of console) {
  console.log(`got ${line}`);
  if (line === "end") break;
}
process.exit(0);
export {};
