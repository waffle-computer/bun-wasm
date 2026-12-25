# Each folder is a program of a few modules, or a text for `bun -e`: names that collide with those of
# the loader, early errors, writes to imports, and files that go away while modules load.
for program in /programs/*; do
  cd "$program"
  echo "== ${program##*/}"
  if [ -f eval.txt ]; then bun -e "$(cat eval.txt)" 2> /tmp/error; else bun main.mjs 2> /tmp/error; fi
  echo "status $? $(grep -oE "SyntaxError|Cannot find module '[^']*'" /tmp/error | head -n 1)" | sed 's/ $//'
done
