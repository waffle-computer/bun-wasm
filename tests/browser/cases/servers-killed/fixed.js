const name = process.argv[2];
Bun.serve({ port: 4100, fetch: () => new Response(`from ${name}`) });
require("node:fs").writeFileSync(`up-${name}`, "1");
