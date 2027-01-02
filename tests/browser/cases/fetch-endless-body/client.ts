// While a body comes that has no end, timers run, and a signal ends it, whichever way it is read.
const root = `http://127.0.0.1:${await Bun.file("port").text()}`;
const TICKS = 20;

async function readPieces(answer: Response): Promise<void> {
  const reader = answer.body!.getReader();
  while (!(await reader.read()).done);
}
const ways: Record<string, (answer: Response) => Promise<unknown>> = {
  whole: answer => answer.arrayBuffer(),
  pieces: readPieces,
};

function abortAfterTicks(controller: AbortController): void {
  let ticks = 0;
  const timer = setInterval(() => {
    if (++ticks < TICKS) return;
    clearInterval(timer);
    controller.abort();
  }, 1);
}
const outcome = (work: Promise<unknown>) => work.then(() => "came to its end", ({ name }) => name as string);

for (const path of ["/open", "/chunked", "/silent"]) {
  for (const [way, read] of Object.entries(ways)) {
    const controller = new AbortController();
    const answer = await fetch(root + path, { signal: controller.signal });
    abortAfterTicks(controller);
    const aborted = await outcome(read(answer));
    const late = await outcome(read(await fetch(root + path, { signal: AbortSignal.timeout(100) })));
    console.log(path, way, aborted, late);
  }
}
process.exit(0);
