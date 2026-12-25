const at = `http://127.0.0.1:${await Bun.file("port").text()}`;
const first = await fetch(at);
console.log(first.status, first.headers.get("x-from"), await first.text());
console.log((await (await fetch(`${at}/big`)).text()).length);
console.log(await (await fetch(`${at}/length`, { method: "POST", body: "y".repeat(200000) })).text());
const all = await Promise.all([1, 2, 3, 4, 5].map(async q => (await (await fetch(`${at}/slow?q=${q}`)).json()).slow));
console.log(all.join());
console.log(await (await fetch(`${at}/off`)).text());
export {};
