# Startup errors

Class **Host feature**. Original adapter. No upstream source is copied.

`web/src/engine-host.js` runs the bootstrap factory before the entry point. If the factory throws, `web/src/bootstrap-failure.ts` reads the error fields independently, preserving a usable message even when a stack getter throws. The adapter reports the error to stderr and exits with status 70. `scripts/bootstrap-error-reporting.test.ts` covers string, object, null and accessor failures.
