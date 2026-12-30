declare namespace BunWasm {
  interface CompileCacheResult { readonly status: number; readonly message: string }
  interface ModuleCompileCache {
    enableCompileCache(options?: unknown): CompileCacheResult;
    getCompileCacheDir(): undefined;
    flushCompileCache(): void;
    readonly constants: { readonly compileCacheStatus: Readonly<Record<string, number>> };
  }
  interface Internal {
    require(name: "module_compile_cache"): ModuleCompileCache;
  }
}
