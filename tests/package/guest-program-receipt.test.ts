import { expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { captureSourceManifest, hash } from "../../scripts/guest-source-manifest";
import { fixtureGit, withReceiptFixture } from "./guest-receipt-fixture";

test("guest inputs cover source generators, payloads and native build configuration", async () => {
  await withReceiptFixture(async options => {
    const paths = ["scripts/transpile-runtime.ts", "scripts/generate-bun-wrap.ts", "scripts/generate-node-path.ts", "scripts/generate-direct-stream.ts", "web/src/native-direct-stream.ts", "scripts/wasi.cmake", "scripts/check-cmake-cache.cmake", "scripts/generate-dev-html-client.ts", "web/src/dev-html-client.ts"];
    for (const path of paths) {
      await mkdir(dirname(join(options.repository, path)), { recursive: true });
      await writeFile(join(options.repository, path), await readFile(new URL(`../../${path}`, import.meta.url)));
    }
    fixtureGit(options.repository, "add", "scripts", "web");
    fixtureGit(options.repository, "commit", "-m", "stage actual development HTML inputs");
    const guest = () => captureSourceManifest(options);
    const repositoryIdentity = async () => hash(JSON.stringify((await guest()).groups.find(group => group.name === "repository")?.files));
    const firstGuest = await guest();
    for (const path of paths) {
      expect(firstGuest.groups.find(group => group.name === "repository")?.files.some(file => file.path === path)).toBe(true);
    }
    let previousGuest = await repositoryIdentity();
    for (const path of paths) {
      const target = join(options.repository, path);
      await writeFile(target, (await readFile(target, "utf8")) + "\n// Isolated receipt regression mutation.\n");
      fixtureGit(options.repository, "add", path);
      fixtureGit(options.repository, "commit", "-m", "change only the development HTML input");
      const nextGuest = await repositoryIdentity();
      expect(nextGuest).not.toBe(previousGuest);
      previousGuest = nextGuest;
    }
  });
});
