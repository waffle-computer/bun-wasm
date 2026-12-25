import dep from './dep.mjs'; import { unlinkSync } from 'node:fs'; unlinkSync('dep.mjs'); try { await import('./dep.mjs'); console.log(dep, 'loaded'); } catch { console.log(dep, 'missing'); }
