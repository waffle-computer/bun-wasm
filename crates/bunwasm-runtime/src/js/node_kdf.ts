// node:crypto's scrypt and argon2: Bun's argument checks (src/runtime/node/node_crypto_binding.rs and
// src/js/node/crypto.ts) over the derivations of node_kdf.rs.
(function (internal: BunWasm.Internal) {
  "use strict";
  type Options = Record<string, unknown> | null | undefined;
  type Callback = (error: Error | null | undefined, key?: Uint8Array) => void;
  type Derive = () => Uint8Array;
  const UINT32_MAX = 2 ** 32 - 1;
  const INT32_MAX = 2 ** 31 - 1;
  const PARALLELISM_MAX = 2 ** 24 - 1;
  const Scrypt = { Cost: 16384, BlockSize: 8, Parallelization: 1, MaxMemory: 32 * 1024 * 1024 } as const;
  const Argon2 = { NonceLeast: 8, TagLeast: 4, MemoryPerLane: 8 } as const;
  const argon2Kinds = ["argon2d", "argon2i", "argon2id"];
  // The reasons of BoringSSL, in its words.
  const InvalidParams = {
    Parameters: "error:06000085:public key routines:OPENSSL_internal:INVALID_PARAMETERS",
    Memory: "error:06000084:public key routines:OPENSSL_internal:MEMORY_LIMIT_EXCEEDED",
  } as const;
  const { nodeCrypto } = internal.native;
  const checks = internal.require("node_checks");
  const { Buffer } = internal.require("buffer");
  const buffer = (bytes: Uint8Array) => Buffer.from(bytes.buffer as ArrayBuffer, bytes.byteOffset, bytes.byteLength);

  function bytesOf(value: unknown): Uint8Array | undefined {
    if (typeof value === "string") return internal.native.utf8Encode(value);
    if (ArrayBuffer.isView(value) && value.byteLength === 0) return new Uint8Array(0);
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer || value instanceof SharedArrayBuffer) return internal.toUint8(value).slice();
    return undefined;
  }

  /** Runs a derivation later, and its callback in the async context of the call. */
  function later(derive: Derive, callback: Callback, success: null | undefined) {
    const context = internal.native.getAsyncContext();
    const answer = (...values: Parameters<Callback>) => internal.runInContext(context, callback, undefined, values);
    internal.realTimers.setImmediate(() => {
      let key: Uint8Array;
      try {
        key = derive();
      } catch (error) {
        answer(error as Error);
        return;
      }
      answer(success, key);
    });
  }

  // --- scrypt ----------------------------------------------------------------

  function scryptInput(value: unknown, name: string): Uint8Array {
    const bytes = bytesOf(value);
    if (bytes) return bytes;
    const received = internal.require("bun_native_errors").received(value);
    throw Object.assign(new TypeError(`The "${name}" argument must be of type string, ArrayBuffer, Buffer, TypedArray, or DataView. Received ${received}`), { code: "ERR_INVALID_ARG_TYPE" });
  }

  function scryptNumber(value: unknown, name: string, most: number): number {
    if (typeof value !== "number") throw Object.assign(new TypeError(`The "${name}" property must be of type number, got ${typeof value}`), { code: "ERR_INVALID_ARG_TYPE" });
    checks.validateInteger(value, name, 0, most);
    return value;
  }

  /** An option that has two names, of which only one may be given. 0 means the default. */
  function scryptOption(options: Options, short: string, long: string, other: number): number {
    const [first, second] = [options?.[short], options?.[long]];
    if (first !== undefined && second !== undefined) {
      throw Object.assign(new TypeError(`Option "${short}" cannot be used in combination with option "${long}"`), { code: "ERR_INCOMPATIBLE_OPTION_PAIR" });
    }
    const given = first ?? second;
    if (given === undefined) return other;
    return scryptNumber(given, first === undefined ? long : short, UINT32_MAX) || other;
  }

  function invalidScrypt(cost: number, blockSize: number, lanes: number, memory: number): Error {
    const usable = cost > 1 && (cost & (cost - 1)) === 0 && lanes <= (2 ** 30 - 1) / blockSize;
    const reason = usable && 128 * blockSize * (cost + lanes + 2) > memory ? InvalidParams.Memory : InvalidParams.Parameters;
    return Object.assign(new RangeError(`Invalid scrypt params: ${reason}`), { code: "ERR_CRYPTO_INVALID_SCRYPT_PARAMS" });
  }

  function checkScrypt(password: unknown, salt: unknown, keylen: unknown, options: unknown): Derive {
    const secret = scryptInput(password, "password");
    const saltBytes = scryptInput(salt, "salt");
    const length = scryptNumber(keylen, "keylen", INT32_MAX);
    const given = options !== null && typeof options === "object" ? options as Options : undefined;
    const cost = scryptOption(given, "N", "cost", Scrypt.Cost);
    const blockSize = scryptOption(given, "r", "blockSize", Scrypt.BlockSize);
    const lanes = scryptOption(given, "p", "parallelization", Scrypt.Parallelization);
    const memory = given?.maxmem === undefined ? Scrypt.MaxMemory : scryptNumber(given.maxmem, "maxmem", Number.MAX_SAFE_INTEGER) || Scrypt.MaxMemory;
    if (!nodeCrypto.scryptValid(cost, blockSize, lanes, memory)) throw invalidScrypt(cost, blockSize, lanes, memory);
    return () => {
      const key = nodeCrypto.scrypt(secret, saltBytes, cost, blockSize, lanes, memory, length);
      if (!key) throw Object.assign(new Error("Scrypt failed"), { code: "ERR_CRYPTO_OPERATION_FAILED" });
      return buffer(key);
    };
  }

  function scryptSync(password: unknown, salt: unknown, keylen: unknown, options?: unknown) {
    return checkScrypt(password, salt, keylen, options)();
  }

  function scrypt(password: unknown, salt: unknown, keylen: unknown, options: unknown, callback?: unknown) {
    const done = typeof options === "function" ? options : callback;
    const derive = checkScrypt(password, salt, keylen, options);
    checks.validateFunction(done, "callback");
    // Bun's scrypt answers undefined where there is no error.
    later(derive, done as Callback, undefined);
  }

  // --- argon2 ----------------------------------------------------------------

  function argon2Input(value: unknown, name: string, least = 0): Uint8Array {
    const bytes = bytesOf(value);
    if (!bytes) throw checks.error("ERR_INVALID_ARG_TYPE", "TypeError", name, ["string", "ArrayBuffer", "Buffer", "TypedArray", "DataView"], value);
    checks.validateInteger(bytes.byteLength, `${name}.byteLength`, least, UINT32_MAX);
    return bytes;
  }

  function checkArgon2(algorithm: unknown, parameters: unknown): Derive {
    checks.validateString(algorithm, "algorithm");
    checks.validateOneOf(algorithm, "algorithm", argon2Kinds);
    checks.validateObject(parameters, "parameters");
    const { parallelism, tagLength, memory, passes, message, nonce, secret, associatedData } = parameters as Record<string, unknown>;
    const messageBytes = argon2Input(message, "parameters.message");
    const nonceBytes = argon2Input(nonce, "parameters.nonce", Argon2.NonceLeast);
    checks.validateInteger(parallelism, "parameters.parallelism", 1, PARALLELISM_MAX);
    checks.validateInteger(tagLength, "parameters.tagLength", Argon2.TagLeast, UINT32_MAX);
    checks.validateInteger(memory, "parameters.memory", Argon2.MemoryPerLane * (parallelism as number), UINT32_MAX);
    checks.validateUint32(passes, "parameters.passes", true);
    const secretBytes = argon2Input(secret ?? "", "parameters.secret");
    const associatedBytes = argon2Input(associatedData ?? "", "parameters.associatedData");
    const kind = argon2Kinds.indexOf(algorithm as string);
    return () => {
      const key = nodeCrypto.argon2(kind, messageBytes, nonceBytes, secretBytes, associatedBytes, parallelism as number, tagLength as number, memory as number, passes as number);
      if (!key) throw Object.assign(new Error("Argon2 derivation failed"), { code: "ERR_CRYPTO_OPERATION_FAILED" });
      return buffer(key);
    };
  }

  function argon2Sync(algorithm: unknown, parameters: unknown) {
    return checkArgon2(algorithm, parameters)();
  }

  function argon2(algorithm: unknown, parameters: unknown, callback: unknown) {
    const derive = checkArgon2(algorithm, parameters);
    checks.validateFunction(callback, "callback");
    later(derive, callback as Callback, null);
  }

  return { scrypt, scryptSync, argon2, argon2Sync };
})
