function show(error) { console.log(`${error.constructor.name}: ${error.message}`); }

const { inspect } = require('node:util');
globalThis.adoptionError = new Error('inspected adoption');
globalThis.q = new Promise((resolve, reject) => { globalThis.rejectQ = reject; });
try { require('./then.mjs'); } catch (error) { show(error); }
setTimeout(() => {
  rejectQ(adoptionError);
  setTimeout(() => {
    console.log('peek same', Bun.peek(q) === adoptionError);
    console.log('inspect rejected', inspect(q).includes('<rejected>'));
    console.log('done');
  }, 0);
}, 0);
