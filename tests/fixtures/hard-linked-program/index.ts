// An install links each file of a package from its cache. A program started through `.bin` has to find the packages
// beside the name it was started by, not beside the file's other name in the cache.
import { closeSync, linkSync, mkdirSync, mkdtempSync, openSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = realpathSync(mkdtempSync(join(tmpdir(), "hard-linked-")));
const cache = join(root, "cache/tool");
const modules = join(root, "app/node_modules");
for (const folder of [cache, join(modules, "tool"), join(modules, "beside"), join(modules, ".bin")]) mkdirSync(folder, { recursive: true });

writeFileSync(join(cache, "package.json"), `{ "name": "tool", "type": "module" }`);
writeFileSync(join(cache, "cli.js"), `import { part } from "./part.js"; console.log(part, import.meta.path.replace(process.env.ROOT, ""));`);
writeFileSync(join(cache, "part.js"), `export { name as part } from "beside";`);
writeFileSync(join(modules, "beside/index.js"), `export const name = "found beside";`);
for (const file of ["package.json", "cli.js", "part.js"]) linkSync(join(cache, file), join(modules, "tool", file));
symlinkSync("../tool/cli.js", join(modules, ".bin/tool"));

const started = Bun.spawnSync([process.execPath, join(modules, ".bin/tool")], { env: { ...process.env, ROOT: root } });
console.log(started.stdout.toString().trim() || started.stderr.toString());

for (const name of [join(cache, "cli.js"), join(modules, "tool/cli.js"), join(modules, ".bin/tool")]) {
  const file = openSync(name, "r");
  console.log(readlinkSync(`/proc/self/fd/${file}`).replace(root, ""));
  closeSync(file);
}
rmSync(root, { recursive: true });
