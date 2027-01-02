import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync } from "node:zlib";
import { restore, type Versions, type Worker } from "../site/deploy";
import { waitForSite } from "../site/live-checks";
import { POLICY_HEADER, runnerHeaders, runnerPolicy } from "./runner-policy";

const prior: Record<Worker, string> = { preview: "preview-old", site: "site-old" };

function versions(live: Partial<Record<Worker, string | Error>>, failActivate?: Worker) {
  const activated: [Worker, string][] = [];
  const fake: Versions = {
    async live(worker) {
      const value = live[worker];
      if (value instanceof Error) throw value;
      return value ?? "unknown";
    },
    async activate(worker, version) {
      if (worker === failActivate) throw new Error(`${worker} activation failed`);
      activated.push([worker, version]);
    },
  };
  return { fake, activated };
}

test("a failed preview check restores the preview even when the untouched site cannot report its version", async () => {
  const { fake, activated } = versions({ preview: "preview-new", site: new Error("status failed") });
  await restore(prior, new Set<Worker>(["preview"]), fake);
  expect(activated).toEqual([["preview", "preview-old"]]);
});

test("a Worker whose status cannot be read is still moved back when this run activated it", async () => {
  const { fake, activated } = versions({ preview: "preview-new", site: new Error("status failed") });
  await restore(prior, new Set<Worker>(["preview", "site"]), fake);
  expect(activated).toEqual([["site", "site-old"], ["preview", "preview-old"]]);
});

test("one failed restore never skips the other, and the run reports it", async () => {
  const { fake, activated } = versions({ preview: "preview-new", site: "site-new" }, "site");
  await expect(restore(prior, new Set<Worker>(["preview", "site"]), fake)).rejects.toThrow("restore them by hand");
  expect(activated).toEqual([["preview", "preview-old"]]);
});

test("a Worker already on its recorded version is left alone", async () => {
  const { fake, activated } = versions({ preview: "preview-old", site: "site-new" });
  await restore(prior, new Set<Worker>(["preview", "site"]), fake);
  expect(activated).toEqual([["site", "site-old"]]);
});

/** A built site, and a host that serves it with what `live` changes. */
async function withSite(work: (waitForAll: () => Promise<number>, live: Map<string, string>, headers: Map<string, Record<string, string>>) => Promise<void>): Promise<void> {
  const folder = await mkdtemp(join(tmpdir(), "bun-wasm-live-site-"));
  const built = { "index.html": "sandbox", "preview-frame.html": "frame", "playground/index.html": "playground", "lane-worker.js": "lane", "runner.js": "runner", "programs/manifest.json": "{}" };
  const live = new Map(Object.entries({ "/": "sandbox", "/preview-frame": "frame", "/playground/": "playground", "/lane-worker.js": "lane", "/runner.js": "runner", "/programs/manifest.json": "{}", "/bun-browser.wasm": "bun" }));
  await Promise.all(Object.entries(built).map(([name, text]) => Bun.write(join(folder, name), text)));
  await Bun.write(join(folder, "bun-browser.wasm.br"), brotliCompressSync("bun"));
  await Bun.write(join(folder, "_headers"), "/*");
  const headers = new Map<string, Record<string, string>>();
  await using host = Bun.serve({ port: 0, fetch(request) {
    const { pathname, origin } = new URL(request.url);
    const text = live.get(pathname);
    if (text === undefined) return new Response("none", { status: 404 });
    return new Response(text, { headers: headers.get(pathname) ?? runnerHeaders(pathname, origin) });
  } });
  try { await work(() => waitForSite({ folder, at: host.url.origin, waitMs: 0 }), live, headers); }
  finally { await rm(folder, { recursive: true }); }
}

test("a deployed site is right when each file of the build is at its address", async () => {
  await withSite(async waitForAll => expect(await waitForAll()).toBe(7));
});

for (const path of ["/", "/preview-frame", "/lane-worker.js", "/bun-browser.wasm"]) {
  test(`a deployed site is wrong while ${path} is old or missing`, async () => {
    await withSite(async (waitForAll, live) => {
      live.set(path, "of the build before");
      await expect(waitForAll()).rejects.toThrow("still stale (HTTP 200)");
      live.delete(path);
      await expect(waitForAll()).rejects.toThrow("still stale (HTTP 404)");
    });
  });
}

for (const [what, path, headers] of [
  ["the runner without its policy", "/runner.js", {}],
  ["the policy of another address", "/runner.js", { [POLICY_HEADER]: runnerPolicy("https://example.com") }],
  ["a policy at another file", "/lane-worker.js", { [POLICY_HEADER]: runnerPolicy("https://example.com") }],
] as const) {
  test(`a deployed site is wrong with ${what}`, async () => {
    await withSite(async (waitForAll, _live, sent) => {
      sent.set(path, headers);
      await expect(waitForAll()).rejects.toThrow("has the policy");
    });
  });
}
