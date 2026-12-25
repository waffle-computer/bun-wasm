# AsyncLocalStorage across rejected awaits, handlers, generators and `for await`, in code from a file and
# in code that the program compiles itself. The lines are Node's, but for the two gaps that
# docs/engine-browser.md names: `P4 delegate.catch` is d3 there and `P4 return.finally` is r2.
bun /rejection/index.ts > /tmp/lines; echo "status $?"; cat /tmp/lines
for way in constructor eval vm; do
  bun /runtime/prepare-runtime-rejection.ts $way > "/tmp/$way"; echo "$way: status $?"
  cmp "/tmp/$way" /tmp/lines && echo "$way: the same lines"
done
for part in probe transforms live-map cache parent-loop; do bun "/runtime/prepare-$part.ts"; done
