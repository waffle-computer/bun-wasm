/** What `bun install` does with the credentials that a user, a registry or a lockfile gives it. None may be printed, written or sent elsewhere. */
import { afterAll, setDefaultTimeout, test } from "bun:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Outcome, outcomeOf } from "./command.ts";
import { packageFixture } from "./registry.ts";

// Some registries never answer, and Bun asks again. This only catches a hang.
setDefaultTimeout(60_000);

interface Seen { readonly url: string; readonly authorization: string | null }
/** How the registry fails. */
enum Failure { none, metadataStatus, metadataTimeout, archiveStatus, archiveTimeout }
/** What it says about the package. */
enum Tarball { plain, userinfo, query, embedded, external }

const NAME = "security-dep", VERSION = "1.0.0";
const PACKAGE = `node_modules/${NAME}`;
const ARCHIVE = `/archives/${NAME}-${VERSION}.tgz`;
const USER = "fixture-user";
const fixture = packageFixture(NAME, VERSION);
const scratch = mkdtempSync(join(tmpdir(), "bun-wasm-install-security-"));

/** Each test has its own secrets, so that nothing of another one can stand in for them. */
let secret = "", configured = "";
let seen: Seen[] = [];
let failure = Failure.none, tarball = Tarball.plain;
let corrupt = false, archiveNeedsAuth = false;
/** Where the registry sends whoever asks for the package. */
let redirect = "";
/** More that it says about the package. */
let extra: Readonly<Record<string, unknown>> = {}, tags: Readonly<Record<string, string>> = {};

const bytes = (archive: Uint8Array) => new Response(Uint8Array.from(archive));
const metadataOf = (url: string, more = {}) => ({ name: NAME, "dist-tags": tags, versions: { [VERSION]: { ...fixture.manifest, ...more, dist: { tarball: url, integrity: fixture.integrity } } } });
const note = (request: Request): string => {
  seen.push({ url: request.url, authorization: request.headers.get("authorization") });
  return new URL(request.url).pathname;
};

const other = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request): Response {
  return note(request).endsWith(".json") ? Response.json(metadataOf(`${other.url}${NAME}.tgz`)) : bytes(fixture.archive);
} });

const registry = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request): Response | Promise<Response> {
  const path = note(request);
  return path.endsWith(".tgz") ? archiveAnswer(request) : metadataAnswer(path);
} });
const base = registry.url.origin;
const withUser = (password: string) => base.replace("://", `://${USER}:${password}@`);

function archiveAnswer(request: Request): Response | Promise<Response> {
  if (failure === Failure.archiveTimeout) return new Promise<Response>(() => {});
  if (failure === Failure.archiveStatus) return new Response("fixture failure", { status: 503 });
  if (archiveNeedsAuth && request.headers.get("authorization") !== `Bearer ${configured}`) return new Response("unauthorized", { status: 401 });
  return bytes(corrupt ? Uint8Array.of(0, 1, 2) : fixture.archive);
}

function tarballUrl(): string {
  switch (tarball) {
    case Tarball.userinfo: return `${withUser(secret)}${ARCHIVE}`;
    case Tarball.query: return `${base}${ARCHIVE}?authToken=${secret}`;
    case Tarball.embedded: return `${base}/:_authToken=${secret}/${NAME}.tgz`;
    case Tarball.external: return `${other.url}${NAME}.tgz`;
    default: return base + ARCHIVE;
  }
}

function metadataAnswer(path: string): Response | Promise<Response> {
  if (redirect && path !== "/redirected") return new Response(null, { status: 302, headers: { location: redirect } });
  if (failure === Failure.metadataTimeout) return new Promise<Response>(() => {});
  if (failure === Failure.metadataStatus) return new Response("fixture failure", { status: 503 });
  return Response.json(metadataOf(tarballUrl(), extra));
}

afterAll(async () => {
  await Promise.all([registry.stop(true), other.stop(true)]);
  rmSync(scratch, { recursive: true, force: true });
});

let projects = 0;
function project(): string {
  const cwd = join(scratch, String(projects++));
  mkdirSync(cwd);
  writeFileSync(join(cwd, "package.json"), JSON.stringify({ name: "security-review", dependencies: { [NAME]: VERSION } }));
  return cwd;
}

const basicOf = (): string => Buffer.from(`${USER}:${configured}`).toString("base64");
const TOKEN = () => `token = ${JSON.stringify(configured)}`;
const PASSWORD = () => `username = "${USER}"\npassword = ${JSON.stringify(configured)}`;
/** A project whose bunfig.toml names the registry and the user's credentials for it. */
function configuredProject(login = TOKEN(), url = base): string {
  const cwd = project();
  writeFileSync(join(cwd, "bunfig.toml"), `[install.registry]\nurl = ${JSON.stringify(url)}\n${login}\n`);
  return cwd;
}

/** Without `url`, Bun has the registry from somewhere else than its variables. */
function bun(cwd: string, args: readonly string[], url = "", env: Readonly<Record<string, string>> = {}): Promise<Outcome> {
  return outcomeOf(cwd, args, { BUN_CONFIG_REGISTRY: "", NPM_CONFIG_REGISTRY: url, npm_config_registry: url, BUN_CONFIG_HTTP_IDLE_TIMEOUT: "1", ...env });
}

const filesBelow = (directory: string): string[] => readdirSync(directory, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name));

/** Looks for the secrets in what Bun printed, wrote and sent. Only the registry may see those that the user configured for it. */
function assertNothingLeaked(cwd: string, { output }: Outcome): void {
  const secrets = [secret, configured, basicOf()].flatMap(value => [value, JSON.stringify(value).slice(1, -1)]);
  const lock = join(cwd, "bun.lock"), cache = join(cwd, "cache");
  const written = (existsSync(lock) ? [lock] : []).concat(existsSync(cache) ? filesBelow(cache) : []);
  for (const value of secrets) {
    assert.equal(output.includes(value), false, "printed a secret");
    for (const file of written) assert.equal(readFileSync(file, "latin1").includes(value), false, `${file} has a secret`);
    for (const { url } of seen) assert.equal(url.includes(value), false, "asked for an address with a secret");
  }
  assert.equal(output.includes(`Basic ${basicOf().slice(0, 12)}`), false, "printed the start of a login");
}
function assertSentTo(origin: string, authorization: string | null): void {
  for (const request of seen) assert.equal(request.authorization, new URL(request.url).origin === origin ? authorization : null, "sent credentials to the wrong place");
}
function assertInstalled(cwd: string): void {
  assert.equal(JSON.parse(readFileSync(join(cwd, PACKAGE, "package.json"), "utf8")).version, VERSION);
}
function assertRefused(cwd: string, outcome: Outcome): void {
  assert.notEqual(outcome.code, 0, outcome.output);
  assert.equal(existsSync(join(cwd, "bun.lock")), false);
  assert.equal(existsSync(join(cwd, PACKAGE)), false);
}

function check(name: string, run: () => Promise<void>): void {
  test(name, async () => {
    seen = [];
    failure = Failure.none; tarball = Tarball.plain;
    corrupt = false; archiveNeedsAuth = false;
    redirect = ""; extra = {}; tags = {};
    const id = createHash("sha256").update(name).digest("hex").slice(0, 16);
    secret = `fixture-private-${id}-secret`; configured = `fixture-configured-${id}-secret`;
    await run();
  });
}

/** Installs with an address that has credentials in it. They are neither sent nor shown. */
async function installFrom(url: string, args: readonly string[] = [], cwd = project()): Promise<{ cwd: string; outcome: Outcome }> {
  const outcome = await bun(cwd, ["install"].concat(args), url);
  assertNothingLeaked(cwd, outcome);
  assertSentTo(base, null);
  return { cwd, outcome };
}
async function installs(url: string, args?: readonly string[], cwd?: string): Promise<void> {
  const done = await installFrom(url, args, cwd);
  assert.equal(done.outcome.code, 0, done.outcome.output);
  assertInstalled(done.cwd);
}
async function refuses(url: string): Promise<void> {
  const { outcome } = await installFrom(url);
  assert.notEqual(outcome.code, 0, outcome.output);
}

check("a login in the registry's address", () => installs(withUser(secret)));
check("a login in the address of --registry", () => installs("", ["--registry", withUser(secret)]));
check("a login in the registry's address in bunfig.toml", async () => {
  const cwd = project();
  writeFileSync(join(cwd, "bunfig.toml"), `[install]\nregistry = ${JSON.stringify(withUser(secret))}\n`);
  await installs("", [], cwd);
});
check("a registry with a login that fails", async () => { failure = Failure.metadataStatus; await refuses(withUser(secret)); });
check("a registry with a login that never answers", async () => { failure = Failure.metadataTimeout; await refuses(withUser(secret)); });
check("an address of a registry that is none", async () => { await refuses(`http://${USER}:${secret}@invalid host`); assert.equal(seen.length, 0); });
check("a token in the query of the registry's address", async () => { await refuses(`${base}/?token=${secret}`); assert.equal(seen.length, 0); });

check("a login in a package's address", async () => { tarball = Tarball.userinfo; await installs(base); });
check("a package with a login that fails", async () => { tarball = Tarball.userinfo; failure = Failure.archiveStatus; await refuses(base); });
check("a package with a login that never answers", async () => { tarball = Tarball.userinfo; failure = Failure.archiveTimeout; await refuses(base); });
check("a token in the query of a package's address", async () => {
  tarball = Tarball.query;
  await refuses(base);
  assert.deepEqual(seen.filter(({ url }) => url.includes(".tgz")), []);
});
check("a login in the address of an optional dependency", async () => {
  extra = { optionalDependencies: { missing: `https://${USER}:${secret}@other.invalid/missing.tgz` } };
  await refuses(base);
});

/** A project with a lockfile that Bun made from npm's. */
async function lockedProject(integrity: string): Promise<string> {
  const cwd = project();
  writeNpmLock(cwd, integrity);
  const { code, output } = await bun(cwd, ["pm", "migrate"], base);
  assert.equal(code, 0, output);
  rmSync(join(cwd, "package-lock.json"));
  seen = [];
  return cwd;
}
function writeNpmLock(cwd: string, integrity: string): void {
  const root = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
  writeFileSync(join(cwd, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages: { "": root, [PACKAGE]: { version: VERSION, resolved: base + ARCHIVE, integrity } } }));
}
/** Changes the address that the lockfile has for the package. */
function relock(cwd: string, url: string): void {
  const path = join(cwd, "bun.lock"), lock = readFileSync(path, "utf8");
  const changed = lock.replace(JSON.stringify(base + ARCHIVE), JSON.stringify(url));
  assert.notEqual(changed, lock, "the lockfile doesn't have the package's address");
  writeFileSync(path, changed);
}
check("a frozen install from a registry with a login", async () => {
  const cwd = await lockedProject(fixture.integrity);
  relock(cwd, "");
  await installs(withUser(secret), ["--frozen-lockfile"], cwd);
});
check("a login in an older lockfile", async () => {
  const cwd = await lockedProject(fixture.integrity);
  relock(cwd, `${withUser(secret)}${ARCHIVE}`);
  await installs(base, [], cwd);
});

for (const algorithm of ["sha256", "sha384"]) check(`a lockfile with ${algorithm} keeps it, and a changed package is refused`, async () => {
  const integrity = `${algorithm}-${createHash(algorithm).update(fixture.archive).digest("base64")}`;
  const cwd = await lockedProject(integrity);
  const lock = readFileSync(join(cwd, "bun.lock"), "utf8");
  // Bun ends each with the padding of a sha512.
  assert.ok(lock.includes(`"${integrity.replace(/=*$/, "")}`), lock);
  await installs(base, ["--frozen-lockfile"], cwd);
  assert.equal(readFileSync(join(cwd, "bun.lock"), "utf8"), lock);
  for (const name of ["node_modules", "cache"]) rmSync(join(cwd, name), { recursive: true, force: true });
  corrupt = true;
  const { outcome } = await installFrom(base, ["--frozen-lockfile"], cwd);
  assert.notEqual(outcome.code, 0);
  assert.match(outcome.stderr, /integrity/i);
});
for (const algorithm of ["sha512", "md5"]) check(`npm's lockfile with a broken ${algorithm} is refused before anything is asked for`, async () => {
  const cwd = project();
  writeNpmLock(cwd, `${algorithm}-invalid-${secret}`);
  const { outcome } = await installFrom(base, [], cwd);
  assertRefused(cwd, outcome);
  assert.match(outcome.stderr, /integrity/i);
  assert.equal(seen.length, 0);
});

/** Installs with what the user configured, which only the registry gets. */
async function installConfigured(cwd: string, authorization = `Bearer ${configured}`, env?: Readonly<Record<string, string>>): Promise<Outcome> {
  const outcome = await bun(cwd, ["install"], "", env);
  assertNothingLeaked(cwd, outcome);
  assert.ok(seen.length > 0, outcome.output);
  assertSentTo(base, authorization);
  return outcome;
}
check("a configured token goes to the registry", async () => { assert.equal((await installConfigured(configuredProject())).code, 0); });
check("a configured password goes to the registry", async () => { assert.equal((await installConfigured(configuredProject(PASSWORD()), `Basic ${basicOf()}`)).code, 0); });
check("a configured token with a registry that fails", async () => { failure = Failure.metadataStatus; assert.notEqual((await installConfigured(configuredProject())).code, 0); });
check("a configured token doesn't go to another place that has the package", async () => {
  tarball = Tarball.external;
  assert.equal((await installConfigured(configuredProject())).code, 0);
  assert.ok(seen.some(({ url }) => url.startsWith(String(other.url))));
});
check("a configured token goes to a package on the registry's server", async () => {
  archiveNeedsAuth = true;
  assert.equal((await installConfigured(configuredProject(TOKEN(), `${base}/registry`))).code, 0);
  assert.ok(seen.some(({ url }) => url.includes(ARCHIVE)));
});
const TRACE = { BUN_WASM_TRACE: "1", WASI_TRACE: "1" };
for (const [what, login] of [["token", TOKEN], ["password", PASSWORD]] as const) check(`a trace doesn't show a configured ${what}`, async () => {
  const outcome = await installConfigured(configuredProject(login()), login === TOKEN ? undefined : `Basic ${basicOf()}`, TRACE);
  assert.equal(outcome.code, 0, outcome.output);
  assert.match(outcome.stderr, /\[bun_wasm\]/, "nothing was traced");
});

/** What the registry says about the package has a secret in it, which would end in the lockfile. */
const ECHOES: Readonly<Record<string, { readonly login?: () => string; say(): void }>> = {
  "a package's address": { say() { tarball = Tarball.embedded; } },
  "a package's command": { say() { extra = { bin: { [NAME]: `${base}/:_authToken=${secret}/bin` } }; } },
  "a command that repeats the user's token": { say() { extra = { bin: { [NAME]: `bin/${configured}` } }; } },
  "a command that repeats the user's token with quotes": { say() { configured += '"\\'; extra = { bin: { [NAME]: `bin/${configured}` } }; } },
  "a command that repeats the user's password": { login: PASSWORD, say() { extra = { bin: { [NAME]: `bin/${configured}` } }; } },
  "a command that repeats the user's login": { login: PASSWORD, say() { extra = { bin: { [NAME]: `bin/${basicOf()}` } }; } },
  "a tag that repeats the user's token": { say() { tags = { [VERSION]: configured }; } },
};
for (const [what, { login = TOKEN, say }] of Object.entries(ECHOES)) check(`a secret in ${what} is not written`, async () => {
  say();
  const cwd = configuredProject(login());
  const outcome = await bun(cwd, ["install", "--lockfile-only"]);
  assertNothingLeaked(cwd, outcome);
  assertRefused(cwd, outcome);
});

const elsewhere = `${other.url}metadata.json`;
const FOLLOWED = { "on the same server": `${base}/redirected`, "to another port": elsewhere, "to another name": elsewhere.replace("127.0.0.1", "localhost") };
for (const [where, target] of Object.entries(FOLLOWED)) check(`a redirect ${where} is followed, and only the registry gets the token`, async () => {
  redirect = target;
  const outcome = await installConfigured(configuredProject());
  assert.equal(outcome.code, 0, outcome.output);
});
const UNSAFE: Readonly<Record<string, () => string>> = {
  "a token in its query": () => `${elsewhere}?token=${secret}`,
  "a login": () => elsewhere.replace("://", `://${USER}:${secret}@`),
  "a token in its path": () => `${other.url}:_authToken=${secret}/metadata.json`,
};
for (const [what, target] of Object.entries(UNSAFE)) check(`a redirect with ${what} is not followed`, async () => {
  redirect = target();
  assert.notEqual((await installConfigured(configuredProject())).code, 0);
  assert.equal(seen.length, 1);
});
check("fetch in a program doesn't take a token to another place either", async () => {
  redirect = `${other.url}${NAME}.tgz`;
  const cwd = project();
  const source = `const { status } = await fetch(${JSON.stringify(`${base}/runtime`)}, { headers: { authorization: ${JSON.stringify(`Bearer ${configured}`)} } }); console.log(status);`;
  const outcome = await bun(cwd, ["-e", source]);
  assertNothingLeaked(cwd, outcome);
  assert.equal(outcome.output, "200\n");
  assert.deepEqual(seen.map(({ authorization }) => authorization), [`Bearer ${configured}`, null]);
});
