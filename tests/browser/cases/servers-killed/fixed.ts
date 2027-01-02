import { writeFileSync } from "node:fs";

const name = process.argv[2];
Bun.serve({ port: 4100, fetch: () => new Response(`from ${name}`) });
writeFileSync(`up-${name}`, "1");
