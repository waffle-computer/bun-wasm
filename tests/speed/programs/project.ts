/** Writes a project with as many modules as argument 1 says, in 20 folders, and a package for each tenth. Its entry prints the sum. */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";

const FOLDERS = 20;
const EACH_PACKAGE = 10;
const root = "/tmp/many";
const count = Number(process.argv[2]);

/** Every import leaves out the extension, as projects do, so that the loader has to try. */
function sourceOf(i: number): string {
  const next = [i * 2 + 1, i * 2 + 2].filter(n => n < count);
  const usesPackage = i % EACH_PACKAGE === 0;
  const imports = next.map(n => `import { value as v${n} } from "../part${n % FOLDERS}/module${n}";`)
    .concat(usesPackage ? [`import { name } from "pkg${i / EACH_PACKAGE}";`] : []);
  const sum = [`own.size`].concat(next.map(n => `v${n}`), usesPackage ? ["name.length * 0"] : []).join(" + ");
  return imports.concat(`interface Shape${i} { readonly size: number }`, `const own: Shape${i} = { size: ${i} };`, `export const value: number = ${sum};`, "").join("\n");
}

rmSync(root, { recursive: true, force: true });
for (let i = 0; i < count; i++) {
  const folder = `${root}/src/part${i % FOLDERS}`;
  mkdirSync(folder, { recursive: true });
  writeFileSync(`${folder}/module${i}.ts`, sourceOf(i));
}
for (let i = 0; i < count / EACH_PACKAGE; i++) {
  const folder = `${root}/node_modules/pkg${i}`;
  mkdirSync(`${folder}/lib`, { recursive: true });
  writeFileSync(`${folder}/package.json`, JSON.stringify({ name: `pkg${i}`, version: "1.0.0", main: "lib/index" }));
  writeFileSync(`${folder}/lib/index.js`, `exports.name = "pkg${i}";\n`);
}
writeFileSync(`${root}/index.ts`, 'import { value } from "./src/part0/module0";\nconsole.log(value);\n');
