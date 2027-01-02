# Unix socket adapter

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| Node Unix socket adapter | Host feature | Original path, address and error translation over Waffle's Unix stream handles. |

This is an original adapter, not copied or adapted upstream source: `net_path.ts`, with the Node facade
in `node_net.js` and the HTTP code in `net.js`. The sockets are the kernel's, through the C library
(`crates/bunwasm-net/src/address.rs`).

Relative names join the working directory without normalizing dots or symlinks. A leading NUL selects the
abstract names, unchanged, and is looked for before that join. Any other NUL is EINVAL. A path that is
longer than a socket's address can hold is an error of the call. Node servers show the path they were
given in `address()`, and such sockets have no IP address, family or port. HTTP `socketPath` selects the
connection independently of the request's URL, and the agent's pool keeps socket names apart.

Listener overload selection is an original correction in `net_address.ts`,
with minimal wiring in the existing `node_net.js` and `net.js` factories.
A number or string `port` selects TCP before an optional `path` is read. An
explicitly undefined or null `port` also selects TCP on an unused port. An
omitted port leaves a real Unix path selected. This accepts adapter-node 5.3.2's
`{ path: false, host, port }` without treating `false` as a socket name.
The connection overload is unchanged. Selected TCP ports still use the existing
validators, and selected Unix paths still use `net_path.ts`.

The behavioral reference is Node v26.12.1's `lib/net.js`,
`Server.prototype.listen`. No Node implementation is copied.
`scripts/package-port-http.test.ts` runs the actual TCP and HTTP factories with
a recording host boundary and runs native Node TCP controls. It checks port
precedence, omitted versus explicit undefined fields, an unread unused path
getter, invalid ports, and selected Unix path errors. The `net-unix-path` fixture and
`tests/browser/cases/servers-socket-path` use real sockets: an echo, reverse traffic after a half-close, and
the file's removal when a server closes.
