bun install --silent
bun run --silent eslint --no-color right.ts; echo "right: $?"
echo 'debugger;' > wrong.ts
bun run --silent eslint --no-color wrong.ts; echo "wrong: $?"
