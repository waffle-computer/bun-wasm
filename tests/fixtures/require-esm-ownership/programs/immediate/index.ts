function show(error) { console.log(`${error.constructor.name}: ${error.message}`); }

try { require('./parent.mjs'); } catch (error) { show(error); }
try { require('./throws.mjs'); } catch (error) { show(error); }
console.log('done');
