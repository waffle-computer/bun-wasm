// The global BuildMessage and ResolveMessage: Bun's names for what its parser, bundler and resolver
// report. A program only compares with them, since neither can be constructed.
(function (_internal: BunWasm.Internal) {
  "use strict";
  const ILLEGAL_CONSTRUCTOR = "ERR_ILLEGAL_CONSTRUCTOR";

  // The runtime's messages come from several places, and all carry the name.
  function messageClass(name: string) {
    const Message = class extends Error {
      constructor() {
        super();
        throw Object.assign(new TypeError("Illegal constructor"), { code: ILLEGAL_CONSTRUCTOR });
      }
      static [Symbol.hasInstance](value: unknown): boolean {
        return typeof value === "object" && value !== null && (value as { name?: unknown }).name === name;
      }
    };
    Object.defineProperty(Message, "name", { value: name });
    Object.defineProperty(Message.prototype, "name", { value: name, configurable: true });
    Object.defineProperty(Message.prototype, Symbol.toStringTag, { value: name, configurable: true });
    return Message;
  }

  const BuildMessage = messageClass("BuildMessage");
  const ResolveMessage = messageClass("ResolveMessage");
  return { BuildError: BuildMessage, BuildMessage, ResolveError: ResolveMessage, ResolveMessage };
})
