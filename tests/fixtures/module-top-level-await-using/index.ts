// `await using` at the top of a module: disposed at the end of the module.
const resource = (name: string) => ({ name, async [Symbol.asyncDispose]() { await null; console.log(`~${name}`); } });
await using first = resource("first");
await using second = resource("second");
console.log(first.name, second.name);
