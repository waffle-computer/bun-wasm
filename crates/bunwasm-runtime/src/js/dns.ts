// Bun.dns, and the native resolver of Bun's own node:dns (`Resolver` of src/runtime/dns_jsc/dns.rs).
// Names are looked up by the C library, which knows /etc/hosts and asks the servers of
// /etc/resolv.conf. A page reaches no DNS server by itself: what would need one (records of other types,
// the name of an address that no file knows, servers of the program's own choice) says so.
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
  const LARGEST_PORT = 65535;
  const LOCAL_SERVER = "127.0.0.1";
  const NO_SERVER = "a page reaches no DNS server by itself";
  /** A socket with one of these takes whatever address the system chooses. */
  const ANY_ADDRESS = ["0.0.0.0", "::"];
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

  const unsupported = (what: string) => internal.require("unsupported").error(what, NO_SERVER);

  function failure(syscall: string, hostname: string, { code, errno }: { code: string; errno: number }) {
    // Bun's own codes have this prefix, which its node:dns takes off.
    const error = Object.assign(new Error(`${syscall} ${code} ${hostname}`), { code: `DNS_${code}`, syscall, hostname, errno });
    error.name = "DNSException";
    return error;
  }

  function addresses(hostname: string, type: string): { address: string; ttl: number }[] {
    try {
      // The C library tells no time to live: 0 says not to keep the answer.
      return lookupNow(hostname, Families[type], 0).map(({ address }) => ({ address, ttl: 0 }));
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
      throw unsupported(`A DNS query for ${type} records`);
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
      if (names.length === 0) throw unsupported("dns.reverse() of an address that is not in /etc/hosts");
      return names;
    });
  }

  function lookupService(address: string, port: number): Promise<[hostname: string, service: string]> {
    return later(() => {
      const service = linesOf("/etc/services").find(words => words[1] === `${port}/tcp`);
      const [name] = hostsOf(address);
      if (name === undefined) throw unsupported("dns.lookupService() of an address that is not in /etc/hosts");
      return [name, service?.[0] ?? String(port)];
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

  /** Queries take the system's way, so only its own servers can be set. */
  function checkServers(servers: readonly Triple[]) {
    const isConfigured = String(servers.map(serverText)) === String(configuredServers().map(serverText));
    if (!isConfigured) throw unsupported("dns.setServers() with other servers than those of /etc/resolv.conf");
  }

  function checkLocalAddress(address: string, families: Set<number>) {
    const family = internal.require("net_address").isIP(address);
    if (family === 0) throw Object.assign(new TypeError(`Invalid IP address: "${address}"`), { code: "ERR_INVALID_IP_ADDRESS" });
    if (families.has(family)) throw Object.assign(new TypeError(`Cannot specify two IPv${family} addresses.`), { code: "ERR_INVALID_ARG_TYPE" });
    families.add(family);
  }

  /** One of Bun's native resolvers. No query of one stays open, so there is none to cancel. */
  function resolver() {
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
      getServers: () => configuredServers().map(serverText),
      setServers: checkServers,
      setLocalAddress(first: string, second?: string) {
        const families = new Set<number>();
        checkLocalAddress(first, families);
        if (second !== undefined) checkLocalAddress(second, families);
        if (![first, second ?? first].every(address => ANY_ADDRESS.includes(address))) throw unsupported("dns.Resolver#setLocalAddress() with an address of its own");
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
      // The names are kept outside the program, which hears nothing of it. A hint may go unused; numbers may not be made up.
      prefetch(hostname?: unknown, port?: unknown) {
        if (typeof hostname !== "string") throw internal.require("bun_extras").invalidArgument("hostname must be a string");
        if (port !== undefined) internal.require("node_checks").validateInteger(port, "port", 0, LARGEST_PORT);
      },
      getCacheStats(): never {
        throw internal.require("unsupported").error("Bun.dns.getCacheStats", "the names are kept outside the program, which hears nothing of it");
      },
      ...Hint,
    };
    return bunInstance;
  }

  return { bun, resolver };
})
