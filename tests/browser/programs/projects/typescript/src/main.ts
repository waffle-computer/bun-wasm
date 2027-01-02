import { area, largest, type Shape } from "./shapes.js";
const shapes: readonly Shape[] = [{ kind: "circle", radius: 1 }, { kind: "square", side: 3 }];
declare const console: { log(...words: unknown[]): void };
console.log(shapes.map(area).map(value => value.toFixed(2)).join(" "), largest(shapes)?.kind);
