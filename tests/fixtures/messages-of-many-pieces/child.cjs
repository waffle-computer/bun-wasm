process.on("message", ({ text }) => process.send({ size: text.length, text: text.replaceAll("é", "ü") }));
