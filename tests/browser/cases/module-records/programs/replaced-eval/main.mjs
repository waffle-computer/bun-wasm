globalThis.eval = () => { throw new Error('replaced eval reached'); }; const lib = await import('./lib.cjs'); console.log('loaded', lib.default.x);
