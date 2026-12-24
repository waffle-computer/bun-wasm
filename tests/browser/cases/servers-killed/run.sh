# Nothing holds the port of a server that was killed.
ask() { bun -e 'console.log(await (await fetch("http://localhost:4100")).text())'; }
bun fixed.js one & while ! [ -s up-one ]; do sleep 0.02; done
ask; kill -9 $!; wait $!; echo "status $?"
bun fixed.js two & while ! [ -s up-two ]; do sleep 0.02; done
ask; kill $!; wait $!; echo "status $?"
