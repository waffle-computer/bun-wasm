# The playground

Bash and Bun run in the same Waffle system. The page draws the terminal with xterm.js and edits the same files
with CodeMirror. Scripts that call `/bin/sh` run in Dash.

Run `ls /usr/bin` in the terminal to see which programs you can use with `Bun.spawn` and `Bun.$`. For example,
GNU `sed -i` edits files in place, `tee` saves a copy of a pipeline's output and `readlink` prints the target of
a symbolic link. The base system lacks `chmod`, `getconf`, `git`, `mktemp` and `stat`.

## Build and open

[Build Bun's programs](development.md#build-buns-programs) first. Then download the system programs and build the page.

```sh
bun scripts/base-programs.ts dist/programs
cd web
bun install
bun run build                    # into web/dist
bun run preview                  # http://127.0.0.1:4173
```

| Setting | Means | Without it |
| --- | --- | --- |
| `BUN_WASM_GUESTS` | The folder with Bun's programs | `dist` |
| `WAFFLE_PROGRAMS` | The folder with the system's programs (`bash`, `ls`, …) and their `manifest.json` | `dist/programs` |
| `BUN_WASM_APP_OUT` | Where the page is written | `web/dist` |
| `BUN_WASM_PREVIEW_ORIGIN` | The domain for previews ([preview origins](preview-origins.md)) | `localhost`, for a page on this computer |
| `BUN_WASM_SITE` | The address where a host for plain files has the page, like `https://example.com`. The runner's policy in `_headers` names it | `http://localhost:4173` |

Without `bun-tools.wasm` the page is built too, and `bun check`, `bun lint` and `bun fmt` say that they are missing.

The page can lie on any host for plain files, under these conditions:

- It sends `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`. Without them the
  browser gives the page no shared memory, and the runtime doesn't start.
- `worker.js`, `lane-worker.js`, `programs/` and the runtime's other files lie at the root of the site.
- `programs/manifest.json` of the built page has only `bash`, because a start waits for every program in that list. The page
  registers the others, and each is downloaded when somebody first runs it. A page that was open while a new build was
  published may have to be loaded again for that, as for `bun install`. Saved files stay in a workspace
  that the browser keeps. With `?mode=memory` a reload deletes everything, so copy your work out first.
- `runner.js` has its [policy](guides/embed-in-a-page.md#the-runner-needs-a-policy). The build writes it into `_headers` for
  the address in `BUN_WASM_SITE`. A host that doesn't read that file needs it in its own settings. `bun run preview` sends
  one for the address that you open.
- If it sends a Content-Security-Policy, `script-src` allows `blob:`, which the module loader needs.
- For previews it needs a second address: a domain where every name under it leads to a host that answers as
  [Hosting](preview-origins.md#hosting) says, with a certificate for `*.<domain>`. On your own computer
  `*.localhost` does that already. Everything else works without one.

The programs are published compressed, as `.br` and `.gz`. `web/serve.ts` sends one of them at the plain address. If a
host doesn't do that, the page loads the `.gz` file and unpacks it itself. `LATENCY_MS=70 bun run preview` delays each
answer, to see what a slow connection costs.

## In the address

| Parameter | Does |
| --- | --- |
| `?demo=serve` | Starts a demo as soon as the page is ready |
| `?template=vite-react` | Opens a project in a workspace of its own. Run `bun install`, then `bun run dev` |
| `?mode=memory` | Keeps nothing. Each tab has files of its own |
| `?preview-origin=app.localhost:4173` | Another local domain for previews |

## How it behaves

**Files** are kept in the browser (OPFS), one volume for the examples and one for each project. One tab at a time has a
workspace. Another tab says so, waits, and takes over when the first one closes. If the browser's copy can't be opened,
the page offers a fresh start.

**The shell** marks its prompts with OSC 133, as terminals do for shell integration. The page learns from the marks
when a line begins and ends, and with which status. It reads nothing else out of the text.

**Run** saves the open file and submits a line to the shell, so it is in the history like a typed one. **Stop** presses
Ctrl-C. A second Stop kills what still runs.

**Demos** write their files when they are missing and never change existing ones. If a demo's code changes in a way
that an old copy would get wrong, the demo gets a new file name.

**Servers.** Each port that a program opens gets a link in the terminal. A server that Run or a demo has started is
also shown above the terminal. The page asks the kernel which process group a port belongs to and compares it with the
one in front of the terminal.

## Tests

```sh
bun tests/browser/playground/run.ts                          # all cases, Chromium
bun tests/browser/playground/run.ts --browser webkit files   # those with "files" in their name
```

They use the built page as a visitor does. Each case has a browser profile of its own.

The cases called `terminal: …` type at programs that ask questions. After each the whole screen has to be what a
terminal on Linux showed. `tests/browser/terminal/` has the programs, the sessions and those screens.
`bun tests/browser/terminal/native.ts` writes the screens anew, with the Bun that runs it.

`bun tests/browser/pi/run.ts` installs Pi, a coding agent from npm, in the same page and works with it: a program
beside it stands in for the model. `bun tests/browser/pi/native.ts` does the same with Bun on Linux, to compare.

## Where things are

| File | Has |
| --- | --- |
| `web/src/playground/playground.ts` | What the page does |
| `web/src/playground/shell.ts` | `bash` on a terminal, and what its marks say |
| `web/src/workspace.ts` | One tab at a time, start and end of the system |
| `web/src/system.ts` | The runtime with Bun in it |
| `web/src/editor.ts` | The editor over a folder |
| `web/src/servers.ts` | Which servers there are |
| `web/src/playground/showcase-copy.ts`, `web/src/examples.ts` | The page's texts and the demos |
| `scripts/build-app.ts` | The build of this page and of the [sandbox](sandbox.md) |
