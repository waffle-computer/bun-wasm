// The certificate lists and the small helpers of node:tls, from Bun's src/js/node/tls.ts
// (docs/bun-patches/node-tls-names.md).
(function (internal: BunWasm.Internal) {
  "use strict";
  type Material = string | Uint8Array;
  const { Buffer } = internal.require("buffer");
  const checks = internal.require("node_checks");
  const { error } = checks;
  const PEM_LINE = 64;
  const PEM_BLOCK = /-----BEGIN (?:X509 )?CERTIFICATE-----[\s\S]+?-----END (?:X509 )?CERTIFICATE-----/g;
  const MAX_PROTOCOL_BYTES = 255;
  const TLS13_CIPHERS = ["tls_aes_128_gcm_sha256", "tls_aes_256_gcm_sha384", "tls_chacha20_poly1305_sha256"] as const;
  // The names that Bun lists for the cipher suites of its BoringSSL.
  const CIPHERS = [
    "aes128-gcm-sha256", "aes128-sha", "aes256-gcm-sha384", "aes256-sha", "des-cbc3-sha", "ecdhe-ecdsa-aes128-gcm-sha256",
    "ecdhe-ecdsa-aes128-sha", "ecdhe-ecdsa-aes128-sha256", "ecdhe-ecdsa-aes256-gcm-sha384", "ecdhe-ecdsa-aes256-sha",
    "ecdhe-ecdsa-chacha20-poly1305", "ecdhe-psk-aes128-cbc-sha", "ecdhe-psk-aes256-cbc-sha", "ecdhe-psk-chacha20-poly1305",
    "ecdhe-rsa-aes128-gcm-sha256", "ecdhe-rsa-aes128-sha", "ecdhe-rsa-aes128-sha256", "ecdhe-rsa-aes256-gcm-sha384",
    "ecdhe-rsa-aes256-sha", "ecdhe-rsa-chacha20-poly1305", "psk-aes128-cbc-sha", "psk-aes256-cbc-sha",
  ] as const;

  // Where the systems keep their certificates, from Bun's src/runtime/socket/system_certs.rs.
  const SYSTEM_BUNDLES = [
    "/etc/ssl/certs/ca-certificates.crt", "/etc/pki/tls/certs/ca-bundle.crt", "/etc/ssl/ca-bundle.pem", "/etc/pki/tls/cert.pem",
    "/etc/pki/ca-trust/extracted/pem/tls-ca-bundle.pem", "/etc/ssl/cert.pem", "/usr/local/etc/openssl/cert.pem",
    "/usr/local/share/ca-certificates/ca-certificates.crt",
  ] as const;
  const SYSTEM_FOLDERS = [
    "/etc/ssl/certs", "/etc/pki/tls/certs", "/usr/share/ca-certificates", "/usr/local/share/certs", "/etc/openssl/certs", "/var/ssl/certs",
    "/usr/local/etc/openssl/certs", "/System/Library/OpenSSL/certs",
  ] as const;

  let bundled: readonly string[] | undefined;
  let system: readonly string[] | undefined;
  let extra: readonly string[] | undefined;
  let chosen: readonly string[] | undefined;

  function pem(der: Uint8Array): string {
    const text = Buffer.from(der.buffer, der.byteOffset, der.byteLength).toString("base64");
    const lines = text.match(new RegExp(`.{1,${PEM_LINE}}`, "g")) ?? [];
    return ["-----BEGIN CERTIFICATE-----"].concat(lines, "-----END CERTIFICATE-----").join("\n");
  }

  const roots = () => bundled ??= Object.freeze(internal.native.tlsRoots().map(pem));

  /** The certificates that OpenSSL can read; the others are left out, as in Bun. */
  function parse(inputs: readonly Material[]): readonly string[] {
    const { X509Certificate } = internal.builtin("node:crypto") as unknown as BunWasm.Tls.Crypto;
    const blocks = inputs.flatMap(input => (typeof input === "string" ? input : Buffer.from(input).toString("latin1")).match(PEM_BLOCK) ?? []);
    const readable = blocks.flatMap(block => {
      try {
        return [pem(new X509Certificate(Buffer.from(block)).raw)];
      } catch {
        return [];
      }
    });
    return Array.from(new Set(readable));
  }

  function extras(): readonly string[] {
    if (extra) return extra;
    const path = globalThis.process.env?.NODE_EXTRA_CA_CERTS;
    extra = Object.freeze(path ? parse([internal.native.readFileUtf8(path)]) : []);
    return extra;
  }

  /** The files of the program's own system. The browser doesn't list the certificates that it trusts itself. */
  function systems(): readonly string[] {
    if (system) return system;
    const fs = internal.builtin("node:fs") as unknown as {
      readFileSync(path: string): Uint8Array;
      readdirSync(path: string): string[];
      statSync(path: string, options: { throwIfNoEntry: false }): { isFile(): boolean } | undefined;
    };
    const orNone = <Value>(read: () => Value[]): Value[] => {
      try {
        return read();
      } catch {
        return []; // Bun passes over what it can't read.
      }
    };
    const isFile = (path: string) => orNone(() => [fs.statSync(path, { throwIfNoEntry: false })])[0]?.isFile();
    const filesOf = (folder: string) => {
      const names = orNone(() => fs.readdirSync(folder));
      names.sort();
      return names.map(name => `${folder}/${name}`).filter(isFile);
    };
    const { SSL_CERT_FILE, SSL_CERT_DIR } = globalThis.process.env ?? {};
    const bundles = SSL_CERT_FILE === undefined ? SYSTEM_BUNDLES : [SSL_CERT_FILE];
    const folders = SSL_CERT_DIR === undefined ? SYSTEM_FOLDERS : SSL_CERT_DIR.split(":").filter(folder => folder !== "");
    const paths = (bundles as readonly string[]).concat(folders.flatMap(filesOf));
    system = Object.freeze(parse(paths.flatMap(path => orNone(() => [fs.readFileSync(path)]))));
    return system;
  }

  function getCACertificates(type: unknown = "default"): readonly string[] {
    checks.validateString(type, "type");
    if (type === "default") return chosen ? chosen.slice() : Object.freeze(roots().concat(extras()));
    if (type === "bundled") return roots();
    if (type === "extra") return extras();
    if (type === "system") return systems();
    throw error("ERR_INVALID_ARG_VALUE", "TypeError", "type", type);
  }

  function setDefaultCACertificates(certs: unknown): void {
    if (!Array.isArray(certs)) {
      throw Object.assign(new TypeError(`The "certs" argument must be an instance of Array. Received ${internal.describe(certs)}`), { code: "ERR_INVALID_ARG_TYPE" });
    }
    const inputs = certs.map((cert: unknown, index) => {
      if (typeof cert === "string") return cert;
      if (ArrayBuffer.isView(cert)) return internal.toUint8(cert);
      throw error("ERR_INVALID_ARG_TYPE", "TypeError", `certs[${index}]`, "string or an instance of ArrayBufferView", cert);
    });
    const parsed = parse(inputs);
    if (parsed.length === 0 && inputs.length > 0) throw error("ERR_CRYPTO_OPERATION_FAILED", "Error", "No valid certificates found in the provided array");
    chosen = parsed;
  }

  function protocolList(protocols: readonly string[]): Uint8Array {
    return Buffer.concat(protocols.flatMap((protocol, index) => {
      const bytes = Buffer.from(protocol);
      if (bytes.length <= MAX_PROTOCOL_BYTES) return [Buffer.from([bytes.length]), bytes];
      throw Object.assign(new RangeError(
        `The byte length of the protocol at index ${index} exceeds the maximum length. It must be <= ${MAX_PROTOCOL_BYTES}. Received ${bytes.length}`,
      ), { code: "ERR_OUT_OF_RANGE" });
    }));
  }

  function convertALPNProtocols(protocols: unknown, out: { ALPNProtocols?: Uint8Array }): void {
    if (Array.isArray(protocols)) out.ALPNProtocols = protocolList(protocols);
    else if (ArrayBuffer.isView(protocols)) out.ALPNProtocols = Buffer.from(internal.toUint8(protocols));
  }

  return {
    roots, getCACertificates, setDefaultCACertificates, convertALPNProtocols,
    /** What setDefaultCACertificates() put in the place of the bundled roots. */
    chosen: () => chosen,
    getCiphers() {
      const names = (TLS13_CIPHERS as readonly string[]).concat(CIPHERS);
      names.sort();
      return names;
    },
    parseCertString() { (internal.require("bun_builtins").require("internal:shared") as { throwNotImplemented(name: string): never }).throwNotImplemented("Not implemented"); },
  };
})
