import { appendFileSync } from "node:fs";

/** Writes down what it was shown, and answers `LEVEL` about the package `ABOUT`. */
export const scanner: Bun.Security.Scanner = {
  version: "1",
  async scan({ packages }) {
    const seen = packages.map(({ name, version }) => `${name}@${version}`).toSorted();
    appendFileSync("scans", `scan: ${seen.join(" ")}\n`);
    const level = process.env.LEVEL;
    if (level !== "fatal" && level !== "warn") return [];
    const found = packages.filter(({ name }) => name === process.env.ABOUT);
    return found.map(({ name }) => ({ package: name, level, description: "An advisory of the test.", url: null }));
  },
};
