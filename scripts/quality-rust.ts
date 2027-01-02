import { execFileSync } from "node:child_process";
import { run, runCargoVerified } from "./quality-command";

if (!process.argv.includes("--checks-only")) {
  // rustfmt follows #[path] modules into vendor/bun unless skip_children is set.
  // Every owned file, including new untracked files, is still passed explicitly.
  const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "--", "crates/"], { encoding: "utf8" })
    .trim().split("\n").filter(file => file.endsWith(".rs"));
  if (!files.length) throw new Error("No authored Rust files found");
  run(["rustfmt", "--edition", "2024", "--config", "skip_children=true"].concat(process.argv.includes("--write") ? [] : ["--check"], files));
}
if (process.argv.includes("--write") || process.argv.includes("--format-only")) process.exit(0);
const version = execFileSync("cargo", ["machete", "--version"], { encoding: "utf8" }).trim();
if (version !== "0.9.2") throw new Error(`Expected cargo-machete 0.9.2, got ${version}`);
const env = { ...process.env };
// env.sh's WASI warning cap must not mask this host correctness gate.
delete env.CARGO_TARGET_WASM32_WASIP1_RUSTFLAGS;
const jobs = process.env.QUALITY_RUST_JOBS ?? "1";
run(["cargo", "clippy", "--locked", "--workspace", "--all-targets", "--release", "--no-deps", "-j", jobs, "--", "-D", "warnings"], env);
// Keep RUSTC_WRAPPER (sccache) active for the workspace test compile; verify that the
// direct-rustc bunwasm-crypto-sys record binds the exact same out_dir and BoringSSL archives.
await runCargoVerified(
  ["cargo", "test", "--locked", "--release", "--workspace", "-j", jobs],
  ["cargo", "test", "--locked", "--release", "-p", "bunwasm-crypto-sys", "-j", jobs],
  "host",
  env,
);
run(["cargo", "machete", "crates"], env);
