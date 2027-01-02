// The numbers behind the names of node:constants, node:http2, node:dns, node:zlib and node:module.
import constants from "node:constants";
import dns from "node:dns";
import http2 from "node:http2";
import module from "node:module";
import promises from "node:dns/promises";
const show = (title, table) => { for (const [key, value] of Object.entries(table).sort(([a], [b]) => (a < b ? -1 : 1))) console.log(title, key, String(value)); };
const plain = table => Object.fromEntries(Object.entries(table).filter(([, value]) => typeof value !== "function" && typeof value !== "object"));
show("constants", plain(constants));
show("http2", http2.constants);
show("dns", plain(dns));
show("dns/promises", plain(promises));
console.log(JSON.stringify(module.constants));
