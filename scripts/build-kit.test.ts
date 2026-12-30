import { expect, setDefaultTimeout, test } from "bun:test";
import { cp, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waffleHostInterface } from "../package.json" with { type: "json" };

// It compiles a small crate twice. The limit only catches a hang.
setDefaultTimeout(300_000);

const repository = join(import.meta.dir, "..");
const PIECES = ["process", "sockets", "locks"];
const piece = (name: string, answer: number) =>
  `#![no_std]\n#[no_mangle] pub extern "C" fn waffle_${name}() -> i32 { ${answer} }\n`;
const GUEST = `#![no_std]
extern "C" { fn waffle_locks() -> i32; }
#[no_mangle] pub extern "C" fn answer() -> i32 { unsafe { waffle_locks() } }
#[panic_handler] fn panic(_: &core::panic::PanicInfo) -> ! { loop {} }
`;
const LIBRARY_BUILD = `#!/usr/bin/env bash
set -euo pipefail
source=$(cd "$(dirname "$0")/.." && pwd)
mkdir -p "$4/lib/$2"
for name in ${PIECES.join(" ")}; do
  rustc --target "$2" --crate-type lib --emit=obj -C panic=abort -o "$4/lib/$2/waffle-$name.o" "$source/$name.rs"
done
`;
const GUEST_BUILD = `#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
source "$root/env.sh"
bun "$root/scripts/build-wasi-sysroot.ts"
cargo build --release --target wasm32-wasip1 --manifest-path "$root/Cargo.toml"
mkdir -p "$guest_output"
name=\${0##*/build-}
cp "$CARGO_TARGET_DIR/wasm32-wasip1/release/probe.wasm" "$guest_output/\${name%.sh}.wasm"
`;

function git(folder: string, ...args: string[]): string {
  const settings = ["-c", "user.name=Kit fixture", "-c", "user.email=fixture@example.invalid"];
  const result = Bun.spawnSync(["git", "-C", folder].concat(settings, args), { stdin: "ignore" });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  return result.stdout.toString().trim();
}

/** A commit of the C library whose object for locks gives this answer. All other files stay the same. */
async function libraryCommit(folder: string, answer: number): Promise<string> {
  for (const name of PIECES) await Bun.write(join(folder, `${name}.rs`), piece(name, name === "locks" ? answer : 0));
  git(folder, "add", ".");
  git(folder, "commit", "-q", "-m", `answer ${answer}`);
  return git(folder, "rev-parse", "HEAD");
}

/** This repository's build of a kit and its env.sh, with a tiny crate in place of Bun. */
async function checkout(root: string): Promise<void> {
  for (const name of ["env.sh", "rust-toolchain.toml", "scripts/build-kit.sh"]) await cp(join(repository, name), join(root, name));
  await symlink(join(repository, "scripts/build-wasi-sysroot.ts"), join(root, "scripts/build-wasi-sysroot.ts"));
  for (const name of ["sync-bun", "build-yarr"]) await Bun.write(join(root, `scripts/${name}.sh`), "#!/usr/bin/env bash\n");
  for (const name of ["browser", "pm", "tools"]) await Bun.write(join(root, `scripts/build-bun-${name}.sh`), GUEST_BUILD);
  await Bun.write(join(root, "Cargo.toml"), `[package]\nname = "probe"\nversion = "0.0.0"\nedition = "2021"\n[lib]\npath = "probe.rs"\ncrate-type = ["cdylib"]\n[profile.release]\npanic = "abort"\n[workspace]\n`);
  await Bun.write(join(root, "probe.rs"), GUEST);
  await Bun.write(join(root, "dist/bun-browser.wasm"), "for the public");
  const made = Bun.spawnSync(["chmod", "-R", "u+x", join(root, "scripts")]);
  expect(made.exitCode).toBe(0);
}

function direct(script: string, env: NodeJS.ProcessEnv): void {
  const built = Bun.spawnSync(["bash", script], { env });
  expect(built.exitCode, built.stderr.toString()).toBe(0);
}

async function answerOf(path: string): Promise<number> {
  const { instance } = await WebAssembly.instantiate(await Bun.file(path).bytes());
  return (instance.exports as { answer: () => number }).answer();
}

for (const [name, parts, script] of [
  ["a kit's guests", ["sysroot", "guests"], undefined],
  ["guests built on their own from a kit", ["sysroot"], "build-bun-pm.sh"],
] as const) test(`${name} get the new object of a C library even when nothing else has changed, and dist stays as it was`, async () => {
  const scratch = await mkdtemp(join(tmpdir(), "bun-wasm-build-kit-"));
  try {
    const root = join(scratch, "checkout"), work = join(scratch, "work"), library = join(scratch, "repositories/wasi-libc"), sdk = join(scratch, "sdk");
    await checkout(root);
    for (const path of ["share/wasi-sysroot/include/c++/part", "share/wasi-sysroot/lib/wasm32-wasip1/noeh/part", "VERSION"]) await Bun.write(join(sdk, path), "fixture");
    await Bun.write(join(work, "kit/runtime/package.json"), JSON.stringify({ waffleHostInterface }));
    await mkdir(library, { recursive: true });
    git(library, "init", "-q");
    await Bun.write(join(library, "scripts/build-waffle-sysroot.sh"), LIBRARY_BUILD);
    const env: NodeJS.ProcessEnv = { ...process.env, WORK: work, REPOSITORIES: join(scratch, "repositories"), WASI_SDK_PATH: sdk, CARGO_TARGET_DIR: join(scratch, "target"), WASM_TOOLS: join(scratch, "tools"), TMPDIR: scratch };
    for (const name of ["BUN_WASM_KIT", "BUN_WASM_SYSROOT", "BUN_WASM_GUEST_OUT", "WAFFLE_DEV_SYSROOT", "RUSTC_WRAPPER"]) delete env[name];
    for (const answer of [1, 2]) {
      const LIBRARY = await libraryCommit(library, answer);
      const built = Bun.spawnSync(["bash", join(root, "scripts/build-kit.sh"), join(scratch, "kit"), ...parts], { cwd: root, env: { ...env, LIBRARY } });
      expect(built.exitCode, built.stderr.toString()).toBe(0);
      if (script) direct(join(root, "scripts", script), { ...env, BUN_WASM_KIT: join(work, "kit"), BUN_WASM_GUEST_OUT: join(work, "kit/guests") });
      for (const guest of script ? ["pm"] : ["browser", "pm", "tools"]) expect(await answerOf(join(work, `kit/guests/bun-${guest}.wasm`))).toBe(answer);
    }
    expect(await Bun.file(join(root, "dist/bun-browser.wasm")).text()).toBe("for the public");
  } finally { await rm(scratch, { recursive: true, force: true }); }
});
