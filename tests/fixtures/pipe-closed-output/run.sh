# What a program notices when nobody reads its output any more, and that all of a long output arrives.
closed() { # FD PROGRAM ARGUMENT...
  fd=$1; shift
  if [ "$fd" = 1 ]; then
    { bun "$@" 2> errors; echo $? > status; } | head -c 1 > first
  else
    { bun "$@" 2>&1 > /dev/null; echo $? > status; } | head -c 1 > first
  fi
  echo "$*: wrote $(cat first), status $(cat status)"
}
for fd in 1 2; do
  for kind in stream fs writev; do
    closed $fd index.js $fd $kind
    [ $fd = 2 ] || grep -q EPIPE errors || echo "it does not say why"
  done
  closed $fd index.js $fd stream handled
  closed $fd callback.ts $fd callback handled
done
# Nobody reads from the start. `gone` says that the reader has closed the pipe.
unread() { exec <&-; : > gone; }
# The console ignores that, and the program goes on.
told() { echo "$1: $(cat marker), status $(cat status)"; rm -f marker status; }
rm -f gone; { bun console.ts stdout gone; echo $? > status; } | unread; told "stdout, closed"
rm -f gone; { bun console.ts stderr gone 2>&1 > /dev/null; echo $? > status; } | unread; told "stderr, closed"
{ bun console.ts stdout; echo $? > status; } | head -c 1 > first; told "stdout, closed later"
{ bun console.ts stderr 2>&1 > /dev/null; echo $? > status; } | head -c 1 > first; told "stderr, closed later"
rm -f gone; { while ! [ -e gone ]; do sleep 0.02; done; bun batch.ts 1 2> rows; } | unread; cat rows
rm -f gone; { while ! [ -e gone ]; do sleep 0.02; done; bun batch.ts 2 2>&1 > rows; } | unread; cat rows
bun large.js 1 | cksum
bun large.js 2 2>&1 > /dev/null | cksum
