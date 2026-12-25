# CommonJS stack use

Class **Host feature**. Original adapter. No upstream source is copied.

The CommonJS loader in `bootstrap.js` executes a wrapper after resolving and preparing the module. `tests/fixtures/require-chain-stack` exercises nested requires, exceptions and removal of failed modules from the cache. The browser sets the recursion limit.
