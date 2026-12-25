bun install --silent
for part in check sync watch; do echo "== $part"; bun $part.cjs; echo "status $?"; done
echo 'const answer: number = 42; console.log(answer);' > entry.ts
bun run --silent esbuild entry.ts --bundle --log-level=warning --outfile=bundle.js; echo "command: $?"
bun bundle.js
