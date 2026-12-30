# Stack call sites

Class **Host feature**. Original adapter. No upstream source is copied.

`stack_trace.ts` and `host_call_sites.ts` adapt the browser stack to the CallSite methods used by JavaScript packages. `stack_capability.ts` tests whether the browser supplies structured frames. On hosts with text stacks the adapter parses captured text on demand. `scripts/host-stack-capability.test.ts` exercises the contract in each browser.
