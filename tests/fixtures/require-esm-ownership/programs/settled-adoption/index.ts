function show(error) { console.log(`${error.constructor.name}: ${error.message}`); }

globalThis.adoptionError = new Error('settled adoption');
globalThis.q = Promise.reject(adoptionError);
try { require('./then.mjs'); } catch (error) { show(error); }
setTimeout(() => console.log('done'), 20);
