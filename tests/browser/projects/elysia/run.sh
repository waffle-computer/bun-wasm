set -e
bun install --silent
bun requests.ts bun server.ts
