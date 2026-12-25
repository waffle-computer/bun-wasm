set -e
bun install --silent
echo "from TypeScript"
bun requests.ts bun src/main.ts
bun run --silent nest build
echo "built"
bun requests.ts bun dist/main.js
