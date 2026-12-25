# Next.js sends no telemetry from a page, unless the environment has its own word on it.
bun -p process.env.NEXT_TELEMETRY_DISABLED
NEXT_TELEMETRY_DISABLED=0 bun -p process.env.NEXT_TELEMETRY_DISABLED
# What Bun starts has it too.
cat > /tmp/start.js <<'JS'
const child = Bun.spawnSync(["/bin/sh", "-c", 'echo "in a child: $NEXT_TELEMETRY_DISABLED"']);
console.log(child.stdout.toString().trim());
JS
bun /tmp/start.js
