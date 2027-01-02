// Code of `bun -e`, `bun -p` and `bun -` has the built-in modules as globals.
import { spawnSync } from "node:child_process";
const code = 'const names = ["ffi","assert","async_hooks","child_process","cluster","dgram","diagnostics_channel","dns","domain","events","fs","http","http2","https","inspector","net","os","path","perf_hooks","punycode","querystring","readline","stream","sys","timers","tls","trace_events","tty","url","util","v8","vm","wasi","sqlite","worker_threads","zlib","constants","string_decoder","buffer","jsc"]; console.log(names.map(name => name + ":" + typeof globalThis[name]).join(" ")); console.log(fs === require("fs"), path.basename("/a/b"), "fs" in globalThis, Object.keys(globalThis).includes("fs")); { const fs = 1; console.log(fs); } os = 5; console.log(os);';
const run = (args: string[], input?: string) => { const { status, stdout, stderr } = spawnSync(process.execPath, args, { encoding: "utf8", input }); console.log(status, stdout, stderr); };
run(["-e", code]);
run(["-p", "typeof fs"]);
run(["-"], "console.log(typeof fs)");
// A preload finds them too.
const preload = "--preload=./preload.ts";
run([preload, "-e", "console.log(typeof fs)"]);
run([preload, "-p", "typeof fs"]);
run([preload, "-"], "console.log(typeof fs)");
