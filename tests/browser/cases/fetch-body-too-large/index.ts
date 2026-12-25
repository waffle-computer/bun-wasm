// The page holds the bodies of its requests in memory, so it has a limit for them. Nothing is sent beyond it.
const MIB = 1024 * 1024;
const LIMIT_MIB = 256;
const body = new Uint8Array((LIMIT_MIB + 1) * MIB);
await fetch("https://example.test/", { method: "POST", body }).catch(({ name, code, message }) => console.log(name, code, message));
