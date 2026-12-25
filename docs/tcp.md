# TCP

`node:net` Socket and Server, `net.connect`, `net.createConnection`,
`net.createServer`, `Bun.connect` and `Bun.listen` use the kernel's sockets, like `Bun.serve`, the HTTP
client and WebSockets ([Network](network.md)). A server is there for every program of the system, and a
page reaches it with `runtime.network()`.

Sockets extend Duplex. They buffer writes made before connection completion,
report connection failure before emitting `connect`, buffer paused reads,
decode split characters with StringDecoder, count bytes, and support timeouts,
reference control, and write-side shutdown. A socket can receive a reply after
calling `end`. Server close callbacks wait for accepted connections to close.

HTTP upgrade listeners receive a Socket and the bytes already read after the
header. The HTTP client also supports upgrade responses. The published `ws`
8.18.3 client and server run over these sockets without package changes.
The fixture `net-ws-builtin` exchanges messages and closes with it.

The address helpers work without a networking host. They include Bun's IP
predicates, BlockList address/range/subnet rules, SocketAddress, normalized
connect arguments, and the default address-family settings used by Node's test
common module. The legacy `Bun.jest` entry point exposes the existing test API
so Bun's Node wrappers can collect their tests.

## Browser and adapter limits

A program can connect to any server of the same system. Connecting to a port where nobody listens fails
with ECONNREFUSED. Raw TCP to other computers fails, because browsers have no API for it. This does not
restrict `fetch`.

Keepalive tuning and the choice of a local address or port for outbound connections are not implemented.
With a BlockList, outbound hostnames are rejected with ERR_IP_BLOCKED before a connection is made,
because the name is looked up as a part of connecting. This includes localhost and legacy numeric
spellings such as 127.1. Supply a literal IP, or a custom lookup that returns a literal IP, to apply the
rules to that address. The address-family defaults are there for the Node API, without Node's timed Happy
Eyeballs algorithm. `setNoDelay`, `setKeepAlive` and corking return the socket and change nothing.

## Regression fixtures

`tests/fixtures/net-review` covers pipe backpressure and forwarding-listener
cleanup, connection-attempt cancellation, write callbacks before connection
and under blocked host writes, cross-chunk read sizes and EOF, timeout
cancellation, premature upgrade EOF, header limits and a large valid upgrade
head, and hostname BlockList enforcement. The HTTP response header limit is
`http.maxHeaderSize`, 16 KiB by default, or the request maxHeaderSize option.
Bytes after the header terminator remain the upgrade head and do not consume
that limit. EOF before a complete response fails once with ECONNRESET; header
overflow fails once with HPE_HEADER_OVERFLOW. Handshake listeners are removed
before the socket is handed to the upgrade listener.
