process.on("message", (message: { text?: string; wanted?: number }) => {
  if (message.wanted) process.send!({ text: "é😀".repeat(message.wanted) });
  else process.send!({ length: message.text!.length, isWhole: message.text === "é😀".repeat(message.text!.length / 3) });
});
