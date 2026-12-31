// Takes one line and leaves what comes later to the next program.
process.stdin.once("data", chunk => {
  console.log("first:", String(chunk).trim());
  process.stdin.pause();
  setTimeout(() => process.exit(), 1500);
});
