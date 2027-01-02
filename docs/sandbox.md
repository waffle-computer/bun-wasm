# The sandbox

A page that starts a web project from a template and shows it beside its files. It runs `bun install` and
`bun run dev` in the browser. The project's own framework compiles it there, watches the files and updates the page.

```sh
cd sandbox
bun install
bun run build        # needs the same programs as the playground
bun run preview      # http://127.0.0.1:4173
```

The build and its settings are those of the [playground](playground.md#build-and-open). `site/build.ts` puts the sandbox
at the root of the public site and the playground under `/playground/` ([deployment](sandbox-deployment.md)).

## How it behaves

**Projects.** Each template has a folder in one volume, `/home/user/<template>`. `?template=next` opens one. Another
template stops the dev server and starts that of the other project, without a new page. All edits stay.

**Editing.** A file is saved 350 ms after the last key. The framework sees the change as it would on a computer.

**The dev server** runs on a terminal that takes keys, so Vite's shortcuts and Ctrl-C work. The preview shows port 5173,
or the first port if the project doesn't open that one.

**Reset template** deletes the project and writes the template again.

**Full storage.** When an install or a write fails and the browser has less than 256 MiB left, the page deletes the
packages and build outputs of the project that was opened longest ago, and tries again. It never deletes sources.

**A second tab** waits until the first one closes.

## Tests

```sh
bun tests/browser/sandbox/run.ts            # all cases, Chromium
bun tests/browser/sandbox/run.ts next       # those with "next" in their name
```

One case for each template installs it from the npm registry, uses its page, edits a file and waits for the change.

What is known to fail is skipped and stands with its reason in `skips` in `cases.ts`. The run prints and counts it. `--with-skipped`
runs it too, to find what passes by now.

## Where things are

| File | Has |
| --- | --- |
| `sandbox/src/sandbox.ts` | What the page does |
| `sandbox/src/projects.ts` | The projects' folders, reset, and making room |
| `sandbox/src/dev-server.ts` | `bun install`, then `bun run dev` |
| `sandbox/src/preview.ts` | Which port the frame shows, and whether it loaded |
| `sandbox/template*` | The templates |

The rest it shares with the playground.
