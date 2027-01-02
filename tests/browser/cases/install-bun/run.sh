set -eu
/opt/bin/bun -e 'console.log(process.execPath, 6 * 7)'
/opt/bin/node -e 'console.log(40 + 2)'
/opt/bin/bunx --version | grep -c '^1\.4\.'
echo 'debugger;' > input.js
echo 'export default [{rules:{"no-debugger":"error"}}];' > eslint.config.js
result=0
/opt/bin/bun lint -f json input.js > result.json || result=$?
test "$result" = 1
grep -c no-debugger result.json
