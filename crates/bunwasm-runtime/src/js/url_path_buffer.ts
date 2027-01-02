// url.fileURLToPathBuffer(), after Bun's src/js/node/url.ts, which ports Node's: the bytes of the path
// as they are escaped, so a name in another encoding than UTF-8 survives (docs/bun-patches/node-url-names.md).
(function (internal: BunWasm.Internal) {
  "use strict";
  const { Buffer } = internal.require("buffer");
  const { error } = internal.require("node_checks");
  const ESCAPE = /%([0-9a-fA-F]{2})/;
  const DRIVE = /^[a-zA-Z]:/;
  type FileUrl = { href?: string; protocol?: string; hostname: string; pathname: string; auth?: unknown; path?: unknown };

  // The split leaves the two digits of each escape at the odd places.
  const decode = (pathname: string) => Buffer.concat(pathname.split(ESCAPE).map((part, index) => Buffer.from(part, index % 2 ? "hex" : "utf8")));

  function windowsPath({ hostname, pathname }: FileUrl) {
    const decoded = decode(pathname.replaceAll("/", "\\"));
    if (hostname !== "") return Buffer.concat([Buffer.from(`\\\\${internal.native.domainToUnicode(hostname)}`), decoded]);
    if (DRIVE.test(String.fromCharCode(...decoded.subarray(1, 3)))) return decoded.subarray(1);
    throw error("ERR_INVALID_FILE_URL_PATH", "TypeError", "File URL path must be absolute");
  }

  return function fileURLToPathBuffer(path: unknown, options?: { windows?: boolean }) {
    const url = (typeof path === "string" ? new URL(path) : path) as FileUrl | null | undefined;
    if (!url?.href || !url.protocol || url.auth !== undefined || url.path !== undefined) throw error("ERR_INVALID_ARG_TYPE", "TypeError", "path", ["string", "URL"], path);
    if (url.protocol !== "file:") throw error("ERR_INVALID_URL_SCHEME", "TypeError", "file");
    if (options?.windows) return windowsPath(url);
    if (url.hostname !== "") throw error("ERR_INVALID_FILE_URL_HOST", "TypeError", 'File URL host must be "localhost" or empty on linux');
    return decode(url.pathname);
  };
})
