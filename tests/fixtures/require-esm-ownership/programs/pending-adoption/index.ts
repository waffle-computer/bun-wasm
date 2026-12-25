function show(error) { console.log(`${error.constructor.name}: ${error.message}`); }

globalThis.q = new Promise((resolve, reject) => { globalThis.rejectQ = reject; });
try { require('./then.mjs'); } catch (error) { show(error); }
setTimeout(() => rejectQ(new Error('late adoption')), 0);
setTimeout(() => console.log('done'), 20);
