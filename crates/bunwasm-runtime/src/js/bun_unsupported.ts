// The members of `Bun` that bun-wasm does not have. Each is there, so that an import of its name ends
// no program, and says at its first use why it cannot work. Bun has them as plain properties.
// `bun.js` has the names, and asks for a value when a program reads one.
(function (internal: BunWasm.Internal) {
  "use strict";
  const NO_CLIENT = "the client is written in Bun's native code, which is not part of this build";
  const FUNCTIONS: Readonly<Record<string, string>> = {
    SQL: NO_CLIENT,
    sql: NO_CLIENT,
    postgres: NO_CLIENT,
    RedisClient: NO_CLIENT,
    S3Client: NO_CLIENT,
    Image: "Bun's image codecs are not part of this build",
    FileSystemRouter: "Bun's router is written in native code, which is not part of this build",
    WebView: "a page cannot start and drive another browser",
    cron: "the scheduler and its parser are Bun's native code, and nothing outlives the page to run a job",
    Terminal: "Bun.Terminal is not part of this build",
    ModuleGraph: "the bundler's module graph is not part of this build",
    mmap: "this build does not expose file mappings to JavaScript",
    generateHeapSnapshot: "a browser gives a page no view of its heap",
  };
  const CLIENTS = ["redis", "s3"];
  /** The members that Bun gives to a function of the list above, or to an object of its own. */
  const MEMBERS: Readonly<Record<string, readonly string[]>> = {
    S3Client: ["delete", "exists", "file", "list", "presign", "size", "stat", "unlink", "write"],
    cron: ["parse", "remove"],
  };
  const OBJECTS: Readonly<Record<string, readonly [why: string, members: readonly string[]]>> = {
    secrets: ["a page has no access to the system's keychain", ["get", "set", "delete"]],
    FFI: ["WebAssembly cannot load native libraries", [
      "viewSource", "dlopen", "callback", "linkSymbols", "toBuffer", "toArrayBuffer", "closeCallback", "cfunction", "CString", "ptr", "read",
    ]],
  };

  const { thrower, throwers, unusable } = internal.require("unsupported");

  return function unsupportedMember(name: string): object {
    const what = `Bun.${name}`;
    if (CLIENTS.includes(name)) return unusable(what, NO_CLIENT);
    if (name in OBJECTS) {
      const [why, members] = OBJECTS[name];
      return throwers(what, why, members);
    }
    const why = FUNCTIONS[name];
    return Object.assign(thrower(what, why), throwers(what, why, MEMBERS[name] ?? []));
  };
})
