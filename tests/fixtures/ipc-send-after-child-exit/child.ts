// Its tool prints something that nobody reads.
async function main() {
  const tool = Bun.spawn(["/bin/sh", "-c", "echo hello; sleep 0.3"], { stdout: "pipe" });
  await tool.exited;
  process.send!({ text: "x".repeat(1000) });
}
void main();
