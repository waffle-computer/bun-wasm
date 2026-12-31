const show = async (path: string, body?: unknown): Promise<void> => {
  const answer = await fetch(`http://localhost:48303${path}`, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  console.log(path, answer.status, await answer.text());
};
await show("/cats", { name: "Mia", age: 3, extra: true });
await show("/cats", { name: "Mia", age: -1 });
await show("/cats");
await show("/cats/0");
await show("/cats/7");
await show("/cats/x");
export {};
