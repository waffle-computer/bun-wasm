bun install --silent
for part in index direct async; do bun $part.ts; echo "$part: $?"; done
