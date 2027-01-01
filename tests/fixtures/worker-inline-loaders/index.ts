// A data entry loads without executing its contents. A script can report a value.
const send = "postMessage(3)";
const cases: [string, Blob][] = [
  ["plain", new Blob([send], { type: "text/plain" })],
  ["plain charset", new Blob([send], { type: "text/plain;charset=utf-8" })],
  ["plain spaced", new Blob([send], { type: "text/plain; charset=utf-8" })],
  ["GeoJSON", new Blob([send], { type: "application/geo+json" })],
  ["text", new Blob([send], { type: "text/typescript" })],
  ["text file", new File([send], "worker.txt")],
  ["empty JSON object", new Blob(["{}"], { type: "application/json" })],
  ["JSON object", new Blob(['{"key":1}'], { type: "application/json" })],
  ["JSON array", new File(["[1,2]"], "worker.json")],
  ["invalid JSON", new Blob([send], { type: "application/json" })],
  ["JSONC", new Blob(["/* comment */ {}"], { type: "application/jsonc" })],
  ["JSON5", new Blob(["{item:2}"], { type: "application/json5" })],
  ["TOML", new File(["item = 2"], "worker.toml")],
  ["YAML", new File(["item: 2"], "worker.yaml")],
  ["CSS file", new File(["body {color:red}"], "worker.css")],
  ["CSS MIME", new Blob([send], { type: "text/css" })],
  ["unknown MIME", new Blob(["const x: number = 3; postMessage(x)"], { type: "application/unknown" })],
  ["unknown extension", new File([send], "worker.unknown")],
];

for (const [name, blob] of cases) {
  const url = URL.createObjectURL(blob);
  try {
    const worker = new Worker(url);
    const events: unknown[] = [];
    worker.onmessage = event => events.push(event.data);
    worker.onerror = () => events.push("error");
    const status = await new Promise<number>(resolve => worker.addEventListener("close", event => resolve(event.code)));
    console.log(name, JSON.stringify(events), status);
  } finally {
    URL.revokeObjectURL(url);
  }
}
