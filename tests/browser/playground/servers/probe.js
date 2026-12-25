// Runs in a previewed page, and answers what a test asks it with a message. A browser driver doesn't see every frame of
// another site, and the page that shows a preview has nothing but messages either.
addEventListener("message", ({ data, source }) => {
  if (typeof data?.ask !== "number") return;
  const answer = (given) => source.postMessage({ answer: data.ask, ...given }, "*");
  Promise.resolve().then(() => new Function(`return ${data.code}`)()).then(value => answer({ value }), error => answer({ error: String(error) }));
});
