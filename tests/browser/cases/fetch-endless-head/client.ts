// The requests fail soon, and until then the program still does other things.
const ports = (await Bun.file("ports").text()).split(" ");
const timer = new Promise(resolve => setTimeout(resolve, 1, "the timer ran"));
const failures = ports.map(port => fetch(`http://127.0.0.1:${port}/`).then(({ status }) => status, ({ name, code }) => `${name} ${code}`));
console.log((await Promise.all(failures.concat([timer as Promise<string>]))).join("\n"));
process.exit(0);
