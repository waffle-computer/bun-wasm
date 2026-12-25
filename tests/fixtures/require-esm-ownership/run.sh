# Who owns the rejection of a module that `require` has loaded: the caller that caught it, and nobody after.
for program in /programs/*; do
  echo "== ${program##*/}"
  bun run "$program/index.ts" 2>&1; echo "status $?"
done
