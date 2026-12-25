// The request fails soon, and until then the program still does other things.
const url = `http://127.0.0.1:${await Bun.file("port").text()}/`;
const timer = new Promise(resolve => setTimeout(resolve, 1, "the timer ran"));
const [answer, other] = await Promise.all([fetch(url).then(({ status }) => status, ({ name, code }) => `${name} ${code}`), timer]);
console.log(answer, "and", other);
process.exit(0);
