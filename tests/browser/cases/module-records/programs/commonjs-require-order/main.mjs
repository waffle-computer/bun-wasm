import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);
const a = require('./a.cjs'); a.count = 2; const nsA = await import('./a.cjs');
const nsB = await import('./b.cjs'); const b = require('./b.cjs');
console.log(nsA.default === a, nsA.count, nsB.default === b, globalThis.runs);
