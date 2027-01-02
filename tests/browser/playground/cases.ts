import assert from "node:assert/strict";
import { navigateTestPage } from "../../../web/tests/navigate-test-page.ts";
import { DOCKED, LINKED, PROBE, Previewed } from "./previewed.ts";
import { HOME, type Tab, type Visit } from "./visit.ts";

/** Listens until somebody kills it, whatever else they do. */
const STUBBORN = `process.on("SIGINT", () => console.log("not yet"));
console.log("holding on");
setInterval(() => {}, 1000);
`;
const SIZE = `const show = () => console.log(\`now \${process.stdout.columns}x\${process.stdout.rows}.\`);
process.stdout.on("resize", show);
show();
setInterval(() => {}, 1000);
`;
const SERVER = `const server = Bun.serve({ port: 4000, fetch: () => new Response(\`from the terminal${PROBE}\`, { headers: { "content-type": "text/html" } }) });
console.log("listening on " + server.port);
`;
/** Takes each message slowly, and says how many it has. Its page sends more at once than may wait for a server. */
const SLOW_SOCKET = `const page = \`<output>nothing</output><script>
const socket = new WebSocket("/");
socket.binaryType = "arraybuffer";
socket.onopen = () => { for (let i = 0; i < 64; i++) socket.send(new Uint8Array(65536)); };
socket.onmessage = ({ data }) => { document.querySelector("output").textContent = data + " taken, " + socket.bufferedAmount + " left"; };
socket.onclose = () => { document.querySelector("output").textContent += ", closed"; };
</script>${PROBE}\`;
let taken = 0;
Bun.serve({
  port: 4001,
  fetch: (request, server) => server.upgrade(request) ? undefined : new Response(page, { headers: { "content-type": "text/html" } }),
  websocket: { message(socket) { Bun.sleepSync(20); taken++; socket.send(String(taken)); } },
});
`;

/** Runs the demo of a server that the playground came with, lets its page answer the test too, and waits until it is seen. */
async function demoServer(tab: Tab): Promise<void> {
  const demo = `${HOME}/serve.ts`;
  const shipped = await tab.read(demo);
  assert.match(shipped ?? "", /<\/main>/, "the playground has no demo of a server");
  await tab.write(demo, shipped!.replace("</main>", `</main>${PROBE}`));
  await tab.demo("serve");
  await tab.page.locator('.preview-dock[data-frame="loaded"]').waitFor();
  await tab.page.locator(DOCKED).waitFor();
}

export const cases: Readonly<Record<string, (visit: Visit) => Promise<void>>> = {
  async "runs lines in one shell"(visit) {
    const tab = await visit.open();
    assert.equal(await tab.submit("echo one && false"), 1);
    await tab.shows("\none");
    assert.equal(await tab.submit("cd /tmp && export HERE=$PWD"), 0);
    assert.equal(await tab.submit('test "$HERE" = /tmp'), 0);
  },

  async "takes what is typed"(visit) {
    const tab = await visit.open();
    await tab.type("echo typed-$((40 + 2))\n");
    await tab.shows("typed-42");
  },

  async "tells a program how big its terminal is"(visit) {
    const tab = await visit.open();
    const size = () => tab.page.evaluate(() => { const { cols, rows } = globalThis.playground!.term; return `${cols}x${rows}`; });
    await tab.write(`${HOME}/size.ts`, SIZE);
    const left = tab.submit("COLUMNS=99 bun size.ts");
    const before = await size();
    await tab.shows(`now ${before}.`);
    await tab.page.setViewportSize({ width: 1000, height: 500 });
    await tab.page.waitForFunction(old => { const { cols, rows } = globalThis.playground!.term; return `${cols}x${rows}` !== old; }, before);
    await tab.shows(`now ${await size()}.`);
    await tab.page.locator("#terminal textarea").focus();
    await tab.page.keyboard.press("Control+C");
    assert.equal(await left, 130);
  },

  async "keeps a line that is being typed out of a command"(visit) {
    const tab = await visit.open();
    await tab.type("echo half a li");
    assert.equal(await tab.submit("echo whole"), 0);
    await tab.shows("\nwhole");
    assert.ok(!(await tab.screen()).includes("half a liecho"));
  },

  async "runs the open file"(visit) {
    const tab = await visit.open();
    await tab.run.click();
    await tab.shows("Hello, Bun!");
    await tab.offers("run");
    assert.match(await tab.screen(), /bun run \/home\/user\/index\.ts/);
  },

  async "runs a demo from its link"(visit) {
    const tab = await visit.open("?demo=sqlite");
    await tab.shows("bun run sqlite.ts");
    await tab.offers("run");
    assert.equal(await tab.submit("true"), 0);
  },

  async "shows a server and stops it"(visit) {
    const tab = await visit.open();
    await demoServer(tab);
    await tab.previewPage.says("visit");
    await tab.offers("stop");
    await tab.run.click();
    await tab.preview.waitFor({ state: "detached" });
    await tab.offers("run");
  },

  async "starts a stopped server again"(visit) {
    const tab = await visit.open();
    await demoServer(tab);
    await tab.preview.evaluate(dock => { dock.dataset.old = ""; });
    await tab.preview.getByRole("button", { name: "Restart" }).click();
    await tab.page.locator('.preview-dock:not([data-old])[data-frame="loaded"]').waitFor();
    await tab.previewPage.says("visit");
  },

  async "changes from a server to another demo"(visit) {
    const tab = await visit.open();
    await tab.demo("serve");
    await tab.preview.waitFor();
    await tab.demo("shell");
    await tab.preview.waitFor({ state: "detached" });
    await tab.shows("bun run shell.ts");
    await tab.offers("run");
  },

  async "links a server that was started by hand"(visit) {
    const tab = await visit.open();
    await tab.write(`${HOME}/own.ts`, SERVER);
    await tab.type("bun own.ts\n");
    await tab.shows("[preview] localhost:4000");
    assert.equal(await tab.preview.count(), 0);
    const link = await tab.page.evaluate(() => Reflect.get(globalThis.playground!, "previews").linkUrl(4000) as string);
    const preview = await visit.context.newPage();
    await navigateTestPage(preview, link);
    await new Previewed(preview, LINKED).says("from the terminal");
  },

  async "sends a slow server no more than it takes"(visit) {
    const tab = await visit.open();
    await tab.write(`${HOME}/socket.ts`, SLOW_SOCKET);
    await tab.type("bun socket.ts\n");
    await tab.shows("[preview] localhost:4001");
    const link = await tab.page.evaluate(() => Reflect.get(globalThis.playground!, "previews").linkUrl(4001) as string);
    const preview = await visit.context.newPage();
    await navigateTestPage(preview, link);
    await new Previewed(preview, LINKED).says("64 taken, 0 left");
  },

  async "kills what ignores an interrupt"(visit) {
    const tab = await visit.open();
    await tab.write(`${HOME}/index.ts`, STUBBORN);
    await tab.page.locator(".cm-content").getByText("holding on").waitFor();
    await tab.run.click();
    await tab.shows("\nholding on");
    await tab.run.click();
    // The echo of the key has the same line.
    await tab.shows("^Cnot yet");
    await tab.offers("stop");
    await tab.run.click();
    await tab.offers("run");
    assert.equal(await tab.submit("true"), 0);
  },

  async "gives a new shell after exit"(visit) {
    const tab = await visit.open();
    await tab.submit("OLD=yes");
    await tab.type("exit\n");
    const isNew = () => tab.page.evaluate(async () => {
      const { shell } = globalThis.playground!;
      return shell.state === "ready" && await shell.submit('test -z "$OLD"').catch(() => undefined) === 0;
    });
    while (!await isNew()) await tab.page.waitForTimeout(100);
  },

  async "keeps files, and starts with them"(visit) {
    const tab = await visit.open();
    await tab.submit("echo kept > kept.txt; rm jsx.tsx; sync");
    await tab.page.reload();
    await tab.ready();
    assert.equal(await tab.read(`${HOME}/kept.txt`), "kept\n");
    assert.equal(await tab.read(`${HOME}/jsx.tsx`), undefined);
  },

  async "keeps nothing in memory mode"(visit) {
    const [one, other] = await Promise.all([visit.open("?mode=memory"), visit.open("?mode=memory")]);
    await one.submit("echo one > only.txt");
    assert.equal(await other.read(`${HOME}/only.txt`), undefined);
    await one.page.reload();
    await one.ready();
    assert.equal(await one.read(`${HOME}/only.txt`), undefined);
  },

  async "opens in the next tab when this one closes"(visit) {
    const first = await visit.open();
    const second = await visit.tab();
    await second.status.getByText("open in another tab").waitFor();
    await first.submit("echo handed over > note.txt; sync");
    await first.page.close();
    await second.ready();
    assert.equal(await second.read(`${HOME}/note.txt`), "handed over\n");
  },

  async "offers a fresh start for a workspace that is broken"(visit) {
    const tab = await visit.open();
    await navigateTestPage(tab.page, new URL("preview-frame.html", visit.url).href);
    await tab.page.evaluate(breakStoredFiles);
    await navigateTestPage(tab.page, visit.url);
    await tab.offers("reload");
    tab.page.on("dialog", dialog => void dialog.accept());
    // Until the page has loaded again it still shows what was wrong.
    await Promise.all([tab.page.waitForEvent("load"), tab.page.locator("#start-fresh").click()]);
    await tab.ready();
    assert.match(await tab.read(`${HOME}/index.ts`) ?? "", /Hello/);
  },

  async "shows what a program writes"(visit) {
    const tab = await visit.open();
    await tab.submit("echo 'console.log(\"written outside\")' > index.ts; echo > another.ts");
    await tab.page.locator(".cm-content").getByText("written outside").waitFor();
    await tab.page.locator('#tabs [title="/home/user/another.ts"]').waitFor();
  },

  /** As an install does. The page may have only so many folders open at once. */
  async "follows a program that makes thousands of folders"(visit) {
    const tab = await visit.open("mode=memory");
    assert.equal(await tab.submit("mkdir -p .bun/cache/{1..3000} node_modules/{1..3000} made/{1..3000} && echo last > made/last.txt"), 0);
    await tab.lists(`${HOME}/made/last.txt`);
    assert.doesNotMatch(await tab.screen(), /Error/);
    assert.match(await tab.status.innerText(), /^Bun ready/);
  },

  async "saves what is edited"(visit) {
    const tab = await visit.open();
    await tab.page.locator(".cm-content").click();
    await tab.page.keyboard.press("ControlOrMeta+A");
    await tab.page.keyboard.type('console.log("edited here")');
    await tab.run.click();
    await tab.shows("\nedited here");
    assert.equal(await tab.read(`${HOME}/index.ts`), 'console.log("edited here")');
  },

  async "opens a project"(visit) {
    const tab = await visit.open("?template=hono");
    assert.match(await tab.read(`${HOME}/package.json`) ?? "", /hono/);
    assert.equal(await tab.submit("test -d /home/user && ls package.json"), 0);
  },
};

/** Runs in the page. */
async function breakStoredFiles(): Promise<void> {
  const spoil = async (folder: FileSystemDirectoryHandle): Promise<void> => {
    for await (const entry of folder.values()) {
      if (entry.kind === "directory") await spoil(entry);
      else await overwrite(entry);
    }
  };
  // The first bytes of a page can say what the file is, and a file that is something else is never deleted.
  const [page, kept] = [4096, 8];
  const overwrite = async (file: FileSystemFileHandle): Promise<void> => {
    const bytes = new Uint8Array(await (await file.getFile()).arrayBuffer());
    for (let at = 0; at < bytes.length; at += page) bytes.fill(0xa5, at + kept, at + page);
    const writer = await file.createWritable();
    await writer.write(bytes);
    await writer.close();
  };
  await spoil(await navigator.storage.getDirectory());
}
