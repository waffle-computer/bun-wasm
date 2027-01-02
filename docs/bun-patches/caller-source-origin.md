## Caller source origin

The original adapter in `caller_origin.ts` reads structured filenames when the browser offers them. Otherwise it parses the captured stack as text. The tests cover generated functions, encoded URLs, lexical bindings and missing positions.

Text stacks don't tell an evaluated script from a loaded one. Its `sourceURL` can be any address, so `displayName` in `web/src/engine-host.js` takes only the addresses of its own page for the host's there. The fixture is `caller-source-origin-source-url`.
