# bun.waffleos.dev

The sandbox at the root of the site, the playground below `/playground/`, and a second Worker that answers for the origins of the previews.

```sh
bun install --frozen-lockfile
bun run build     # site/dist, from the programs in dist/
bun run deploy    # both Workers, and back to the versions before if a check fails
```

[Deploy the sandbox](../docs/sandbox-deployment.md) has the steps before and after. [Publish Bun's programs](../docs/program-publishing.md) is about the files of the package, which don't lie on this site.
