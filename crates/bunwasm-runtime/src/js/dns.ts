// Bun.dns, and the native resolver of Bun's own node:dns (`Resolver` of src/runtime/dns_jsc/dns.rs).
// Names are looked up by the C library, which knows /etc/hosts and asks the servers of
// /etc/resolv.conf. Records of other types need a DNS server that a page cannot reach: those queries
// fail as they do on a machine whose DNS servers do not answer.
(function (internal: BunWasm.Internal) {
  "use strict";

  type Family = 0 | 4 | 6;
  type AddressFamily = 4 | 6;
  type LookupResult = { address: string; family: AddressFamily };
  type Triple = [family: AddressFamily, address: string, port: number];
  type LookupOptions = { family?: Family | "IPv4" | "IPv6"; flags?: number };
  type Resolver = ReturnType<typeof resolver>;

  const Hint = { V4MAPPED: 8, ALL: 16, ADDRCONFIG: 32 } as const;
  const DNS_PORT = 53;
  const LOCAL_SERVER = "127.0.0.1";
  /** c-ares' codes and numbers for a server that cannot be reached, a name that is not known and an address that is none. */
  const Failure = {
    Refused: { code: "ECONNREFUSED", errno: 11 },
    NotFound: { code: "ENOTFOUND", errno: 4 },
    NotImplemented: { code: "ENOTIMP", errno: 5 },
  } as const;
  const RECORD_TYPES = ["A", "AAAA", "ANY", "CAA", "CNAME", "MX", "NAPTR", "NS", "PTR", "SOA", "SRV", "TXT"];
  const Families: Record<string, AddressFamily> = { A: 4, AAAA: 6 };

  let shared: Resolver | undefined;
  let bunInstance: object | undefined;

  /** Bun does its lookups beside the loop: the program stays alive for them, and hears of them in a later turn. */
  function later<Value>(work: () => Value): Promise<Value> {
    return new Promise((resolve, reject) => {
      internal.realTimers.setImmediate(() => {
        try { resolve(work()); } catch (error) { reject(error); }
      });
    });
  }

  function lookupNow(hostname: string, family: Family, hints: number): LookupResult[] {
    const found = internal.native.hostLookup(hostname, family, hints);
    if (typeof found === "number") throw internal.require("net").hostError(0, "getaddrinfo failed");
    return JSON.parse(found) as LookupResult[];
  }

  const familyOf = (family: LookupOptions["family"]): Family => {
    if (family === "IPv4") return 4;
    return family === "IPv6" ? 6 : family ?? 0;
  };

  function lookup(hostname: string, options: LookupOptions = {}): Promise<LookupResult[]> {
    const family = familyOf(options.family);
    return later(() => lookupNow(hostname, family, options.flags ?? 0));
  }

  function failure(syscall: string, hostname: string, { code, errno }: { code: string; errno: number }) {
    // Bun's own codes have this prefix, which its node:dns takes off.
    const error = Object.assign(new Error(`${syscall} ${code} ${hostname}`), { code: `DNS_${code}`, syscall, hostname, errno });
    error.name = "DNSException";
    return error;
  }

  function addresses(hostname: string, type: string): (LookupResult & { ttl: number })[] {
    try {
      // The C library tells no time to live: 0 says not to keep the answer.
      return lookupNow(hostname, Families[type], 0).map(found => ({ ...found, ttl: 0 }));
    } catch (error) {
      const isUnknown = (error as { code?: string }).code === Failure.NotFound.code;
      throw failure(syscallOf(type), hostname, isUnknown ? Failure.NotFound : Failure.Refused);
    }
  }

  const syscallOf = (type: string) => `query${type[0]}${type.slice(1).toLowerCase()}`;

  function query(hostname: string, type: string): Promise<unknown> {
    if (typeof hostname !== "string") throw internal.require("node_checks").error("ERR_INVALID_ARG_TYPE", "TypeError", "hostname", "string", hostname);
    return later(() => {
      if (type in Families) return addresses(hostname, type);
      throw failure(syscallOf(type), hostname, Failure.Refused);
    });
  }

  function linesOf(path: string): string[][] {
    try {
      const text = (internal.builtin("node:fs") as unknown as { readFileSync(path: string, encoding: "utf8"): string }).readFileSync(path, "utf8");
      return text.split("\n").map(line => line.replace(/#.*/, "").trim().split(/\s+/)).filter(words => words.length > 1);
    } catch {
      return [];
    }
  }

  const hostsOf = (address: string) => linesOf("/etc/hosts").filter(words => words[0] === address).flatMap(words => words.slice(1));

  function reverse(address: string): Promise<string[]> {
    const { isIP } = internal.require("net_address");
    if (isIP(address) === 0) return Promise.reject(failure("getHostByAddr", address, Failure.NotImplemented));
    return later(() => {
      const names = hostsOf(address);
      if (names.length === 0) throw failure("getHostByAddr", address, Failure.Refused);
      return names;
    });
  }

  /** getnameinfo(3): what has no name keeps its number. */
  function lookupService(address: string, port: number): Promise<[hostname: string, service: string]> {
    return later(() => {
      const service = linesOf("/etc/services").find(words => words[1] === `${port}/tcp`);
      return [hostsOf(address)[0] ?? address, service?.[0] ?? String(port)];
    });
  }

  function configuredServers(): Triple[] {
    const { isIP } = internal.require("net_address");
    const found = linesOf("/etc/resolv.conf").filter(words => words[0] === "nameserver" && isIP(words[1]) !== 0);
    const servers = found.length > 0 ? found.map(words => words[1]) : [LOCAL_SERVER];
    return servers.map(address => [isIP(address) as AddressFamily, address, DNS_PORT]);
  }

  function serverText([family, address, port]: Triple): string {
    if (port === DNS_PORT) return address;
    return family === 6 ? `[${address}]:${port}` : `${address}:${port}`;
  }

  function checkLocalAddress(address: string, families: Set<number>) {
    const family = internal.require("net_address").isIP(address);
    if (family === 0) throw Object.assign(new TypeError(`Invalid IP address: "${address}"`), { code: "ERR_INVALID_IP_ADDRESS" });
    if (families.has(family)) throw Object.assign(new TypeError(`Cannot specify two IPv${family} addresses.`), { code: "ERR_INVALID_ARG_TYPE" });
    families.add(family);
  }

  /** One of Bun's native resolvers. No query of one stays open, so there is none to cancel. */
  function resolver() {
    let servers: Triple[] | undefined;
    const records = RECORD_TYPES.filter(type => !(type in Families)).map(type => [
      `resolve${type[0]}${type.slice(1).toLowerCase()}`,
      (hostname: string) => query(hostname, type),
    ]);
    return {
      ...Object.fromEntries(records) as Record<string, (hostname: string) => Promise<unknown>>,
      resolve(hostname: string, type = "A") {
        const name = type.toUpperCase();
        if (!RECORD_TYPES.includes(name)) {
          const message = `The property "record" is invalid. Expected one of: ${RECORD_TYPES.join(", ")}, received type string ('${type}')`;
          throw Object.assign(new TypeError(message), { code: "ERR_INVALID_ARG_VALUE" });
        }
        return query(hostname, name);
      },
      reverse,
      lookupService,
      getServers: () => (servers ??= configuredServers()).map(serverText),
      setServers(next: Triple[]) { servers = next; },
      setLocalAddress(first: string, second?: string) {
        const families = new Set<number>();
        checkLocalAddress(first, families);
        if (second !== undefined) checkLocalAddress(second, families);
      },
      cancel() {},
    };
  }

  function bun(): object {
    if (bunInstance) return bunInstance;
    shared = resolver();
    const { setLocalAddress: _setLocalAddress, cancel: _cancel, ...queries } = shared;
    bunInstance = {
      lookup,
      ...queries,
      // The page keeps the browser's own cache of names, which it tells nothing of.
      prefetch() {},
      getCacheStats: () => ({ cacheHitsCompleted: 0, cacheHitsInflight: 0, cacheMisses: 0, size: 0, errors: 0, totalCount: 0 }),
      ...Hint,
    };
    return bunInstance;
  }

  return { bun, resolver };
})
