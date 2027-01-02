import { expect, test } from "bun:test";
import { isIP } from "node:net";
import { runInThisContext } from "node:vm";
import { runtimeInternal } from "./runtime-module";

let failure = "";
const calls: { hostname: string; family: number; hints: number }[] = [];
function refuse(code: string, hostname: string): number {
  failure = JSON.stringify({ name: "Error", message: `getaddrinfo ${code} ${hostname}`, code, syscall: "getaddrinfo", hostname });
  return -1;
}
const internal = runtimeInternal({
  native: {
    // Bun's node:dns asks the global `Bun.dns`, which is ours in a page.
    evalBuiltin: (source: string) => runInThisContext(`(function (Bun) { const factory = ${source}\nreturn factory; })`)({ dns: bunDns() }),
    hostLookup(hostname: string, family: 0 | 4 | 6, hints: number) {
      calls.push({ hostname, family, hints });
      if (hostname === "missing.example" || family === 4) return refuse("ENOTFOUND", hostname);
      return JSON.stringify([
        { address: "::1", family: 6 },
        { address: "127.0.0.1", family: 4 },
      ]);
    },
  },
  modules: {
    net_address: { isIP },
    net: { hostError(handle: number) { expect(handle).toBe(0); return Object.assign(new Error(), JSON.parse(failure)); } },
  },
  realTimers: { setImmediate },
});
const bunDns = () => (internal.require("dns") as { bun(): object }).bun();
const loader = internal.require("bun_builtins") as { require(name: string): typeof import("node:dns") };
const dns = loader.require("node:dns");
// The tests give what the types of Node do not allow.
type Lookup = (...args: unknown[]) => unknown;
const lookup = dns.lookup as Lookup;
const promises = dns.promises as unknown as { lookup(...args: unknown[]): Promise<unknown> };

function callbackLookup(...args: unknown[]): Promise<unknown[]> {
  return new Promise(resolve => lookup(...args, (...result: unknown[]) => resolve(result)));
}

test("DNS modules share the promise facade and preserve Bun lookup ordering", async () => {
  expect(loader.require("node:dns/promises") as unknown).toBe(dns.promises);
  expect(await promises.lookup("host.example")).toEqual({ address: "::1", family: 6 });
  expect(await promises.lookup("localhost", { all: true, verbatim: true })).toEqual([
    { address: "::1", family: 6 },
    { address: "127.0.0.1", family: 4 },
  ]);
  expect(await promises.lookup("localhost", { all: true, verbatim: false })).toEqual([
    { address: "127.0.0.1", family: 4 },
    { address: "::1", family: 6 },
  ]);
});

test("DNS overloads keep literals local and map hints to the backing flags", async () => {
  calls.length = 0;
  expect(await promises.lookup("127.0.0.1", 6)).toEqual({ address: "127.0.0.1", family: 4 });
  expect(await promises.lookup("host.example")).toEqual({ address: "::1", family: 6 });
  expect(await promises.lookup("host.example", { hints: dns.ADDRCONFIG })).toEqual({ address: "::1", family: 6 });
  expect(await callbackLookup("::1", { all: true })).toEqual([null, [{ address: "::1", family: 6 }]]);
  expect(calls).toEqual([{ hostname: "host.example", family: 0, hints: 0 }, { hostname: "host.example", family: 0, hints: dns.ADDRCONFIG }]);
});

test("DNS validation and backing failures retain structured errors", async () => {
  expect(() => promises.lookup({}, 4)).toThrow(/hostname/);
  expect(() => promises.lookup("localhost", { all: "yes" })).toThrow(/options.all/);
  expect(await promises.lookup("", { family: null })).toEqual({ address: null, family: 4 });
  await expect(promises.lookup("host.example", { family: 4 })).rejects.toMatchObject({ code: "ENOTFOUND", syscall: "getaddrinfo" });
  await expect(new Promise(resolve => lookup("missing.example", (...result: unknown[]) => resolve(result)))).resolves.toEqual([
    expect.objectContaining({ code: "ENOTFOUND", syscall: "getaddrinfo" }),
    undefined,
    undefined,
  ]);
});


for (const kind of ["callback", "promise"]) test(`${kind} lookup rejects unknown hints before literals or provider calls`, () => {
  calls.length = 0;
  for (const hostname of ["127.0.0.1", "localhost"]) {
    const attempt = kind === "callback"
      ? () => lookup(hostname, { hints: 1 }, () => {})
      : () => promises.lookup(hostname, { hints: 1 });
    expect(attempt).toThrow(expect.objectContaining({ code: "ERR_INVALID_ARG_VALUE" }));
  }
  expect(calls).toEqual([]);
});

test.each(["", null, undefined, false, 0])("falsy host %p answers null and all results without a query", async hostname => {
  calls.length = 0;
  expect(await callbackLookup(hostname)).toEqual([null, null, 4]);
  expect(await callbackLookup(hostname, { all: true })).toEqual([null, []]);
  expect(await promises.lookup(hostname)).toEqual({ address: null, family: 4 });
  expect(calls).toEqual([]);
});

test("a resolver with servers of its own is refused, and answers nothing from the system instead", async () => {
  calls.length = 0;
  const resolver = new dns.promises.Resolver({ tries: 1 });
  expect(() => resolver.setServers(["127.0.0.1:1"])).toThrow(expect.objectContaining({ code: "ERR_NOT_SUPPORTED_IN_WASM" }));
  expect(() => dns.setServers(["127.0.0.1:1"])).toThrow(expect.objectContaining({ code: "ERR_NOT_SUPPORTED_IN_WASM" }));
  expect(resolver.getServers()).not.toContain("127.0.0.1:1");
  resolver.setServers(resolver.getServers());
  await expect(resolver.resolveMx("host.example")).rejects.toMatchObject({ code: "ERR_NOT_SUPPORTED_IN_WASM" });
  expect(calls).toEqual([]);
});
