import Default, { names, state, describe, Kept } from './dep.mjs';
console.log(names, state, describe(), new Kept() instanceof Kept, Default.name);
await using mine = { async [Symbol.asyncDispose]() { console.log('~main', state); } };
console.log('main ends');
