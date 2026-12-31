import { readdirSync, readFileSync } from "node:fs";
const names = readdirSync("dist").toSorted();
const code = names.filter(name => name.endsWith(".js")).map(name => readFileSync(`dist/${name}`, "utf8")).join("");
console.log(names.map(name => `${name} ${readFileSync(`dist/${name}`).length}`).join("\n"));
console.log(code.includes("Hello from webpack"), code.includes("shaken away"), readFileSync("dist/index.html", "utf8"));
