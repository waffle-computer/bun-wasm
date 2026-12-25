/** Projects that the picker doesn't have. A case puts one in the place of the project that is open. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { showsFiveServers } from "./five-servers.ts";
import { nextApps } from "./next.ts";
import type { Tab } from "./visit.ts";

export interface App {
  /** By their paths in the project. */
  readonly files: () => Readonly<Record<string, string>>;
  readonly heading: string;
  /** The file that has the heading. */
  readonly edited: string;
  /** Its page has no button that counts. */
  readonly isWithoutCount?: true;
  /** What else it has to do, in development and after a build. */
  readonly check?: (tab: Tab) => Promise<void>;
}

/** The files of a folder beside this script. */
const folder = (name: string) => (): Record<string, string> => {
  const root = join(import.meta.dir, "apps", name);
  const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name));
  return Object.fromEntries(files.map(path => [path.slice(root.length + 1), readFileSync(path, "utf8")]));
};

async function streams(tab: Tab): Promise<void> {
  assert.equal((await tab.fetch("/api/stream")).text, "NEXT-01 early\nNEXT-01 late\n");
  const { text } = await tab.fetch("/stream");
  assert.ok(text.includes("NEXT-01 fallback") && text.includes("NEXT-01 deferred"), text);
}
async function keepsContext(tab: Tab): Promise<void> {
  const answers = await Promise.all(["a", "b", "c", "d", "e", "f"].map(name => tab.fetch("/api/context?fail=1", { "x-next-marker": name })));
  const markers = answers.map(({ text }) => JSON.parse(text) as { header: string; after: string });
  assert.deepEqual(markers.map(({ header, after }) => header + after), ["aa", "bb", "cc", "dd", "ee", "ff"]);
}
async function acts(tab: Tab): Promise<void> {
  await tab.go("/action");
  await tab.app.getByRole("button", { name: "Submit action" }).click();
  await tab.app.getByText("NEXT-01 action:submitted").waitFor();
}
async function redirectsAndFails(tab: Tab): Promise<void> {
  await tab.go("/redirect");
  await tab.heading.getByText("server-original").waitFor();
  await tab.go("/missing");
  await tab.heading.getByText("NEXT-01 missing").waitFor();
  await tab.go("/error");
  await tab.heading.getByText("NEXT-01 application error").waitFor();
}

export const apps: Readonly<Record<string, App>> = {
  "vite-solid": { files: folder("vite-solid"), heading: "Hello from Solid", edited: "src/App.tsx" },
  "vite-preact": { files: folder("vite-preact"), heading: "Hello from Preact", edited: "src/App.tsx" },
  vinext: { files: folder("vinext"), heading: "Hello from vinext", edited: "pages/index.tsx" },
  ...nextApps,
  "next-acceptance": {
    files: folder("next-acceptance"), heading: "NEXT-01 static", edited: "app/page.tsx",
    async check(tab) {
      for (const part of [streams, keepsContext, acts, redirectsAndFails]) await part(tab);
    },
  },
  "next-to-five-servers": { files: folder("next-to-five-servers"), heading: "Five frameworks, one Next app", edited: "app/page.tsx", isWithoutCount: true, check: showsFiveServers },
};
