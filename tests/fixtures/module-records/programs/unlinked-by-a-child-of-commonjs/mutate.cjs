const r = Bun.spawnSync([process.execPath, '-e', "require('node:fs').unlinkSync('dep.mjs')"]); if (r.exitCode !== 0) throw new Error(r.stderr.toString());
