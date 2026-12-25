for (let attempt = 0; attempt < 2; attempt++) { try { const lib = await import('./lib.cjs'); console.log('loaded', lib.default.attempt); } catch (error) { console.log('failed', error.message); } }
