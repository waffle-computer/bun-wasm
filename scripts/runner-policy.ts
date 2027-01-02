/**
 * What a server sends with the runtime's runner, the Worker in which a program's JavaScript runs. `import()` is part of
 * the language, so only this header keeps a package's code from reading what the site answers to its visitor.
 * All of our servers take it from here. docs/guides/embed-in-a-page.md has it for everybody else.
 */
/** Every script that Bun's adapter consists of, by its name at the root of the site. The runner may load these and no other. */
export const ADAPTER_SCRIPTS = ["bun-adapter.js"] as const;
/** What a page gives to `installBun`. */
export const ADAPTER_PATH = `/${ADAPTER_SCRIPTS[0]}` as const;
export const RUNNER = "runner.js";
export const POLICY_HEADER = "content-security-policy";

/** `site` is the address of the site, such as `https://example.com`. A policy can't name a file without it. */
export function runnerPolicy(site: string): string {
  const adapter = ADAPTER_SCRIPTS.map(name => new URL(`/${name}`, site).href).join(" ");
  return `script-src ${adapter} blob: 'unsafe-eval' 'wasm-unsafe-eval'; connect-src 'none'`;
}

/** The headers that the file at this path needs beside those of every file. */
export function runnerHeaders(path: string, site: string): Record<string, string> {
  return path === `/${RUNNER}` ? { [POLICY_HEADER]: runnerPolicy(site) } : {};
}

/** The same as a rule in the `_headers` file of a static host. */
export const runnerRule = (site: string): string => `\n/${RUNNER}\n  ${POLICY_HEADER}: ${runnerPolicy(site)}\n`;
