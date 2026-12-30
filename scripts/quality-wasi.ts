import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runCargoVerified } from "./quality-command";
import { verifyWasiLint } from "./quality-wasi-probe";

const sdk = process.env.WASI_SDK_PATH;
if (!sdk) throw new Error("WASI_SDK_PATH is required; source env.sh first");
const version = readFileSync(join(sdk, "VERSION"), "utf8").split("\n")[0];
if (version !== "35.0+m") throw new Error(`Expected WASI SDK 35.0, got ${version}`);
const env: NodeJS.ProcessEnv = { ...process.env, WASI_SDK: sdk, CARGO_TARGET_WASM32_WASIP1_RUSTFLAGS: "-C link-self-contained=no" };
delete env.RUSTFLAGS;
delete env.CARGO_ENCODED_RUSTFLAGS;
const jobs = process.env.QUALITY_RUST_JOBS ?? "1";
const packages = ["cli", "runtime", "build", "glue", "posix", "semver", "crypto-sys", "transpiler", "bun-jsc", "bun-jsc-macros"];
const command = ["cargo", "clippy", "--locked", "--target", "wasm32-wasip1"]
  .concat(packages.flatMap((name) => ["-p", `bunwasm-${name}`]), ["-j", jobs]);
await runCargoVerified(
  command.concat(["--no-deps", "--", "-D", "warnings"]),
  ["cargo", "clippy", "--locked", "--target", "wasm32-wasip1", "-p", "bunwasm-crypto-sys", "-j", jobs, "--no-deps", "--", "-D", "warnings"],
  "wasm32-wasip1",
  env,
);

await verifyWasiLint(["cargo", "clippy", "--locked", "--target", "wasm32-wasip1", "-p", "bunwasm-posix", "--no-deps", "--", "-D", "warnings"], env);
