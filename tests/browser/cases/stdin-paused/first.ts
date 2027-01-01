// Takes one line and leaves what comes later to the next program.
import { letGo } from "./turns.ts";

process.stdin.once("data", async chunk => {
  console.log("first:", String(chunk).trim());
  process.stdin.pause();
  await letGo("first");
  process.exit();
});
