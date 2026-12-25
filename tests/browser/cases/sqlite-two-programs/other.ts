import { Database } from "bun:sqlite";
import { writeFileSync } from "node:fs";

using db = new Database("shared.db");
const names = () => db.query("SELECT who FROM visits ORDER BY who").values().flat().join(" ");
console.log("before the other commits:", names());
try {
  db.run("INSERT INTO visits VALUES ('other')");
} catch (error) {
  console.log((error as { code?: string }).code);
}
// With a timeout the same insert waits for its turn.
db.run("PRAGMA busy_timeout = 60000");
writeFileSync("release", "yes");
db.run("INSERT INTO visits VALUES ('other')");
console.log("after:", names());
