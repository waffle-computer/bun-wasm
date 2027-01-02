/** The worker's builtins and the programs using them must agree on the same disposal keys. */
export function installDisposalSymbols(symbols: object): void {
  for (const name of ["dispose", "asyncDispose"]) {
    if (Object.hasOwn(symbols, name)) continue;
    Object.defineProperty(symbols, name, { value: Symbol.for("Symbol." + name) });
  }
}
