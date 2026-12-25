bun install --silent
bun run --silent prisma validate --schema wrong.prisma > output 2>&1; echo "wrong: $? $(grep -o P1012 output | head -1)"
bun run --silent prisma generate --schema schema.prisma > output 2>&1; echo "generate: $?"
[ -e node_modules/.prisma/client/index.js ] || cat output
bun run --silent prisma db push --schema schema.prisma --skip-generate > output 2>&1; echo "tables: $?"
bun query.ts
