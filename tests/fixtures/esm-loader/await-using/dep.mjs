const resource = (name, wait = null) => ({ name, async [Symbol.asyncDispose]() { await wait; console.log(`~${name}`); } });
const sync = (name) => ({ name, [Symbol.dispose]() { console.log(`~${name}`); } });
using early = sync('early');
await using first = resource('first');
await using nothing = null;
using between = sync('between');
await using fallback = sync('fallback'), last = resource('last', new Promise(resolve => setTimeout(resolve, 5)));
export const names = [early, first, nothing, between, fallback, last].map(one => one?.name);
export let state = 'open';
export function describe() { return `${Kept.name} ${state}`; }
export class Kept { static of = names.length; }
export default class {}
console.log(describe(), Kept.of);
async function local() { await using mine = resource('mine'); return mine.name; }
console.log(await local());
state = 'over';
