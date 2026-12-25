# Context scripts

Class **Host feature**. Original adapter. No upstream source is copied.

`crates/bunwasm-runtime/src/js/builtins.js` implements the context operations of `node:vm` in the Worker. Direct eval looks up names on the supplied context, then on the Worker global. Bind the evaluator outside the context so a getter named `eval` cannot intercept parsing. This is a partial realm and provides no security boundary. `scripts/vm-context.test.ts` covers the global binding, strict errors, closure lookup and Next.js manifest assignment.
