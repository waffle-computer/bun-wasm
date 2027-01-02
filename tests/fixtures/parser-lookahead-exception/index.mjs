// A speculative parse can mistake division after an else key for a regex.
// The real parse succeeds, and the guess must not leave a
// SyntaxError for the next module import to throw (@vercel/nft's static-eval.js).
import divided from "./lib/divided.cjs";

console.log("divided:", divided.else, divided.then);
const later = await import("./lib/later.mjs");
console.log("later import:", later.value);
