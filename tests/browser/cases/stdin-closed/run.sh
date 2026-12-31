# A closed standard input is an empty one.
bun ends.ts <&-
bun -e 'console.log("reader", (await Bun.stdin.stream().getReader().read()).done)' <&-
bun -e 'for await (const line of console) console.log("line", line); console.log("console ends")' <&-
