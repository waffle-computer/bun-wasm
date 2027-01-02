import { expect, setDefaultTimeout, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// These tests run the real YARR input scripts and git. The limit only catches a hang.
setDefaultTimeout(120_000);

type Shell = (command: string, env?: Record<string, string>) => string;

function fixture(run: (root: string, shell: Shell) => void) {
  const root = mkdtempSync(join(tmpdir(), "bun-wasm-yarr-inputs-"));
  try {
    mkdirSync(join(root, "yarr"), { recursive: true });
    mkdirSync(join(root, "scripts"));
    copyFileSync(new URL("../yarr/common.sh", import.meta.url), join(root, "yarr", "common.sh"));
    copyFileSync(new URL("../env.sh", import.meta.url), join(root, "env.sh"));
    copyFileSync(new URL("./check-wasi-cmake-cache.sh", import.meta.url), join(root, "scripts/check-wasi-cmake-cache.sh"));
    writeFileSync(join(root, "scripts", "build-yarr.sh"), "# fixture build recipe\n");
    writeFileSync(join(root, "scripts", "wasi.cmake"), "# fixture toolchain\n");
    // Input-stamp tests need identities, not a real SDK or workstation tools.
    const sdk = join(root, "sdk"), sysroot = join(root, "sysroot"), bin = join(root, "bin");
    for (const path of [join(sdk, "bin"), sysroot, bin]) mkdirSync(path, { recursive: true });
    writeFileSync(join(sdk, "VERSION"), "35.0+m\n");
    writeFileSync(join(sysroot, "bun-wasm-sysroot.json"), '{"fixture":"patched sysroot"}\n');
    for (const tool of [join(sdk, "bin/clang"), join(sdk, "bin/clang++"), join(bin, "cmake"), join(bin, "ninja"), join(bin, "wasm-opt")]) {
      writeFileSync(tool, "#!/usr/bin/env bash\nif [[ \"$*\" == *-P* && \"${FIXTURE_BAD_CMAKE:-}\" == true ]]; then exit 42; fi\necho 'fixture tool version 1'\n", { mode: 0o755 });
    }
    const shell = (command: string, env: Record<string, string> = {}) => {
      const result = Bun.spawnSync(["bash", "-c", 'source "$1/yarr/common.sh"; copy_yarr_config_inputs; ' + command, "yarr-inputs-test", root], {
        env: { ...process.env, ...env, TMPDIR: root, YARR_BUILD_DIR: join(root, "build"), WASM_TOOLS: join(root, "tools"), WASI_SDK_PATH: sdk, BUN_WASM_SYSROOT: sysroot, PATH: `${bin}:${process.env.PATH ?? ""}` },
      });
      expect(result.exitCode, result.stderr.toString()).toBe(0);
      expect(result.stderr.toString()).toBe("");
      return result.stdout.toString().trim();
    };
    run(root, shell);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("YARR fixture scratch is owned by the fixture rather than the workstation", () => {
  fixture((root, shell) => {
    expect(shell('printf "%s" "$TMPDIR"')).toBe(root);
  });
});

test("YARR stamp ignores scratch policy but fingerprints effective compiler inputs", () => {
  fixture((root, shell) => {
    const original = shell("yarr_inputs_hash");
    writeFileSync(join(root, "env.sh"), readFileSync(join(root, "env.sh"), "utf8") + '\n# Unrelated workstation policy\nexport TMPDIR=/different/scratch\n');
    expect(shell("yarr_inputs_hash")).toBe(original);
    expect(shell("yarr_inputs_hash", { CFLAGS: "-DYARR_STAMP_REGRESSION=1" })).not.toBe(original);
    writeFileSync(join(root, "scripts", "wasi.cmake"), "# changed toolchain\n");
    expect(shell("yarr_inputs_hash")).not.toBe(original);
  });
});

test("YARR config refresh preserves identical input timestamps and copies changed bytes", () => {
  fixture((root, shell) => {
    shell(":");
    const toolchain = join(root, "build", "inputs", "wasi.cmake");
    const timestamp = new Date("2000-01-01T00:00:00Z");
    utimesSync(toolchain, timestamp, timestamp);
    shell(":");
    expect(statSync(toolchain).mtimeMs).toBe(timestamp.getTime());
    writeFileSync(join(root, "scripts", "wasi.cmake"), "# changed toolchain\n");
    shell(":");
    expect(readFileSync(toolchain, "utf8")).toBe("# changed toolchain\n");
    expect(statSync(toolchain).mtimeMs).not.toBe(timestamp.getTime());
  });
});


function warmFixture(run: (inputs: { shell: Shell; reject: Shell }) => void) {
  fixture((root, shell) => {
    const webkit = join(root, "build/webkit");
    mkdirSync(webkit, { recursive: true });
    writeFileSync(join(webkit, "tracked.cpp"), "original source\n");
    mkdirSync(join(webkit, "outside-sparse"));
    writeFileSync(join(webkit, "outside-sparse/unused.cpp"), "excluded source\n");
    const setup = `git -C "$WEBKIT_DIR" init -q; git -C "$WEBKIT_DIR" add .; git -C "$WEBKIT_DIR" -c user.name=fixture -c user.email=fixture@example.invalid commit -qm fixture;
git -C "$WEBKIT_DIR" sparse-checkout init --cone
git -C "$WEBKIT_DIR" sparse-checkout set Source
printf 'patched source\\n' > "$WEBKIT_DIR/tracked.cpp"
git -C "$WEBKIT_DIR" diff > "$YARR_SRC/webkit-wasi.patch"
for file in "\${YARR_ARTIFACTS[@]}"; do mkdir -p "$(dirname "$file")"; printf 'built archive\\n' > "$file"; done`;
    shell(setup);
    const pin = 'WEBKIT_COMMIT=$(git -C "$WEBKIT_DIR" rev-parse HEAD); ';
    shell(pin + "write_yarr_inputs_stamp; check_yarr_inputs_stamp");
    const stamped: Shell = (command, env) => shell(pin + command, env);
    const reject: Shell = (command, env) => stamped(command + "; if check_yarr_inputs_stamp >/dev/null 2>&1; then exit 91; fi", env);
    run({ shell: stamped, reject });
  });
}

test("warm YARR stamp rejects partial and corrupt archives", () => {
  warmFixture(({ shell, reject }) => {
    reject('rm "${YARR_HEADERS[0]}"');
    shell('printf "built archive\n" > "${YARR_HEADERS[0]}"; check_yarr_inputs_stamp');
    reject('rm "$YARR_OBJ/lib/libWTF.a"');
    shell('printf "built archive\\n" > "$YARR_OBJ/lib/libWTF.a"; check_yarr_inputs_stamp');
    reject('printf "corrupt archive\\n" > "$YARR_OBJ/lib/libWTF.a"');
    shell('printf "built archive\\n" > "$YARR_OBJ/lib/libWTF.a"; check_yarr_inputs_stamp');
  });
});

test("warm YARR stamp refuses dirty sources and cannot stamp them as reusable", () => {
  warmFixture(({ shell, reject }) => {
    reject('echo changed >> "$WEBKIT_DIR/tracked.cpp"');
    shell('if write_yarr_inputs_stamp >/dev/null 2>&1; then exit 93; fi');
    shell('git -C "$WEBKIT_DIR" checkout -- tracked.cpp; git -C "$WEBKIT_DIR" apply "$YARR_SRC/webkit-wasi.patch"; check_yarr_inputs_stamp');
  });
});

test("warm YARR stamp rejects untracked sources", () => {
  warmFixture(({ shell, reject }) => {
    reject('echo untracked > "$WEBKIT_DIR/untracked.cpp"');
    shell('rm "$WEBKIT_DIR/untracked.cpp"; check_yarr_inputs_stamp');
  });
});

test("warm YARR stamp rejects stale CMake state and compile metadata", () => {
  warmFixture(({ shell, reject }) => {
    reject(':', { FIXTURE_BAD_CMAKE: "true" });
    reject('rm "$YARR_OBJ/compile_commands.json"');
    shell('printf "built archive\\n" > "$YARR_OBJ/compile_commands.json"; check_yarr_inputs_stamp');
    reject('echo changed >> "$YARR_OBJ/cmakeconfig.h"');
    shell('printf "built archive\\n" > "$YARR_OBJ/cmakeconfig.h"; check_yarr_inputs_stamp');
  });
});

test("warm YARR stamp rejects changed SDK inputs", () => {
  warmFixture(({ reject }) => {
    reject('echo changed >> "$WASI_SDK_PATH/VERSION"');
  });
});

test("YARR cache fingerprint rejects failed host compiler probes", () => {
  fixture((_root, shell) => {
    shell('if yarr_inputs_hash >/dev/null 2>&1; then exit 92; fi', { CC: "false" });
  });
});

test("cold YARR fetch stages patch-added files for strict source stamping", () => {
  fixture((root, shell) => {
    const webkit = join(root, "build/webkit");
    mkdirSync(join(webkit, "Source"), { recursive: true });
    writeFileSync(join(webkit, "Source/tracked.cpp"), "original source\n");
    shell('git -C "$WEBKIT_DIR" init -q; git -C "$WEBKIT_DIR" add .; git -C "$WEBKIT_DIR" -c user.name=fixture -c user.email=fixture@example.invalid commit -qm fixture; git -C "$WEBKIT_DIR" sparse-checkout set Source');
    writeFileSync(join(root, "yarr/webkit-wasi.patch"), "diff --git a/Source/added.h b/Source/added.h\nnew file mode 100644\n--- /dev/null\n+++ b/Source/added.h\n@@ -0,0 +1 @@\n+patched header\n");
    copyFileSync(new URL("../yarr/fetch-webkit.sh", import.meta.url), join(root, "yarr/fetch-webkit.sh"));
    const common = join(root, "yarr/common.sh");
    writeFileSync(common, readFileSync(common, "utf8") + '\nWEBKIT_COMMIT=$(git -C "$WEBKIT_DIR" rev-parse HEAD)\n');
    shell('bash "$YARR_SRC/fetch-webkit.sh"; check_yarr_webkit_tree');
    expect(shell('git -C "$WEBKIT_DIR" ls-files --others --exclude-standard')).toBe("");
    expect(shell('git -C "$WEBKIT_DIR" show :Source/added.h')).toBe("patched header");
    shell('bash "$YARR_SRC/fetch-webkit.sh"; check_yarr_webkit_tree');
    const reject = (command: string) => shell(command + '; if check_yarr_webkit_tree >/dev/null 2>&1; then exit 91; fi');
    reject('echo changed >> "$WEBKIT_DIR/Source/added.h"');
    shell('printf "patched header\\n" > "$WEBKIT_DIR/Source/added.h"');
    reject('echo unexpected > "$WEBKIT_DIR/Source/unexpected.h"');
    shell('rm "$WEBKIT_DIR/Source/unexpected.h"');
    reject('rm "$WEBKIT_DIR/Source/added.h"');
  });
});

test("YARR tree check in a blobless clone fetches no blobs outside the sparse checkout", () => {
  fixture((root, shell) => {
    const origin = join(root, "origin");
    mkdirSync(join(origin, "Source"), { recursive: true });
    mkdirSync(join(origin, "LayoutTests"));
    writeFileSync(join(origin, "Source/tracked.cpp"), "original source\n");
    writeFileSync(join(origin, "LayoutTests/unused.html"), "never checked out\n");
    writeFileSync(join(root, "yarr/webkit-wasi.patch"), "diff --git a/Source/tracked.cpp b/Source/tracked.cpp\n--- a/Source/tracked.cpp\n+++ b/Source/tracked.cpp\n@@ -1 +1 @@\n-original source\n+patched source\n");
    shell(`git -C "${origin}" init -q; git -C "${origin}" add .; git -C "${origin}" -c user.name=fixture -c user.email=fixture@example.invalid commit -qm fixture; git -C "${origin}" config uploadpack.allowfilter true
git clone -q --filter=blob:none --no-checkout "file://${origin}" "$WEBKIT_DIR"
git -C "$WEBKIT_DIR" sparse-checkout set Source; git -C "$WEBKIT_DIR" checkout -q --detach HEAD; git -C "$WEBKIT_DIR" apply --index "$YARR_SRC/webkit-wasi.patch"
git -C "$WEBKIT_DIR" remote set-url origin "file://${root}/missing-origin"`);
    const pin = 'WEBKIT_COMMIT=$(git -C "$WEBKIT_DIR" rev-parse HEAD); ';
    const absent = 'if git -C "$WEBKIT_DIR" cat-file -e HEAD:LayoutTests/unused.html 2>/dev/null; then exit 94; fi; ';
    shell(pin + absent + "check_yarr_webkit_tree; " + absent, { GIT_NO_LAZY_FETCH: "1" });
    shell(pin + 'echo changed >> "$WEBKIT_DIR/Source/tracked.cpp"; if check_yarr_webkit_tree >/dev/null 2>&1; then exit 91; fi', { GIT_NO_LAZY_FETCH: "1" });
  });
});
