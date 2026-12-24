const failing = (name) => ({ async [Symbol.asyncDispose]() { console.log(`~${name}`); throw new Error(name); } });
await using a = failing('a');
await using b = failing('b');
throw new Error('body');
