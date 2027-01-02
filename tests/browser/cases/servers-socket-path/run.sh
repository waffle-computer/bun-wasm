# The same over a socket that is a file.
bun echo.ts & while ! [ -s up ]; do sleep 0.02; done
bun ask.ts; wait $!; echo "status $?"
