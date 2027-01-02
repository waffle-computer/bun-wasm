// node:module: what Bun adds to the Module class (src/jsc/modules/NodeModuleModule.cpp).
(function (internal: BunWasm.Internal) {
  "use strict";
  type Parent = { id?: string; filename?: string | null; paths?: string[] } | null | undefined;
  type ModuleClass = { new(id: string, parent?: unknown): { paths: string[] }; [name: string]: unknown };
  const { native } = internal;
  const prefixOnly = internal.prefixOnlyBuiltins;
  /** What Bun lists of the modules without the `node:` prefix. The packages it replaces are not all in it. */
  const listed = ["bun", "bun:ffi", "bun:jsc", "bun:sqlite", "bun:test", "undici", "ws"];
  const FileKind = { Missing: -1, File: 0, Directory: 1 } as const;

  const factories = internal.builtinFactories;
  const has = (id: string) => Object.prototype.hasOwnProperty.call(factories, id);
  const bareNames = Object.keys(factories).filter(id => id.startsWith("node:") && id !== "node:stream/iter").map(id => id.slice("node:".length));
  const builtinModules = bareNames.filter(name => !prefixOnly.includes(name)).concat(listed, "node:sqlite");
  builtinModules.sort();

  function isBuiltin(name: unknown): boolean {
    if (typeof name !== "string") return false;
    if (prefixOnly.includes(name) || name === "stream/iter" || name === "node:stream/iter") return false;
    return listed.includes(name) || has(name.startsWith("node:") || name.startsWith("bun:") ? name : `node:${name}`);
  }

  function createRequire(filename: unknown) {
    const isUrl = filename instanceof URL || String(filename).startsWith("file:");
    const path = isUrl ? internal.require("node_url").fileURLToPath(filename as string | URL) : String(filename);
    return internal.makeRequire(path.endsWith("/") ? `${path}noop.js` : path);
  }

  const Module = internal.Module as unknown as ModuleClass;
  const loaders = Object.fromEntries([".js", ".json", ".node", ".ts", ".cts", ".mjs", ".mts"].map(name => [name, (_module: unknown, _filename: string) => {}]));

  function lookupPaths(request: string, parent: Parent): string[] | null {
    if (isBuiltin(request)) return null;
    const relative = request.startsWith("./") || request.startsWith("../");
    if (!relative) return parent?.paths ?? [];
    return [parent?.filename ? internal.require("path").dirname(parent.filename) : "."];
  }

  function kindOf(path: string): number {
    const stats = (internal.builtin("node:fs") as unknown as { statSync(path: string, options: object): unknown }).statSync(path, { throwIfNoEntry: false }) as { isDirectory(): boolean } | undefined;
    if (!stats) return FileKind.Missing;
    return stats.isDirectory() ? FileKind.Directory : FileKind.File;
  }

  function findPath(request: string, paths?: readonly string[]): string | false {
    if (request.startsWith("/")) return request;
    const { join } = internal.builtin("node:path") as { join(...parts: string[]): string };
    return (paths ?? []).map(folder => join(folder, request)).find(path => kindOf(path) === FileKind.File) ?? false;
  }

  Object.assign(Module, {
    _cache: internal.moduleCache,
    _debug: {},
    _extensions: loaders,
    _findPath: findPath,
    _initPaths() {},
    // Bun's answers undefined whatever the request; a program that calls this wants the module.
    _load: (request: string, parent?: Parent) => internal.makeRequire(parent?.filename || `${native.cwd()}/`)(request),
    _nodeModulePaths: (folder: string) => new Module(`${folder}/x`, null).paths,
    _pathCache: Object.create(null),
    _preloadModules() {},
    _resolveFilename: (request: string, parent?: Parent) => native.resolve(request, parent?.filename || `${native.cwd()}/`, true),
    _resolveLookupPaths: lookupPaths,
    _stat: kindOf,
    builtinModules,
    createRequire,
    findSourceMap: () => undefined,
    globalPaths: [],
    isBuiltin,
    register() {},
    runMain(path?: string, _callback?: unknown) { return internal.runMain?.(path ?? process.argv?.[1] ?? ""); },
    syncBuiltinESMExports() {},
    wrap: (code: string) => `(function (exports, require, module, __filename, __dirname) { ${code}\n});`,
    wrapper: ["(function(exports,require,module,__filename,__dirname){", "})"],
    ...internal.require("module_compile_cache"),
    Module,
  });
  return internal.require("lazy_exports")(Module, ["SourceMap"], () => ({ SourceMap: internal.require("source_map") }));
})
