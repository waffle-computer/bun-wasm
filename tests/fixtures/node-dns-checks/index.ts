// The settings, checks and errors of Bun's node:dns. It sends no query.
import * as dns from "node:dns"; import * as dp from "node:dns/promises";
console.log(Object.keys(dns).sort().join(" ")); console.log(Object.keys(dp).sort().join(" "));
console.log(Object.keys(Bun.dns).sort().join(" "));
const show = e => e?.name ? [e.name, e.message, e.code, e.errno, e.syscall, e.hostname].join(" | ") : JSON.stringify(e);
const t = async (n, f) => { try { console.log(n, JSON.stringify(await f())); } catch (e) { console.log(n, "throws", show(e)); } };
const servers = dns.getServers();
dns.setServers(servers); // The ones that are set already. Others: unsupported-names-say-so.
console.log(servers.length > 0, String(dns.getServers()) === String(servers));
for (const type of ["BOGUS", 5]) await t("resolve " + type, () => dp.resolve("example.com", type as string));
await t("lookup all", () => dp.lookup("localhost", { family: 4, all: true }));
await t("lookup", () => dp.lookup("localhost", "x")); await t("lookup", () => dp.lookup(3)); await t("lookup", () => dp.lookup("localhost", 5)); await t("lookup", () => dp.lookup("a", {hints: 3})); await t("lookup", () => dp.lookup("a", {order: "x"}));await t("lookup", () => dp.lookup("a", {all: 1}));
const r = new dns.Resolver({ timeout: 100, tries: 1 }); await t("r", () => r.getServers().length >= 0); await t("r", () => (r.setServers(servers), String(r.getServers()) === String(servers)));
await t("cancel", () => r.cancel());
await t("bad", () => r.setServers(["x"])); await t("bad", () => new dns.Resolver({ timeout: "x" })); await t("bad", () => r.resolve4("a")); await t("bad", () => r.resolve4(1, () => {}));
await t("local", () => r.setLocalAddress("0.0.0.0", "::")); await t("local", () => r.setLocalAddress(1)); await t("local", () => r.setLocalAddress("bad"));
await t("order", () => (dns.setDefaultResultOrder("ipv4first"), dns.getDefaultResultOrder())); await t("order", () => dns.setDefaultResultOrder("x"));
const rp = new dp.Resolver(); await t("rp", () => (rp.setServers(servers), String(rp.getServers()) === String(servers)));
await t("prefetch", () => Bun.dns.prefetch("localhost"));
await t("reverse", () => dp.reverse("x")); await t("service", () => dp.lookupService("x", 80)); await t("service", () => dp.lookupService("127.0.0.1", 99999));
