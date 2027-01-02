// Sends back what it gets, and what it is of.
process.on("message", message => {
  const map = message instanceof Map ? "a Map" : typeof message;
  if (message === "send a function") {
    try { process.send!({ run() {} }); } catch (error) { process.send!((error as Error).name); }
    return;
  }
  process.send!([map, message]);
});
