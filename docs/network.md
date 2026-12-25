# Network

Bun's network code runs in the guest, over ordinary sockets. `crates/bunwasm-net` holds listeners,
connections and HTTP requests. The runtime's JavaScript uses it through the natives below, and
`bun install` uses the same crate directly. A unit test of the crate runs natively, over the
sockets of the machine that runs it.

| Where a request goes | How |
| --- | --- |
| `http:` to `localhost`, `*.localhost`, a loopback address, `0.0.0.0` or `::` | TCP, straight to the server |
| Everything else | The page's fetch service, because a browser reaches other computers only with `fetch` |

`Bun.serve`, `node:http` and `node:net` listen on TCP ports and Unix paths of the kernel, so any
program can talk to them, and a page reaches them through Waffle's `preview` and `network` APIs.

To a program, `localhost` is the computer inside the page. A server on the computer that shows the page
needs another name there, and the page's `fetch` or `rewritePackageUrl` leads that name to it:

```ts
await installBun(runtime, {
  adapter,
  programs,
  // With `registry = "http://registry.test:4873/"` in bunfig.toml.
  rewritePackageUrl: ({ url }) => url.replace("//registry.test:", "//127.0.0.1:"),
});
```

The registry's own answers have to name its tarballs that way too.

## Natives

Nothing here waits, except `procPoll` and looking up a name. Every call works on a handle, a number
above 0. A negative number is a code:

| Code | Name | Means |
| --- | --- | --- |
| -1 | `ERROR` | `hostError(handle)` says why, as JSON with `name`, `message`, `code`, `errno`, `syscall` and `hostname`. `hostError(0)` is for calls that gave no handle |
| -2 | `AGAIN` | Not yet. `hostWants` says what to wait for |
| -3 | `BADF` | No such handle, or one of another kind |
| -4 | `LATER` | Not yet, and nothing tells when. Ask again a little later |

| Native | Answers |
| --- | --- |
| `hostFetch(meta, body?)`, `hostFetchStream(meta)` | A handle. `meta` is JSON with `method`, `url`, `headers` (pairs), `redirect` and `credentialPolicy` |
| `hostFetchHead(handle)` | JSON with `status`, `statusText`, `url`, `redirected`, `headers`, and `bodyEncoding` when the body is still compressed |
| `hostRead(handle, room?)` | Bytes, or 0 at the end |
| `hostWrite(handle, bytes)`, `hostShutdown(handle)` | How many bytes were taken, and the end of the connection's or the request's own bytes |
| `hostClose(handle)` | 0. A request is given up, a listener gives its port back |
| `hostListen(host, port)`, `hostListenPath(path)`, `hostAccept(listener)` | A handle |
| `hostConnect(host, port)`, `hostConnectPath(path)` | A handle at once. The first `hostWrite` shows whether anybody answered |
| `hostLocalAddr`, `hostPeerAddr`, `hostLocalPort` | Addresses as JSON, and the port |
| `hostLookup(name, family, hints)` | JSON with a list of `address` and `family`. It waits |
| `hostWants(handle, writes)` | What to wait for, as `procPoll` takes it |

A request moves only when somebody asks for its head, reads it or writes to it. `net.js` registers a
waiter for each one, and the event loop steps the waiters when the kernel has news for one of their
descriptors.

As in Bun, 256 requests are under way at once, or as many as `BUN_CONFIG_MAX_HTTP_REQUESTS` says, and the
others wait for their turn. A request is under way until all of its answer has come. Bun takes in every
body for that. Here a body stays with the server until somebody reads it, and only when another request
waits are the bodies taken in that nobody reads.

What comes before a body may be 1 MiB long, as in Bun. A longer one ends the request with
`ResponseHeadersTooLarge`. One call of `hostFetchHead` or `hostRead` takes in at most 64 KiB, so that the
event loop has a turn between two of them.

A body from `hostFetchStream` has `Content-Length` framing when `headers` has a length, and chunks
otherwise. `hostWrite` answers `AGAIN` while 256 KiB wait to be sent. Of the redirects, only a 303 is
followed after such a body, because nobody can send it a second time.

## The page's fetch service

A Unix socket at `/run/bun/fetch.sock`. `web/src/net/fetch-service.ts` answers it in the page with
the browser's `fetch`, or with the one that the page gives to it. It speaks HTTP/1.1 as a proxy does:
the target is a whole URL, and each connection has one request.

```http
POST https://example.com/items HTTP/1.1
host: example.com
content-type: application/json
content-length: 2
x-fetch-redirect: follow

{}
```

| Header | On | Means |
| --- | --- | --- |
| `x-fetch-redirect` | Request | `follow` (default), `manual` or `error` |
| `x-fetch-credentials: package` | Request | A request of the package manager. It follows only redirects to `http:` and `https:` URLs without a user, query or npm credentials, and the page's `rewritePackageUrl` can send it elsewhere |
| `x-fetch-url` | Answer | Where the answer came from, if it isn't the URL of the request |
| `x-fetch-redirected: 1` | Answer | It came after a redirect |
| `x-fetch-failure` | Answer | There is no answer. JSON in ASCII with `name`, `message` and perhaps `code` |

- The browser has unpacked the body. `content-encoding` and `content-length` still say how it came.
- The body comes in chunks. If the connection ends without the last chunk, the answer broke off.
- When the program closes the connection, the fetch is aborted.
- Servers can't use the `x-fetch-` names: the service removes them from answers and requests. Scripts
  can't either: Bun leaves them out of what it sends to the service.
- `user-agent`, `accept-encoding` and the headers of the connection itself are left to the browser.
- A browser doesn't stream a request's body over HTTP/1.1, so the service sends it when it has all
  of it. All bodies that wait like that share 256 MiB of the page's memory. A request with more fails
  with the code `ERR_FETCH_BODY_TOO_LARGE`.
- A browser doesn't say where a redirect leads. With `manual` such an answer is a failure with the
  code `ERR_REDIRECT_HIDDEN`, and with `error` it is Bun's `UnexpectedRedirect`.

Any program can connect. The service can do what the page's `fetch` can do, with the page's origin,
its cookies for that origin and its limits (CORS, mixed content). It refuses whatever is not HTTP/1.1
with a clear end, before anything is sent.
