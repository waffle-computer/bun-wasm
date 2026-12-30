// A function that awaits the one that failed is named with `async`, and a caller that awaits nothing isn't named.
async function leaf() { await 0; throw new Error("late"); }
async function parent() { const value = await leaf(); return value; }
function plain() { return parent(); }
const names = (error: unknown) => (error as Error).stack!.split("\n").map(line => line.replace(/ \(.*\/index\.ts:(\d+):\d+\)$/, " on line $1"));

try {
  await plain();
} catch (error) {
  console.log(names(error).join("\n"));
}
