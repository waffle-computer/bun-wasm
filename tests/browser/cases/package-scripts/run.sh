# `bun run` with scripts of a package, which are other programs.
bun run build 2> err; echo "status $?"; cat err
bun run fails 2> /dev/null; echo "status $?"
bun run both 2> /dev/null; echo "status $?"
# The shell of the script is the process that Bun was, so signals get there.
bun run long 2> /dev/null & while ! [ -s pid ]; do sleep 0.02; done
[ "$(cat pid)" = $! ] && echo same; kill $!; wait $!; echo "status $?"
