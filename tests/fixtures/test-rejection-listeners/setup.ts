// A program that watches unhandled rejections, and one that keeps them from everybody else.
import { afterAll } from "bun:test";

let seen = 0;
globalThis.addEventListener("unhandledrejection", () => void seen++, true);
globalThis.addEventListener("unhandledrejection", event => event.stopImmediatePropagation(), true);
afterAll(() => console.log("rejections seen:", seen));
