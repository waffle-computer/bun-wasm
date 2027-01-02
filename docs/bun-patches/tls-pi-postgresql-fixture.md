# Pi PostgreSQL TLS qualification fixture

Original repository adapter, not copied from Bun, Node, WebKit or PostgreSQL source.
The selected official PostgreSQL image is immutable by arm64 manifest digest in
`tests/servers/tls.ts`. There is no vendored upstream patch.

- `tests/servers/tls.ts` runs disposable PostgreSQL under rootless Podman on Pi,
  retains the native certificate-failure observer, and owns run-local secrets,
  container, volume and home/tmp cleanup. The image is parent-prepared and held.

Only the Pi Tailscale socket is published. Rootless forwarding can rewrite peer
addresses, so all container TCP authentication requires TLS and SCRAM. The browser
client's literal `ssl: true`, default verification, same-backend `pg_stat_ssl` and
independent failure controls are unchanged. The consumer never builds or repairs
sealed inputs, pulls images, installs host software, or changes the C1 interface.
