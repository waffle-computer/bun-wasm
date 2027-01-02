using a = { [Symbol.dispose]() { console.log('~a'); } };
await using b = { async [Symbol.asyncDispose]() { throw new Error('b'); } };
