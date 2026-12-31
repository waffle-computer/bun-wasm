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
  for kind in stream console fs writev; do
    closed $fd index.js $fd $kind
    [ $fd = 2 ] || grep -q EPIPE errors || echo "it does not say why"
  done
  closed $fd index.js $fd stream handled
  closed $fd callback.ts $fd callback handled
done
# Nobody reads from the start. `gone` says that the reader has closed the pipe.
unread() { exec <&-; : > gone; }
rm -f gone; { while ! [ -e gone ]; do sleep 0.02; done; bun -e 'for (let line = 0; line < 9; line++) console.log(line)' 2> errors; echo "a few lines: status $?" > status; } | unread; cat status errors
rm -f gone; { while ! [ -e gone ]; do sleep 0.02; done; bun batch.ts 1 2> rows; } | unread; cat rows
rm -f gone; { while ! [ -e gone ]; do sleep 0.02; done; bun batch.ts 2 2>&1 > rows; } | unread; cat rows
bun large.js 1 | cksum
bun large.js 2 2>&1 > /dev/null | cksum
