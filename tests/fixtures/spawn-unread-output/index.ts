// Its tool prints something, and the program doesn't care.
async function main() {
  const tool = Bun.spawn(["/bin/sh", "-c", "echo hello; sleep 0.3"]);
  console.log("tool ended with", await tool.exited);
}
void main();
process.on("exit", () => console.log("end"));
