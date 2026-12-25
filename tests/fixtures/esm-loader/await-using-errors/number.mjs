await using a = { async [Symbol.asyncDispose]() { console.log('~a'); } };
await using b = 1;
console.log('not reached');
