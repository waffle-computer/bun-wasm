# Publish Bun's programs

`installBun()` without `programs` downloads what was published with that version of the package: Bun, its package manager and its tools. `src/published-programs.generated.ts` says where they are.

Nothing is built for a publication. The files are the ones that a CI run on `main` built and tested in Chromium, Firefox and WebKit:

```sh
bun install --frozen-lockfile
bun install --cwd site --frozen-lockfile
bun scripts/publish-programs.ts --run 123456789
```

The number is the last part of the run's address on GitHub. The files of a run are kept for 30 days.

The script asks GitHub through `gh`. It reads `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` from the environment, and never prints them. The token needs write access to the bucket and nothing else.

## What it refuses

It publishes nothing when

- the run is not CI for a push to `main`, or hasn't succeeded as a whole;
- the run left out a job that builds or tests the programs, because its change can't have touched them. The refusal then names the run that tested the same programs, or says that there is none;
- its commit is not on `main`;
- a receipt names another commit than the run, or a file has another hash than its receipt says;
- a program has no `.prepared.json`. Each page would have to prepare it first.

## Where the files go

Each file is stored compressed as `<sha256>/<name>.gz`, where the hash is of the Wasm file itself. A file that is there already is compared and never written again. After each upload the script reads the public address as a page of another site would, and checks the bytes, their type, that they may be cached for ever, and that every site may read them.

Bun comes last. The descriptor in the package changes only when all three are there.

The files are in the R2 bucket `bun-wasm-guests`, which has the public name `bun-artifacts.shaulavo.dev`. Keep both: published versions of the package point to them.
