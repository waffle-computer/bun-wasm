import { expect, test } from "bun:test";
import { CookieJar } from "../src/preview-origin/cookie-jar";

const NOW = Date.UTC(2026, 10, 25);
const jar = (secure = true, initial: unknown[] = []) => new CookieJar("abc-5173-pv.waffleos.dev", secure, initial);
const JAPAN_BYTES = "\xe6\x97\xa5\xe6\x9c\xac";

test("a script writes and reads text while the server gets UTF-8 bytes", () => {
  const cookies = jar();
  cookies.setFromScript("a=日本; Path=/", "/", NOW);
  expect(cookies.header("/", NOW)).toBe(`a=${JAPAN_BYTES}`);
  expect(cookies.scriptString("/", NOW)).toBe("a=日本");
  expect(cookies.scriptCookies(NOW)[0]?.value).toBe("日本");
});

test("server cookies reach the page mirror as text and keep their byte keys", () => {
  const cookies = jar();
  const pair = `${JAPAN_BYTES}=${JAPAN_BYTES}`;
  const path = `/${JAPAN_BYTES}`;
  cookies.setFromHeader(`${pair}; Path=${path}`, "/", NOW);
  expect(cookies.scriptString(path, NOW)).toBe("日本=日本");
  const visible = cookies.scriptCookies(NOW);
  expect(visible).toEqual([{ name: "日本", value: "日本", path: "/日本", expires: null, secure: false }]);
  const mirror = jar();
  mirror.replaceScriptCookies(visible, NOW);
  expect(mirror.header(path, NOW)).toBe(pair);
  mirror.setFromScript("日本=new; Path=/日本", "/", NOW);
  expect(mirror.scriptString(path, NOW)).toBe("日本=new");
});

test("invalid UTF-8 is replaced only in the script view", () => {
  const cookies = jar();
  cookies.setFromHeader("raw=\xff\x80\xa0", "/", NOW);
  expect(cookies.scriptString("/", NOW)).toBe("raw=\ufffd\ufffd\ufffd");
  expect(cookies.scriptCookies(NOW)[0]?.value).toBe("\ufffd\ufffd\ufffd");
  expect(cookies.header("/", NOW)).toBe("raw=\xff\x80\xa0");
});

test("a saved jar drops old text cookies and keeps byte cookies", () => {
  const saved = { name: "a", value: JAPAN_BYTES, path: "/", expires: null, secure: false, httpOnly: true, created: NOW };
  const restored = jar(true, [saved, { ...saved, name: "日本" }, { ...saved, value: "日本" }, { ...saved, path: "/日本" }]);
  expect(restored.serialize(NOW)).toEqual([{ ...saved, sameSite: null }]);
  expect(restored.header("/", NOW)).toBe(`a=${JAPAN_BYTES}`);
});

test("a control byte anywhere rejects the whole cookie except for tabs", () => {
  const cookies = jar();
  expect(cookies.setFromHeader("a=one\ttwo", "/", NOW)).toBe(true);
  for (const control of ["\0", "\x01", "\x08", "\n", "\v", "\f", "\r", "\x1f", "\x7f"]) {
    expect(cookies.setFromScript("a=new" + control, "/", NOW)).toBe(false);
    expect(cookies.setFromHeader("a=new; Max-Age=0; Other=" + control, "/", NOW)).toBe(false);
  }
  expect(cookies.header("/", NOW)).toBe("a=one\ttwo");
});

test("a saved jar drops cookies with control bytes and keeps tabs", () => {
  const saved = { name: "a", value: "one\ttwo", path: "/", expires: null, secure: false, httpOnly: false, created: NOW };
  const restored = jar(true, [saved, { ...saved, name: "b\x7f" }, { ...saved, value: "\x01b" },
    { ...saved, path: "/\v" }, { ...saved, sameSite: "lax\f" }]);
  expect(restored.serialize(NOW)).toEqual([{ ...saved, sameSite: null }]);
});

test("server cookies come back on matching paths, longest path first", () => {
  const cookies = jar();
  expect(cookies.setFromHeader("sid=1; Path=/; HttpOnly", "/", NOW)).toBe(true);
  expect(cookies.setFromHeader("area=admin; Path=/admin", "/", NOW + 1)).toBe(true);
  expect(cookies.setFromHeader("scoped=yes", "/docs/page", NOW + 2)).toBe(true);
  expect(cookies.header("/", NOW)).toBe("sid=1");
  expect(cookies.header("/admin/users", NOW)).toBe("area=admin; sid=1");
  expect(cookies.header("/administrator", NOW)).toBe("sid=1");
  // No Path attribute: the directory of the request path.
  expect(cookies.header("/docs/other", NOW)).toBe("scoped=yes; sid=1");
  expect(cookies.header("/doc", NOW)).toBe("sid=1");
});

test("page script never sees or replaces an HttpOnly cookie", () => {
  const cookies = jar();
  cookies.setFromHeader("sid=secret; Path=/; HttpOnly", "/", NOW);
  cookies.setFromHeader("theme=dark; Path=/", "/", NOW);
  expect(cookies.scriptString("/", NOW)).toBe("theme=dark");
  expect(cookies.scriptCookies(NOW)).toEqual([{ name: "theme", value: "dark", path: "/", expires: null, secure: false }]);
  expect(cookies.setFromScript("sid=stolen; Path=/", "/", NOW)).toBe(false);
  expect(cookies.setFromScript("evil=1; HttpOnly", "/", NOW)).toBe(false);
  expect(cookies.header("/", NOW)).toBe("sid=secret; theme=dark");
  expect(cookies.setFromScript("client=1; Path=/", "/", NOW + 1)).toBe(true);
  expect(cookies.header("/", NOW + 1)).toBe("sid=secret; theme=dark; client=1");
});

test("an expired HttpOnly cookie no longer blocks a script write to its name and path", () => {
  const cookies = jar();
  cookies.setFromHeader("session=secret; Path=/; HttpOnly; Max-Age=60", "/", NOW);
  // While it lives, script can neither read nor replace it.
  expect(cookies.setFromScript("session=mine; Path=/", "/", NOW + 59_000)).toBe(false);
  expect(cookies.header("/", NOW + 59_000)).toBe("session=secret");
  // Once it expired it is gone, though nothing has read the jar since.
  const version = cookies.scriptVersion;
  expect(cookies.setFromScript("session=mine; Path=/", "/", NOW + 61_000)).toBe(true);
  expect(cookies.scriptVersion).toBeGreaterThan(version);
  expect(cookies.scriptString("/", NOW + 61_000)).toBe("session=mine");
  expect(cookies.header("/", NOW + 61_000)).toBe("session=mine");
  // The new cookie is its own: it does not inherit the old one's place in the order.
  expect(cookies.serialize(NOW + 61_000)).toEqual([{ name: "session", value: "mine", path: "/", expires: null, secure: false, httpOnly: false, sameSite: null, created: NOW + 61_000 }]);
  // Another path's live HttpOnly cookie still protects itself.
  cookies.setFromHeader("session=admin; Path=/admin; HttpOnly", "/", NOW + 61_000);
  expect(cookies.setFromScript("session=stolen; Path=/admin", "/", NOW + 62_000)).toBe(false);
  expect(cookies.header("/admin", NOW + 62_000)).toBe("session=admin; session=mine");
});

test("Max-Age and Expires end a cookie, and Max-Age wins", () => {
  const cookies = jar();
  cookies.setFromHeader("a=1; Max-Age=60", "/", NOW);
  cookies.setFromHeader("b=1; Expires=Thu, 26 Nov 2026 00:00:00 GMT", "/", NOW);
  cookies.setFromHeader("c=1; Max-Age=60; Expires=Thu, 01 Jan 1970 00:00:00 GMT", "/", NOW);
  expect(cookies.header("/", NOW + 59_000)).toBe("a=1; b=1; c=1");
  expect(cookies.header("/", NOW + 61_000)).toBe("b=1");
  expect(cookies.header("/", NOW + 2 * 86_400_000)).toBeNull();
  cookies.setFromHeader("d=1", "/", NOW);
  expect(cookies.setFromHeader("d=; Max-Age=0", "/", NOW)).toBe(true);
  expect(cookies.header("/", NOW)).toBeNull();
});

test("a cookie stays on its own host: other domains are refused and Domain never widens it", () => {
  const cookies = jar();
  expect(cookies.setFromHeader("a=1; Domain=evil.dev", "/", NOW)).toBe(false);
  expect(cookies.setFromHeader("b=1; Domain=bun.waffleos.dev", "/", NOW)).toBe(false);
  // A parent domain matches, but the jar is this origin's alone, so no sibling ever receives it.
  expect(cookies.setFromHeader("c=1; Domain=waffleos.dev", "/", NOW)).toBe(true);
  expect(cookies.header("/", NOW)).toBe("c=1");
});

test("Secure and prefixed cookies need what browsers require of them", () => {
  expect(jar(false).setFromHeader("a=1; Secure", "/", NOW)).toBe(false);
  expect(jar(true).setFromHeader("a=1; Secure", "/", NOW)).toBe(true);
  const cookies = jar();
  expect(cookies.setFromHeader("__Secure-a=1", "/", NOW)).toBe(false);
  expect(cookies.setFromHeader("__Secure-a=1; Secure", "/", NOW)).toBe(true);
  expect(cookies.setFromHeader("__Host-b=1; Secure", "/", NOW)).toBe(false);
  expect(cookies.setFromHeader("__Host-b=1; Secure; Path=/; Domain=waffleos.dev", "/", NOW)).toBe(false);
  expect(cookies.setFromHeader("__Host-b=1; Secure; Path=/", "/", NOW)).toBe(true);
});

test("malformed lines are ignored and the script version tracks script-visible changes only", () => {
  const cookies = jar();
  expect(cookies.setFromHeader("", "/", NOW)).toBe(false);
  expect(cookies.setFromHeader("a=1\r\nset-cookie: b=2", "/", NOW)).toBe(false);
  expect(cookies.setFromHeader(`big=${"x".repeat(5000)}`, "/", NOW)).toBe(false);
  const before = cookies.scriptVersion;
  cookies.setFromHeader("sid=1; HttpOnly", "/", NOW);
  expect(cookies.scriptVersion).toBe(before);
  cookies.setFromHeader("theme=dark", "/", NOW);
  expect(cookies.scriptVersion).toBeGreaterThan(before);
});

test("the stored jar restores every cookie, and the page mirror takes only script-visible ones", () => {
  const cookies = jar();
  cookies.setFromHeader("sid=1; Path=/; HttpOnly", "/", NOW);
  cookies.setFromHeader("theme=dark; Path=/", "/", NOW);
  const restored = jar(true, JSON.parse(JSON.stringify(cookies.serialize(NOW))));
  expect(restored.header("/", NOW)).toBe("sid=1; theme=dark");
  expect(jar(true, [{ name: "broken" }, null, "text"]).header("/", NOW)).toBeNull();
  const mirror = jar();
  mirror.setFromScript("stale=1", "/", NOW);
  mirror.replaceScriptCookies(cookies.scriptCookies(NOW), NOW);
  expect(mirror.scriptString("/", NOW)).toBe("theme=dark");
});
