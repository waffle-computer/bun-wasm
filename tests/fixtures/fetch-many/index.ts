// More requests at once than Bun lets under way: the others wait for their turn. Neither an answer that nobody reads
// nor a request that fails or is given up holds them up.
const MANY = 1000;
const UNDER_WAY = 256;
const FILLING = "x".repeat(100);
const busy = Promise.withResolvers<void>();
let held = 0;
function hold(): Promise<Response> {
  if (++held === UNDER_WAY) setTimeout(busy.resolve, 50);
  return new Promise(() => {});
}
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(request) {
    const { pathname } = new URL(request.url);
    return pathname === "/hold" ? hold() : new Response(`${pathname} ${FILLING}`);
  },
});
const root = `http://127.0.0.1:${server.port}`;
const many = <T>(one: (index: number) => Promise<T>) => Promise.all(Array.from({ length: MANY }, (_, index) => one(index)));
const isRight = (text: string, index: number) => text === `/${index} ${FILLING}`;

const read = await many(async index => (await fetch(`${root}/${index}`)).text());
console.log("read at once:", read.filter(isRight).length);

const answers = await many(index => fetch(`${root}/${index}`));
const later = await Promise.all(answers.map(answer => answer.text()));
console.log("read when all have answered:", later.filter(isRight).length);

const unused = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
const nobody = `http://127.0.0.1:${unused.port}/`;
await unused.stop(true);
const failed = await many(() => fetch(nobody).then(() => "answered", ({ code }) => code as string));
console.log("refused:", failed.filter(code => code === "ConnectionRefused").length);

const controller = new AbortController();
const givenUp = many(() => fetch(`${root}/hold`, { signal: controller.signal }).then(() => "answered", ({ name }) => name as string));
const next = fetch(`${root}/next`).then(answer => answer.text());
await busy.promise;
console.log("under way:", held);
controller.abort();
console.log("given up:", (await givenUp).filter(name => name === "AbortError").length);
console.log("the next one:", (await next).startsWith("/next "));
await server.stop(true);
