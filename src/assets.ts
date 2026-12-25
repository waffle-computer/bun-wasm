import { programIsStartless, recordProgramMemory } from "./program-memory.ts";
import { prepareLinkPlan, type SharedLinkPlan } from "waffle/adapter/host";
import { engineLinkPlan } from "./quickjs-program.ts";
import { memoryMaximumBytes, parseProgramFiles, programKind, type ProgramFiles } from "./engine-kind.ts";
import { BUN_WASM_ASSET } from "./guest-asset.generated.ts";
import { BunWasmAssetError, isPreparedReceipt, loadFile, type BunWasmFile } from "./program-files.ts";
export { BunWasmAssetError, type BunWasmFile } from "./program-files.ts";
export { BUN_WASM_ASSET } from "./guest-asset.generated.ts";

export type BunWasmAsset = ProgramFiles<BunWasmFile> & { readonly pm?: BunWasmFile };

function parseBunWasmFile(file: unknown): BunWasmFile {
  if (!file || typeof file !== "object" || !("url" in file) || typeof file.url !== "string"
    || !("sha256" in file) || typeof file.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(file.sha256)
    || !("bytes" in file) || typeof file.bytes !== "number" || !Number.isSafeInteger(file.bytes) || file.bytes < 8) {
    throw new BunWasmAssetError("Guest descriptor requires a URL, SHA-256 hash and a valid byte count");
  }
  const parsed = { url: file.url, sha256: file.sha256, bytes: file.bytes };
  if (!("prepared" in file) || file.prepared === undefined) return parsed;
  if (!isPreparedReceipt(file.prepared)) throw new BunWasmAssetError("Guest descriptor has a receipt that can't be read");
  return { ...parsed, prepared: file.prepared };
}

export function parseBunWasmAsset(value: unknown): BunWasmAsset {
  if (!value || typeof value !== "object" || !("pm" in value)) {
    return parseProgramFiles(value, parseBunWasmFile);
  }
  const { pm, ...rest } = value as Record<string, unknown>;
  const base = parseProgramFiles(rest, parseBunWasmFile);
  return pm === undefined ? base : { ...base, pm: parseBunWasmFile(pm) };
}

export interface LoadBunWasmOptions {
  /** Compiled module for tests or offline hosts; no network access is made. */
  readonly module?: WebAssembly.Module;
  /** Exact URL override; the selected asset's integrity expectations still apply. */
  readonly wasmUrl?: string | URL;
  readonly asset?: BunWasmAsset;
  readonly fetch?: (url: string) => Promise<Response>;
}

export interface ProgramMetadata {
  readonly linkPlan: SharedLinkPlan | undefined;
  readonly memoryLimitBytes: number | null;
  /** The module's bytes were read here and declare no start function (web/src/early-instance.ts). */
  readonly startless: boolean;
}

type PreparedProgram = Omit<ProgramMetadata, "startless">;
const programs = new WeakMap<WebAssembly.Module, PreparedProgram>();
const ordinaryProgram: PreparedProgram = Object.freeze({ linkPlan: undefined, memoryLimitBytes: null });

/** Match Waffle's public format errno without eagerly loading its process service. */
function isExecutableFormatFailure(error: unknown): error is Error {
  if (!(error instanceof Error)) return false;
  try { return Object.getOwnPropertyDescriptor(error, "code")?.value === "ENOEXEC"; }
  catch { return false; }
}

export async function prepareProgram(files: ProgramFiles<Uint8Array>): Promise<WebAssembly.Module> {
  if (files.kind === "single") {
    const source = Uint8Array.from(files.core);
    const module = await WebAssembly.compile(source);
    if (programKind(module) !== "single") throw new BunWasmAssetError("Paired core requires its matching prepared side module");
    recordProgramMemory(module, source);
    programs.set(module, Object.freeze({ linkPlan: undefined, memoryLimitBytes: memoryMaximumBytes(source) ?? null }));
    return module;
  }
  try {
    const { source, plan } = await engineLinkPlan(files, prepareLinkPlan);
    programs.set(plan.entryModule, Object.freeze({ linkPlan: plan.shared, memoryLimitBytes: memoryMaximumBytes(source.core.source) ?? null }));
    recordProgramMemory(plan.entryModule, source.core.source);
    return plan.entryModule;
  } catch (error) {
    if (error instanceof TypeError || error instanceof WebAssembly.CompileError || isExecutableFormatFailure(error)) {
      throw new BunWasmAssetError(error.message);
    }
    throw error;
  }
}

/** Existing explicit QuickJS callers use the same strict preparation owner. */
export function prepareQuickjsProgram(core: Uint8Array, side: Uint8Array): Promise<WebAssembly.Module> {
  return prepareProgram({ kind: "quickjs", core, side });
}

export function programMetadata(module: WebAssembly.Module): ProgramMetadata {
  const metadata = programs.get(module);
  if (!metadata && programKind(module) !== "single") {
    throw new BunWasmAssetError("Paired core requires its matching prepared side module");
  }
  return { ...(metadata ?? ordinaryProgram), startless: programIsStartless(module) };
}

export async function loadBunWasm(options: LoadBunWasmOptions = {}): Promise<WebAssembly.Module> {
  if (options.module) {
    programMetadata(options.module);
    return options.module;
  }
  const asset = options.asset ?? BUN_WASM_ASSET;
  if (!asset) throw new BunWasmAssetError("No matching Bun guest has been published; provide asset or module");
  const files = parseBunWasmAsset(asset);
  const core = { ...files.core, url: options.wasmUrl?.toString() ?? files.core.url };
  const fetch = options.fetch ?? globalThis.fetch;
  const bytes = await loadFile(core, fetch);
  if (files.kind !== "single") return prepareProgram({ kind: files.kind, core: bytes, side: await loadFile(files.side, fetch) });
  return prepareProgram({ kind: "single", core: bytes });
}

export interface LoadBunPmWasmOptions {
  /** Verified descriptor for `bun-pm.wasm` (checks byte count and SHA-256 before compiling). */
  readonly pmAsset?: BunWasmFile;
  /** Direct URL to `bun-pm.wasm` (raw or gzipped) when no descriptor is provided. */
  readonly pmUrl?: string | URL;
  readonly fetch?: (url: string) => Promise<Response>;
}

/** Load and prepare the standalone `bun-pm.wasm` guest (verified when `pmAsset` is supplied). */
export async function loadBunPmWasm(options: LoadBunPmWasmOptions): Promise<WebAssembly.Module> {
  const fetcher = options.fetch ?? globalThis.fetch;
  if (options.pmAsset) {
    const file = options.pmUrl ? { ...options.pmAsset, url: options.pmUrl.toString() } : options.pmAsset;
    return prepareProgram({ kind: "single", core: await loadFile(file, fetcher) });
  }
  if (!options.pmUrl) throw new BunWasmAssetError("Package-manager guest requires pmAsset or pmUrl");
  const url = options.pmUrl.toString();
  const response = await fetcher(url);
  if (!response.ok) throw new BunWasmAssetError(`${url}: HTTP ${response.status}`);
  const raw = new Uint8Array(await response.arrayBuffer());
  const bytes = raw.byteLength >= 2 && raw[0] === 0x1f && raw[1] === 0x8b
    ? new Uint8Array(await new Response(new Response(raw).body!.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer())
    : raw;
  return prepareProgram({ kind: "single", core: bytes });
}
