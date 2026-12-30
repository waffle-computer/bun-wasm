import { expect, setDefaultTimeout, test } from "bun:test";
import { resolve } from "node:path";

// Cargo metadata/tree checks spawn `cargo`; the limit only catches a hang.
setDefaultTimeout(120_000);

const root = resolve(import.meta.dir, "..");

function cargoTree(args: readonly string[]): string {
  const result = Bun.spawnSync(["cargo", "tree", "--locked", "--offline"].concat(args), {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 60_000,
  });
  expect(result.exitCode, result.stdout.toString() + result.stderr.toString()).toBe(0);
  return result.stdout.toString();
}

function hasCrate(tree: string, name: string): boolean {
  const pattern = new RegExp(`(?:^|[\\s─└├│])${name} v\\d+\\.`);
  return pattern.test(tree);
}

test("the browser CLI includes Bun's compiler and bundler without the React compiler or ICU collator", () => {
  const tree = cargoTree(["-p", "bunwasm-cli", "--target", "wasm32-wasip1"]);
  expect(hasCrate(tree, "bunwasm-build")).toBe(true);
  expect(hasCrate(tree, "bunwasm-transpiler")).toBe(true);
  expect(hasCrate(tree, "bun_react_compiler")).toBe(false);
  expect(hasCrate(tree, "icu_collator")).toBe(false);
  expect(hasCrate(tree, "icu_locale_fallback")).toBe(false);
});

test("bun-tools guest only reaches bun_react_compiler via bun_lint_react_compiler, not bun_js_parser", () => {
  const tree = cargoTree([
    "-p", "bunwasm-tools",
    "--target", "wasm32-wasip1",
    "-i", "bun_react_compiler",
  ]);
  expect(hasCrate(tree, "bun_lint_react_compiler")).toBe(true);
  expect(hasCrate(tree, "bun_js_parser")).toBe(false);
});
