import { mock } from 'bun:test'; import dep from './dep.mjs'; mock.module('./dep.mjs', () => ({ default: 'replacement' })); const again = await import('./dep.mjs'); console.log(dep, again.default);
