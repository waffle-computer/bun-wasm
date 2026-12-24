# `bun run` with scripts of a package, which are other programs.
bun run build 2> err; echo "status $?"; cat err
bun run fails 2> /dev/null; echo "status $?"
bun run both 2> /dev/null; echo "status $?"
# Bun waits for the script, and a signal for Bun is for the script too.
bun run long 2> /dev/null & while ! [ -s pid ]; do sleep 0.02; done
kill $!; wait $!; echo "status $?"
kill -0 "$(cat pid)" 2> /dev/null || echo "the script is gone"
