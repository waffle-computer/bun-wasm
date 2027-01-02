// Holds the database in a transaction until the file `release` is there.
import { Database } from "bun:sqlite";
import { existsSync, writeFileSync } from "node:fs";

using db = new Database("shared.db");
// The other program may ask for the lock at the moment of the commit.
db.run("PRAGMA busy_timeout = 60000");
db.run("BEGIN IMMEDIATE");
db.run("INSERT INTO visits VALUES ('writer')");
writeFileSync("held", "yes");
while (!existsSync("release")) await Bun.sleep(5);
db.run("COMMIT");
