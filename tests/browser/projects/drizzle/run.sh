set -e
bun install --silent
bun run --silent drizzle-kit generate --name=first > /dev/null
cat migrations/0000_first.sql
echo
bun query.ts
