# Bun among other programs of a shell: arguments, pipes, files, children and statuses.
bun --version | grep -c '^1\.4\.'
bun -e 'console.log(1 + 1)'
echo from stdin | bun -e 'console.log((await Bun.stdin.text()).trim().toUpperCase())'
bun -e 'process.stdout.write("x".repeat(300000))' | wc -c
bun -e 'console.log(Bun.spawnSync(["echo", "child"]).stdout.toString().trim())'
bun -e 'const child = Bun.spawn(["sh", "-c", "echo a; exit 3"]); console.log((await child.stdout.text()).trim(), await child.exited)'
bun -e 'for (let i = 0; i < 20; i++) await Bun.spawn(["echo", "x"], { stdout: "ignore" }).exited; console.log("20 children")'
bun -e 'console.log((await Bun.$`echo shell | cat`.text()).trim())'
bun -e 'await Bun.write("message", "before\n"); await Bun.$`sed -i s/before/after/ message && ln -s message link`; console.log((await Bun.file("link").text()).trim())'
bun -e 'throw new Error("broken")' 2> error; echo "status $?"; grep -c 'error: broken' error
bun -e 'process.exit(7)'; echo "status $?"
bunx --version | grep -c '^1\.4\.'
node -p 'process.version.length > 3'
bash -c 'exec bun -e "console.log(process.argv.length); process.exit(5)"; echo unreachable'; echo "status $?"
