bun install --silent
bun run --silent tsc --noEmit; echo "right: $?"
echo 'export const value: string = 42;' > wrong.ts
bun run --silent tsc --noEmit --strict --pretty false wrong.ts; echo "wrong: $?"
bun run --silent tsc; echo "build: $?"
bun dist/index.js
