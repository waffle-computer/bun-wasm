process.on("message", ({ text }: { text: string }) => process.send!({ size: text.length, text: text.replaceAll("é", "ü") }));
