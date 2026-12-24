// What the global object has of an event target. In a main script nothing but the script sends
// events there; a web worker replaces most of these with its own (web_worker.ts).
(function (internal: { web: { EventTarget: typeof EventTarget }; reportError(error: unknown): void }) {
  "use strict";
  type Define = (name: string, value: unknown) => void;
  type Listener = EventListenerOrEventListenerObject | null;

  return function install(define: Define): void {
    const target = new internal.web.EventTarget();
    const functions = [
      function addEventListener(type: string, listener: Listener, options?: boolean | AddEventListenerOptions) { target.addEventListener(type, listener, options); },
      function removeEventListener(type: string, listener: Listener, options?: boolean | EventListenerOptions) { target.removeEventListener(type, listener, options); },
      function dispatchEvent(event: Event) { return target.dispatchEvent(event); },
      // There is nobody who could get a message.
      function postMessage(_message: unknown) {},
      function reportError(error: unknown) { internal.reportError(error); },
    ];
    for (const each of functions) define(each.name, each);
    for (const name of ["onmessage", "onerror"]) define(name, null);
  };
})
