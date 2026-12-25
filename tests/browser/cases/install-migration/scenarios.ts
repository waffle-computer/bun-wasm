/** Projects with a lockfile of npm, pnpm or Yarn, made of small packages. */
import { type PackageFixture, packageFixture } from "./registry.ts";

type Fields = Readonly<Record<string, unknown>>;
type Dependencies = Readonly<Record<string, string>>;
interface Manifest extends Fields {
  readonly dependencies?: Dependencies;
  readonly optionalDependencies?: Dependencies;
}
interface Fixture extends PackageFixture { readonly manifest: PackageFixture["manifest"] & Manifest }

/** How far it comes. */
export enum End {
  /** `bun pm migrate` writes a lockfile, and a frozen install takes it as it is. */
  installs,
  /** It writes one, and a frozen install refuses it. */
  frozenRefused,
  /** It writes none. */
  refused,
}
export interface Scenario {
  readonly name: string;
  readonly end: End;
  readonly manifest: Manifest;
  readonly files: Readonly<Record<string, string>>;
  readonly packages?: readonly Fixture[];
  /** What it says when it refuses. */
  readonly because?: RegExp;
  readonly env?: Readonly<Record<string, string>>;
  /** In place of the test's registry. */
  readonly registry?: string;
  /** What the registry no longer has at the install. */
  readonly missing?: string;
  /** Its archive is on the internet, so the install only looks at the lockfile. */
  readonly isElsewhere?: boolean;
}
export interface Addresses {
  readonly registry: string;
  /** Another server, which nobody has allowed. */
  readonly external: string;
}

/** No output and no lockfile may have it. */
export const SECRET = "synthetic-secret";
const WITH_USER = `://synthetic-user:${SECRET}@`;
const NAME = "review";
const DEP = { name: NAME, dependencies: { dep: "1.0.0" } };

const json = (value: unknown): string => JSON.stringify(value, null, 2);
const yaml = (value: unknown): string => Bun.YAML.stringify(value, null, 2);
const made = (name: string, version: string, extra: Manifest = {}): Fixture => {
  const fixture = packageFixture(name, version, extra);
  return { ...fixture, manifest: { ...extra, ...fixture.manifest } };
};
export const archivePath = ({ manifest: { name, version } }: PackageFixture): string => `/${name}/-/${name.split("/").at(-1)}-${version}.tgz`;

const npm = (manifest: Manifest, rows: Fields, lockfileVersion = 3) => ({ "package-lock.json": json({ lockfileVersion, packages: { "": manifest, ...rows } }) });
const npmRow = (fixture: Fixture, resolved: string) => ({ ...fixture.manifest, resolved, integrity: fixture.integrity });

const idOf = ({ manifest: { name, version } }: Fixture): string => `${name}@${version}`;
function pnpm(manifest: Manifest, packages: readonly Fixture[], selected?: Fields) {
  const versionOf = (name: string) => packages.find(item => item.manifest.name === name)?.manifest.version;
  const dependencies = selected ?? Object.fromEntries(Object.entries(manifest.dependencies ?? {}).map(([name, specifier]) => [name, { specifier, version: versionOf(name) }]));
  return { "pnpm-lock.yaml": yaml({
    lockfileVersion: "9.0",
    importers: { ".": { dependencies } },
    packages: Object.fromEntries(packages.map(item => [idOf(item), { resolution: { integrity: item.integrity } }])),
    snapshots: Object.fromEntries(packages.map(item => [idOf(item), { dependencies: item.manifest.dependencies, optionalDependencies: item.manifest.optionalDependencies }])),
  }) };
}

function berryRow({ manifest: { optionalDependencies, ...manifest } }: Fixture): Fields {
  const row = { ...manifest, resolution: `${manifest.name}@npm:${manifest.version}` };
  if (!optionalDependencies) return row;
  const dependenciesMeta = Object.fromEntries(Object.keys(optionalDependencies).map(name => [name, { optional: true }]));
  return { ...row, dependencies: { ...manifest.dependencies, ...optionalDependencies }, dependenciesMeta };
}
/** `ranges` has what the project asks for when that isn't the version itself. */
const berryRows = (manifest: Manifest, packages: readonly Fixture[], ranges: Dependencies = {}): Fields => ({
  __metadata: { version: 8 },
  [`${NAME}@workspace:.`]: { version: "0.0.0-use.local", resolution: `${NAME}@workspace:.`, dependencies: manifest.dependencies },
  ...Object.fromEntries(packages.map(item => [`${item.manifest.name}@npm:${ranges[idOf(item)] ?? item.manifest.version}`, berryRow(item)])),
});
const berry = (...given: Parameters<typeof berryRows>) => ({ "yarn.lock": yaml(berryRows(...given)) });

const dep = made("dep", "1.0.0"), newerDep = made("dep", "1.0.1");

function cycles(): Scenario[] {
  const packages = [
    made("a", "2.0.0"),
    made("b", "2.0.0"),
    made("holder", "1.0.0", { dependencies: { a: "1.0.0" } }),
    made("a", "1.0.0", { dependencies: { b: "1.0.0" } }),
    made("b", "1.0.0", { dependencies: { a: "1.0.0" } }),
  ];
  const manifest = { name: NAME, dependencies: { a: "2.0.0", b: "2.0.0", holder: "1.0.0" } };
  return [
    { name: "pnpm, packages that need each other below another one", end: End.installs, manifest, files: pnpm(manifest, packages), packages },
    { name: "Yarn, packages that need each other below another one", end: End.installs, manifest, files: berry(manifest, packages), packages },
  ];
}

function workspaces(): Scenario[] {
  const manifest = { name: NAME, workspaces: ["packages/*"], dependencies: { member: "^1.0.0" } };
  const member = { "packages/member/package.json": json({ name: "member", version: "1.0.0" }) };
  const published = made("member", "1.0.0");
  const linked = {
    lockfileVersion: "9.0",
    importers: { ".": { dependencies: { member: { specifier: "^1.0.0", version: "link:packages/member" } } }, "packages/member": {} },
    packages: {},
    snapshots: {},
  };
  return [
    { name: "Yarn, a workspace by its version", end: End.installs, manifest, files: { ...berry(manifest, []), ...member } },
    { name: "classic Yarn, a workspace by its version", end: End.installs, manifest, files: { "yarn.lock": "# yarn lockfile v1\n", ...member } },
    { name: "pnpm, a workspace by its folder", end: End.installs, manifest, files: { "pnpm-lock.yaml": yaml(linked), ...member } },
    {
      name: "Yarn, a published package with the name of a workspace",
      end: End.refused,
      because: /is a workspace.*not that workspace/i,
      manifest,
      files: { ...berry(manifest, [published], { "member@1.0.0": "^1.0.0" }), ...member, ".yarnrc.yml": "enableTransparentWorkspaces: false\n" },
      packages: [published],
    },
  ];
}

function optionals(): Scenario[] {
  const parent = made("parent", "1.0.0", { optionalDependencies: { dep: "1.0.0" } });
  const packages = [parent, dep], missing = archivePath(dep);
  const manifest = { name: NAME, dependencies: { parent: "1.0.0" } };
  const both = { name: NAME, dependencies: { parent: "1.0.0", dep: "1.0.0" } };
  return [
    { name: "Yarn, an optional package", end: End.installs, manifest, files: berry(manifest, packages), packages },
    { name: "Yarn, an optional package that is gone", end: End.installs, manifest, files: berry(manifest, packages), packages, missing },
    { name: "Yarn, a package that is gone, optional for one and needed by another", end: End.frozenRefused, manifest: both, files: berry(both, packages), packages, missing },
  ];
}

function choices({ registry }: Addresses): Scenario[] {
  const parent = made("parent", "1.0.0", { dependencies: { dep: "^1.0.0" } });
  const chosen = { name: NAME, dependencies: { dep: "1.0.0", parent: "1.0.0" }, resolutions: { "parent/dep": "1.0.1" } };
  const newer = { name: NAME, dependencies: { dep: "^2.0.0" } };
  const patched = `${pnpm(DEP, [dep])["pnpm-lock.yaml"]}\npatchedDependencies:\n  dep@1.0.0:\n    path: dep.patch\n    hash: abc\n`;
  const row = npmRow(dep, registry + archivePath(dep));
  return [
    { name: "Yarn, a resolution below a package", end: End.installs, manifest: chosen, files: berry(chosen, [dep, newerDep, parent]), packages: [dep, newerDep, parent] },
    { name: "npm, an override", end: End.installs, manifest: { ...DEP, overrides: { dep: "1.0.0" } }, files: npm(DEP, { "node_modules/dep": row }), packages: [dep] },
    { name: "pnpm, a patched package", end: End.installs, manifest: DEP, files: { "pnpm-lock.yaml": patched }, packages: [dep] },
    { name: "pnpm, a version that the project doesn't take", end: End.frozenRefused, manifest: newer, files: pnpm(newer, [dep]), packages: [dep] },
    { name: "pnpm, a lockfile older than the project", end: End.frozenRefused, manifest: newer, files: pnpm({ dependencies: { dep: "^1.0.0" } }, [dep]), packages: [dep] },
  ];
}

function broken({ registry }: Addresses): Scenario[] {
  const row = npmRow(dep, registry + archivePath(dep));
  const yarn = berry(DEP, [dep])["yarn.lock"];
  const refused = { end: End.refused, manifest: DEP, packages: [dep] };
  return [
    { ...refused, name: "pnpm, a link to nothing", because: /(?:no package entry|non-existent)/i, files: pnpm(DEP, [], { dep: { specifier: "1.0.0", version: "link:missing" } }) },
    { ...refused, name: "pnpm, an old format", because: /(?=.*cannot migrate)(?=.*lockfileVersion 5[.]4)/, files: { "pnpm-lock.yaml": yaml({ lockfileVersion: "5.4", importers: { ".": {} } }) } },
    { ...refused, name: "npm, an unknown format", because: /(?=.*cannot migrate)(?=.*lockfileVersion 99)/, files: npm(DEP, {}, 99) },
    { ...refused, name: "npm, a version that is a number", because: /InvalidNPMLockfile/, files: npm(DEP, { "node_modules/dep": { ...row, dependencies: { child: 1 } } }) },
    { ...refused, name: "npm, a version that is none", end: End.frozenRefused, files: npm(DEP, { "node_modules/dep": { ...row, version: "not-a-version" } }) },
    { ...refused, name: "Yarn, an unknown format", because: /version.*not supported/i, files: { "yarn.lock": yarn.replace("version: 8", "version: 99") } },
    { ...refused, name: "Yarn, a range as a version", because: /(?:version|resolution|semver)/i, files: { "yarn.lock": yarn.replace("resolution: dep@npm:1.0.0", "resolution: dep@npm:^1.0.0") } },
    { ...refused, name: "Yarn, no entry for the project", because: /no root workspace entry/, files: { "yarn.lock": "__metadata:\n  version: 8\ndep@npm:1.0.0:\n  version: 1.0.0\n  resolution: dep@npm:1.0.0\n" } },
    { ...refused, name: "Yarn, a package that the lockfile lacks", because: /yarn\.lock missing.*child@1\.0\.0/i, files: { "yarn.lock": yarn, ".yarnrc.yml": 'packageExtensions:\n  "dep@*":\n    dependencies:\n      child: "1.0.0"\n' } },
  ];
}

function registries({ registry, external }: Addresses): Scenario[] {
  const scoped = made("@scope/dep", "1.0.0"), manifest = { name: NAME, dependencies: { "@scope/dep": "1.0.0" } };
  const fromNpm = "https://registry.npmjs.org/custom/dep-1.0.0.tgz";
  const elsewhere = { end: End.refused, because: /yarn fetches.*configured to fetch/i, packages: [dep] };
  return [
    { name: "npm, an archive of its own registry", end: End.installs, manifest: DEP, files: npm(DEP, { "node_modules/dep": npmRow(dep, registry + archivePath(dep)) }), packages: [dep] },
    { name: "npm, an archive at an unusual place", end: End.installs, manifest: DEP, files: npm(DEP, { "node_modules/dep": npmRow(dep, fromNpm) }), packages: [dep], isElsewhere: true },
    { name: "npm, an archive of a stranger without a hash", end: End.refused, because: /InvalidNPMLockfile/, manifest: DEP, files: npm(DEP, { "node_modules/dep": { version: "1.0.0", resolved: `${external}/dep.tgz` } }) },
    { ...elsewhere, name: "Yarn, another registry in its settings", manifest: DEP, files: { ...berry(DEP, [dep]), ".yarnrc.yml": `npmRegistryServer: ${json(external)}\n` } },
    { ...elsewhere, name: "Yarn, another registry in the environment", manifest: DEP, files: berry(DEP, [dep]), env: { YARN_NPM_REGISTRY_SERVER: external } },
    { ...elsewhere, name: "Yarn, another registry for a scope", manifest, files: { ...berry(manifest, [scoped]), ".yarnrc.yml": 'npmScopes:\n  scope:\n    npmRegistryServer: "https://other.invalid"\n' }, packages: [scoped] },
  ];
}

/** An address with a password in it. */
function secrets({ registry }: Addresses): Scenario[] {
  const other = `https${WITH_USER}other.invalid/dep`;
  const linked = { name: NAME, dependencies: { dep: `link:${other}` } };
  const direct = { name: NAME, dependencies: { dep: `${other}.tgz` } };
  const row = npmRow(dep, registry.replace("://", WITH_USER) + archivePath(dep));
  return [
    { name: "npm, a password in the address of an archive", end: End.installs, manifest: DEP, files: npm(DEP, { "node_modules/dep": row }), packages: [dep] },
    { name: "npm, a password in the address of a link", end: End.refused, manifest: linked, files: npm(linked, { "node_modules/dep": { link: true, resolved: other }, [other]: { version: "1.0.0" } }) },
    { name: "Yarn, a password in what the project asks for", end: End.refused, because: /(?:missing|no entry|resolution|pin|protocol)/i, manifest: direct, files: berry(DEP, [dep]) },
    { name: "npm, a token in the address of an archive", end: End.refused, manifest: DEP, files: npm(DEP, { "node_modules/dep": npmRow(dep, `${registry}${archivePath(dep)}?authToken=${SECRET}`) }), packages: [dep] },
    { name: "a token in the address of the registry", end: End.refused, manifest: DEP, files: berry(DEP, [dep]), registry: `${registry}/?token=${SECRET}` },
    { name: "npm's way to write a token in the address of the registry", end: End.refused, manifest: DEP, files: berry(DEP, [dep]), registry: `${registry}/:_authToken=${SECRET}` },
    { name: "a password in the address of the registry", end: End.installs, manifest: DEP, files: berry(DEP, [dep]), registry: registry.replace("://", WITH_USER), packages: [dep] },
  ];
}

export const ordinaryScenarios = (at: Addresses): Scenario[] => [cycles(), workspaces(), optionals(), choices(at), broken(at), registries(at)].flat();
export const secretScenarios = secrets;
