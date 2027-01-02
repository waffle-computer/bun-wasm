# Two programs with one database: the one that writes keeps the other from writing.
bun -e 'new (require("bun:sqlite").Database)("shared.db").run("CREATE TABLE visits (who TEXT)")'
bun writer.ts & while ! [ -s held ]; do sleep 0.02; done
bun other.ts; echo "status $?"
wait $!; echo "status $?"
bun -e 'console.log(new (require("bun:sqlite").Database)("shared.db").query("PRAGMA integrity_check").values().flat())'
