# As many projects for Node start their TypeScript.
node -r ts-node/register prog.ts register; echo "status $?"
node -r ts-node/register/transpile-only prog.ts transpile-only; echo "status $?"
bun -r ts-node/register prog.ts bun; echo "status $?"
bun run --silent start; echo "status $?"
node --import 'data:text/javascript,import { register } from "node:module"; import { pathToFileURL } from "node:url"; register("ts-node/esm", pathToFileURL("./"));' prog.ts esm; echo "status $?"
