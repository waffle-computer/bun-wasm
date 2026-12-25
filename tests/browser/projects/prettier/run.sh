bun install --silent
echo 'export const message = 1;' > right.js
bun run --silent prettier --check right.js 2>&1; echo "right: $?"
echo 'export  const message=1' > wrong.js
bun run --silent prettier --check wrong.js 2>&1; echo "wrong: $?"
bun run --silent prettier wrong.js
