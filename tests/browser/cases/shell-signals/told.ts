process.on("SIGTERM", () => {
  console.log("told");
  process.exit(4);
});
console.log("up");
setInterval(() => {}, 1000);
