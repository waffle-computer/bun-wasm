# The same over a socket that is a file.
bun echo.js & while ! [ -s up ]; do sleep 0.02; done
bun ask.js; wait $!; echo "status $?"
