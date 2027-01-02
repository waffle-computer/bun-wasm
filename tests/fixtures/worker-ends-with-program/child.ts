import { appendFileSync, existsSync } from "node:fs";

const file = process.argv[3]!;
setInterval(() => {
  appendFileSync(file, "x");
  if (existsSync(`${file}.stop`)) process.exit(0);
}, 50);
