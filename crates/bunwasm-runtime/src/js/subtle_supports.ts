// SubtleCrypto.supports(), after Bun's (WebKit's CryptoAlgorithmRegistry and SubtleCrypto.cpp): whether an
// operation takes an algorithm with these parameters. It reads names and parameters, and runs nothing.
(function (internal: BunWasm.Internal) {
  "use strict";
  type Algorithm = { name: string; length?: unknown } & Record<string, unknown>;
  /** The parameters that an operation needs, by the name of an algorithm. */
  type Needs = Readonly<Record<string, readonly string[]>>;
  const BITS_PER_BYTE = 8;
  const X25519_BITS = 256;

  const forEach = (names: readonly string[], fields: readonly string[] = []): Needs => Object.fromEntries(names.map(name => [name, fields]));
  const AES = ["AES-CBC", "AES-CTR", "AES-GCM", "AES-KW"];
  const RSA = ["RSA-OAEP", "RSASSA-PKCS1-v1_5", "RSA-PSS"];
  const encapsulation = forEach(["ML-KEM-768", "ML-KEM-1024"]);
  const signatures = forEach(["Ed25519", "ML-DSA-44", "ML-DSA-65", "ML-DSA-87"]);
  const hashes = forEach(["SHA-1", "SHA-256", "SHA-384", "SHA-512", "SHA3-256", "SHA3-384", "SHA3-512"]);
  const ciphers: Needs = { "AES-CBC": ["iv"], "AES-CTR": ["counter", "length"], "AES-GCM": ["iv"], "ChaCha20-Poly1305": ["iv"], "RSA-OAEP": [] };
  const signing: Needs = { "RSASSA-PKCS1-v1_5": [], "RSA-PSS": ["saltLength"], ECDSA: ["hash"], HMAC: [], ...signatures };
  const derivation: Needs = { X25519: ["public"], HKDF: ["hash", "salt", "info"], PBKDF2: ["hash", "salt", "iterations"] };
  const keyPairs: Needs = { ...forEach(RSA, ["hash"]), ...forEach(["ECDSA", "ECDH"], ["namedCurve"]), X25519: [], ...signatures, ...encapsulation };
  const exported: Needs = { ...keyPairs, ...forEach(AES), "ChaCha20-Poly1305": [], HMAC: ["hash"] };
  const imported: Needs = { ...exported, HKDF: [], PBKDF2: [] };
  const generated: Needs = { ...exported, ...forEach(AES, ["length"]), ...forEach(RSA, ["hash", "modulusLength", "publicExponent"]) };
  const wrapping: Needs = { ...ciphers, "AES-KW": [] };
  /** The keys whose length an algorithm gives. */
  const derived: Needs = { ...forEach(AES, ["length"]), "ChaCha20-Poly1305": [], HMAC: ["hash"] };

  function read(value: unknown, isHash = false): Algorithm | undefined {
    try {
      return (internal.crypto as unknown as { algorithm(value: unknown, isHash: boolean): object }).algorithm(value, isHash) as Algorithm;
    } catch {
      return undefined;
    }
  }

  function takes(needs: Needs, algorithm: Algorithm | undefined): boolean {
    if (!algorithm || !Object.hasOwn(needs, algorithm.name)) return false;
    return needs[algorithm.name].every(field => algorithm[field] !== undefined);
  }

  function takesBits({ name }: Algorithm, length: unknown): boolean {
    const isUnset = length === undefined || length === null;
    if (name === "X25519") return isUnset || Math.trunc(Number(length)) <= X25519_BITS;
    const bits = isUnset ? 0 : Math.trunc(Number(length));
    return bits > 0 && bits % BITS_PER_BYTE === 0;
  }

  type Check = (algorithm: Algorithm, extra: unknown) => boolean;
  const only = (needs: Needs): Check => algorithm => takes(needs, algorithm);
  const withKey = (needs: Needs, keys: Needs): Check => (algorithm, extra) => takes(needs, algorithm) && takes(keys, read(extra));
  const checks: Readonly<Record<string, Check>> = {
    encrypt: only(ciphers),
    decrypt: only(ciphers),
    sign: only(signing),
    verify: only(signing),
    digest: only(hashes),
    generateKey: algorithm => takes(generated, algorithm) && !(algorithm.name === "HMAC" && algorithm.length === 0),
    importKey: only(imported),
    exportKey: only(exported),
    getPublicKey: only(keyPairs),
    deriveKey: withKey(derivation, derived),
    deriveBits: (algorithm, length) => takes(derivation, algorithm) && takesBits(algorithm, length),
    wrapKey: withKey(wrapping, exported),
    unwrapKey: withKey(wrapping, imported),
    encapsulateBits: only(encapsulation),
    decapsulateBits: only(encapsulation),
    encapsulateKey: withKey(encapsulation, imported),
    decapsulateKey: withKey(encapsulation, imported),
  };

  return function supports(operation: string, algorithm: unknown, extra: unknown): boolean {
    if (!Object.hasOwn(checks, operation)) return false;
    const found = read(algorithm, operation === "digest");
    return found !== undefined && checks[operation](found, extra);
  };
})
