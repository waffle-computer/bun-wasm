// scrypt and argon2 of node:crypto: the derived bytes and what the arguments may be.
import * as crypto from "node:crypto";

const show = (name: string, run: () => unknown) => {
  try {
    const value = run();
    console.log(name, value instanceof Uint8Array ? Buffer.from(value).toString("hex") : value);
  } catch (error) {
    const { name: kind, code, message } = error as Error & { code?: string };
    console.log(name, "throws", kind, code, message);
  }
};
const argon = (type: string, more: object = {}) =>
  crypto.argon2Sync(type as "argon2id", { message: "password", nonce: Buffer.from("saltsaltsaltsalt"), parallelism: 1, tagLength: 32, memory: 64, passes: 2, ...more });

// The vectors of RFC 7914.
show("rfc 1", () => crypto.scryptSync("", "", 64, { N: 16, r: 1, p: 1 }));
show("rfc 2", () => crypto.scryptSync("password", "NaCl", 64, { N: 1024, r: 8, p: 16 }));
show("defaults", () => crypto.scryptSync("pleaseletmein", "SodiumChloride", 16));
show("long names", () => crypto.scryptSync("a", "b", 8, { cost: 32, blockSize: 2, parallelization: 3 } as object));
show("no bytes", () => crypto.scryptSync("a", "b", 0));
show("cost", () => crypto.scryptSync("a", "b", 8, { N: 3 }));
show("memory", () => crypto.scryptSync("a", "b", 8, { N: 1 << 17 }));
show("more memory", () => crypto.scryptSync("a", "b", 8, { N: 1 << 15, maxmem: 1 << 26 }));
show("length", () => crypto.scryptSync("a", "b", -1));
show("password", () => crypto.scryptSync(5 as never, "b", 8));
show("salt", () => crypto.scryptSync("a", undefined as never, 8));
show("both names", () => crypto.scryptSync("a", "b", 8, { N: 16, cost: 16 } as object));
show("callback", () => crypto.scrypt("a", "b", 8, undefined as never));

for (const type of ["argon2d", "argon2i", "argon2id"]) show(type, () => argon(type));
show("secret", () => argon("argon2id", { secret: "s", associatedData: Buffer.from("data") }));
show("lanes", () => argon("argon2id", { parallelism: 4, memory: 128, tagLength: 16 }));
show("type", () => argon("argon2"));
show("nonce", () => argon("argon2id", { nonce: "short" }));
show("tag", () => argon("argon2id", { tagLength: 3 }));
show("passes", () => argon("argon2id", { passes: 0 }));
show("little memory", () => argon("argon2id", { memory: 7 }));
show("message", () => argon("argon2id", { message: undefined }));

const later = await new Promise((resolve, reject) => { crypto.scrypt("a", "b", 8, { N: 16 }, (error, key) => error ? reject(error) : resolve(key)); });
show("later", () => later);
const argonLater = await new Promise((resolve, reject) => {
  crypto.argon2("argon2id", { message: "password", nonce: "saltsaltsaltsalt", parallelism: 1, tagLength: 8, memory: 64, passes: 1 }, (error: Error | null, key: Buffer) => error ? reject(error) : resolve(key));
});
show("argon2 later", () => argonLater);
