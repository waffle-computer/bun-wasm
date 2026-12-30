# Deploy the owner's sandbox

The existing Cloudflare Worker `bun-wasm` serves the sandbox at
https://bun.waffleos.dev/ and the terminal playground at `/playground/`.
Deploy merged main whenever a framework template lands, even when that framework
does not run successfully yet.

Use a clean checkout of current `origin/main`. From the repository root:

```sh
source env.sh
bun scripts/ci-install.ts --frozen-lockfile --ignore-scripts
(cd web && bun ../scripts/ci-install.ts --frozen-lockfile)
(cd sandbox && bun ../scripts/ci-install.ts --frozen-lockfile)
(cd site && bun ../scripts/ci-install.ts --frozen-lockfile)
```

Put Bun's three programs with their receipts into `dist/`. They have to come from the
commit that you deploy: take the artifact `browser-program` of its CI run, or build them
([Development](development.md#build-buns-programs)). Then build:

```sh
gh run download <run> --name browser-program --dir dist
bun scripts/ci-browser-program.ts verify dist
(cd site && bun run build && bun run wrangler deploy --dry-run)
```

The build stops when `BUN_WASM_KIT` is set, and when the receipt of one of the three programs names
another C library than the pinned one. It always downloads the programs of the system from the release that
`scripts/base-programs.json` names, whatever `WAFFLE_PROGRAMS` says.

With Cloudflare authentication available to the pinned Wrangler, publish:

```sh
(cd site && bun run deploy)
```

This command builds both apps, then runs `site/deploy.ts`.
That script records the version each Worker is serving and uploads this build as a new
version of each. It moves the preview Worker's traffic to its new version and waits
until a preview host answers exactly as this build would: the service worker, the
relay, the framed bootstrap and the top-level refusal. Only then does it move the site
Worker's traffic and wait until each file of the build is at its address on the live site: the
pages, the templates, the runtime's files and all programs. It also checks that `/runner.js`, and
no other file, has the [policy](guides/embed-in-a-page.md#the-runner-needs-a-policy) for the site's
address. `site/build.ts` takes that address from `site/wrangler.jsonc`. If any step fails, it moves both
Workers back to the recorded versions and exits non-zero.

The sandbox picker and template payload build use
`sandbox/src/template-catalog.ts`, which includes every entry from
`web/src/playground/project-templates.ts`. Adding a shared template therefore adds
it to both apps on the next deployment. The template tests check inclusion and
that each entry exports a valid project with its initial editor file.

After publishing, inspect `/deployment.json` for the source commit, installed
Waffle version and picker entries. Then use the site as a visitor does, also in Safari
on an iPhone: open a template, wait for its page, and click its button.

Every template of the picker has a case in `tests/browser/sandbox/`, which runs on a
local build. A template that fails there does not leave the picker or stop a deployment.

Bun's programs and those of the system ship compressed only, as `.br` and `.gz`: some
hosts take no file as large as the plain one. The Worker (`site/worker.ts`) and
`web/serve.ts` pick one by `Accept-Encoding` and send it with a native
`Content-Encoding`, so the browser downloads the smaller file at the ordinary address.
`site/build.ts` compresses with Brotli's quality 11. Other builds use 5, and
`BUN_WASM_BROTLI_QUALITY` overrides both.

To inspect the current deployment or restore a previous version:

```sh
(cd site && bun run wrangler deployments list)
(cd site && bun run wrangler rollback <previous-version-id>)
(cd site && bun run wrangler deployments list --config wrangler.preview.jsonc)
(cd site && bun run wrangler rollback <previous-version-id> --config wrangler.preview.jsonc)
```

`site/deploy.ts` prints both recorded versions before it deploys. Roll the two Workers back
together when a release changed the preview protocol.

Routes and custom domains are not versioned, and a rollback does not restore them, so
`bun run deploy` never changes them. Change them on their own, then check both hosts:

```sh
(cd site && bun run wrangler triggers deploy)
(cd site && bun run wrangler triggers deploy --config wrangler.preview.jsonc)
```

A Worker's first deploy, which creates it and its routes, is
`(cd site && bun run wrangler deploy)`, with `--config wrangler.preview.jsonc` for the
preview Worker.

## Preview origins

Each running dev server gets its own origin, `https://<id>-<port>-pv.waffleos.dev/`
([preview origins](preview-origins.md)). The site sets `BUN_WASM_PREVIEW_ORIGIN`
itself: `site/build.ts` reads `PREVIEW_DOMAIN` (`waffleos.dev`) from
`site/wrangler.preview.jsonc` and overwrites any value in the environment, so don't
export it for a site build. Only the playground and sandbox builds on their own
(`bun web/build.ts`, `bun sandbox/build.ts`) read it from the environment.

The `bun-wasm-preview` Worker (`site/wrangler.preview.jsonc`) answers every
`*-pv.waffleos.dev/*` request and accepts frames only from `https://bun.waffleos.dev`.
Its route depends on the proxied wildcard record `AAAA *.waffleos.dev 100::`.
Previews don't use `shaulavo.dev` because `*.shaulavo.dev` is a DNS-only wildcard for
private Mesh apps.
