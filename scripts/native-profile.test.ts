import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkArguments, checkBatches, checkCommand, checkId, discoverChecks, entryFiles, parseCheck, parseCheckId, selectChecks } from './test-checks.ts';
import { profileArtifacts, profileFixtureTimeoutMs } from './native-profile-fixtures.ts';

const split = parseCheck({ owner: 'native', path: 'tests/fixtures/regular' }, 'native-regular.json');
const shared = parseCheck({ owner: 'native', path: 'tests/fixtures/shared', profile: 'shared-group' }, 'native-shared.json');

test('ordinary native selection and command stay split while shared selection is explicit', () => {
  expect(selectChecks('native', [split, shared])).toEqual(['tests/fixtures/regular']);
  expect(selectChecks('native', [split, shared], 'shared-group')).toEqual(['tests/fixtures/shared']);
  expect(checkCommand('native', ['tests/fixtures/regular']).slice(-1)).toEqual(['regular']);
  expect(checkCommand('native', ['tests/fixtures/shared'], 'shared-group').slice(-2)).toEqual([expect.stringContaining('native-profile-fixtures.ts'), 'tests/fixtures/shared']);
});

const fixture = 'tests/fixtures/shared';
const entry = (name: unknown, more: Record<string, unknown> = {}) => parseCheck({ owner: 'native', path: fixture, profile: 'shared-group', entry: name, ...more }, 'native-shared-entry.json');

test('a native shared-group fixture may name a second command, and nothing else may', () => {
  expect(entry('lifetime')).toEqual({ owner: 'native', path: fixture, profile: 'shared-group', entry: 'lifetime', localRuntime: false, batch: 'default' });
  expect(checkId(entry('lifetime'))).toBe(`${fixture}#lifetime`);
  expect(checkId(shared)).toBe(fixture);
  expect(parseCheckId(`${fixture}#lifetime`)).toEqual({ path: fixture, entry: 'lifetime' });
  expect(parseCheckId(fixture)).toEqual({ path: fixture });
  expect(entryFiles()).toEqual({ command: 'cmd', expected: 'expected.txt' });
  expect(entryFiles('long-run2')).toEqual({ command: 'cmd.long-run2', expected: 'expected.long-run2.txt' });
  // The entry is a closed name: nothing that could leave the fixture or reach a shell.
  const unsafe = ['', 'Lifetime', 'a_b', 'a--b', '-a', 'a-', 'a/b', '../x', '..', 'a.b', 'a b', 'a;b', '$(x)', 'a\nb', 'a#b', 'x'.repeat(33), null, 7, true, ['lifetime']];
  for (const name of unsafe) {
    expect(() => entry(name), String(name)).toThrow('Unsafe check entry');
    if (typeof name === 'string') expect(() => parseCheckId(`${fixture}#${name}`), name).toThrow('Unsafe check entry');
  }
  // Only the native shared-group owner has entries, and unknown fields stay rejected.
  expect(() => parseCheck({ owner: 'native', path: fixture, entry: 'lifetime' }, 'native-shared.json')).toThrow('Only native shared-group checks name an entry');
  expect(() => parseCheck({ owner: 'native', path: fixture, profile: 'split', entry: 'lifetime' }, 'native-shared.json')).toThrow('Only native shared-group');
  expect(() => parseCheck({ owner: 'browser-guest', path: 'scripts/example.test.ts', profile: 'shared-group', entry: 'lifetime' }, 'browser-guest-example.json')).toThrow('Only native shared-group');
  expect(() => parseCheck({ owner: 'quality', path: 'scripts/example.test.ts', entry: 'lifetime' }, 'quality-example.json')).toThrow('Only native shared-group');
  expect(() => entry('lifetime', { command: 'cmd.other' })).toThrow('Unknown check fields');
});

test('selection, batching and the command keep both commands of one fixture apart', () => {
  const lifetime = entry('lifetime');
  const checks = [split, shared, lifetime];
  const ids = selectChecks('native', checks, 'shared-group');
  expect(ids).toEqual([fixture, `${fixture}#lifetime`]);
  // The same path twice: a set of paths would have dropped one.
  expect(new Set(ids.map(id => parseCheckId(id).path)).size).toBe(1);
  expect(checkBatches('native', checks, 'shared-group')).toEqual([ids]);
  expect(checkCommand('native', ids, 'shared-group').slice(-2)).toEqual(ids);
  expect(selectChecks('native', checks)).toEqual(['tests/fixtures/regular']);
});

test('the repository declares the default, globals and lifetime commands, each once', () => {
  const path = 'tests/fixtures/shared-wasm-memory';
  const declared = discoverChecks().filter(check => check.path === path);
  const expected = [path, `${path}#globals`, `${path}#lifetime`];
  expect(declared.map(checkId)).toEqual(expected);
  expect(selectChecks('native', undefined, 'shared-group').filter(id => id.startsWith(path))).toEqual(expected);
  const read = (name: string) => readFileSync(join(import.meta.dir, '..', path, name), 'utf8');
  const lines = (name: string) => read(name).trimEnd().split('\n');
  // The two commands print the original 28 result lines between them, each once.
  const both = lines('expected.txt').concat(lines('expected.lifetime.txt'));
  expect(both).toHaveLength(28);
  expect(new Set(both).size).toBe(28);
  expect(lines('expected.lifetime.txt')).toEqual(['shared-wasm-memory group lane lifetime: pass', 'plain-sab: pass']);
  // The lifetime run and the control moved with it each start in exactly one place.
  const starts = (file: string, name: string) => read(file).split(`'${name}'`).length - 1;
  expect([starts('group-lane-lifetime-control.ts', 'group-lane-lifetime'), starts('group-lane-control.ts', 'group-lane-lifetime')]).toEqual([1, 0]);
  expect([starts('group-lane-lifetime-control.ts', 'plain-sab'), starts('binding-controls.ts', 'plain-sab')]).toEqual([1, 0]);
  expect(read('cmd.lifetime')).toBe('run\n/group-lane-lifetime-control.ts\n');
  // The run itself is unchanged in size, and the Browser harness still starts it directly.
  expect(read('group-lane-lifetime.ts')).toContain('for (let index = 0; index < 200; index++) {');
  expect(starts('browser-transport-controls.ts', 'group-lane-lifetime')).toBe(1);
  // The lifetime command's hang cap does not change the default command.
  const runner = readFileSync(join(import.meta.dir, 'native-profile-fixtures.ts'), 'utf8');
  expect(runner).toContain('const COMMAND_TIMEOUT_MS = 120_000;');
  expect(runner.split('timeout: profileFixtureTimeoutMs(id)').length - 1).toBe(1);
});

test('only the 200-worker command gets the longer hang cap', () => {
  expect(profileFixtureTimeoutMs('tests/fixtures/shared-wasm-memory#lifetime')).toBe(600_000);
  for (const id of ['tests/fixtures/shared-wasm-memory', 'tests/fixtures/regular', 'tests/fixtures/regular#lifetime', 'tests/fixtures/shared-wasm-memory#other']) {
    expect(profileFixtureTimeoutMs(id)).toBe(120_000);
  }
  const runner = readFileSync(join(import.meta.dir, 'native-profile-fixtures.ts'), 'utf8');
  expect(runner).not.toContain('lifetimeObservation');
  expect(runner).not.toContain('env.CI');
});

test('profile manifests reject unknown values and unrelated owners', () => {
  for (const profile of [null, true, '', 'threaded', 'shared', 'browser']) {
    expect(() => parseCheck({ owner: 'native', path: 'tests/fixtures/shared', profile }, 'native-shared.json')).toThrow();
  }
  expect(() => parseCheck({ owner: 'quality', path: 'scripts/example.test.ts', profile: 'shared-group' }, 'quality-example.json')).toThrow();
  expect(parseCheck({ owner: 'native', path: 'tests/fixtures/regular', profile: 'split' }, 'native-regular.json')).toEqual(split);
});

test('CLI profile selection is closed and missing group artifacts fail', () => {
  expect(checkArguments(['native', '--profile', 'shared-group', '--list'])).toEqual({ owner: 'native', profile: 'shared-group', list: true, batch: undefined, batches: false });
  expect(checkArguments(['native', '--list'])).toEqual({ owner: 'native', profile: 'split', list: true, batch: undefined, batches: false });
  for (const args of [['native', '--profile'], ['native', '--profile', 'browser'], ['native', '--list', '--list'], ['web', '--profile', 'shared-group']]) {
    expect(() => checkArguments(args)).toThrow();
  }
  expect(() => profileArtifacts({})).toThrow('require');
  expect(() => profileArtifacts({ BUN_WASM_PROFILE_PROGRAM: '/absent/group.wasm', BUN_WASM_LAUNCHER: '/absent/launcher' })).toThrow();
});
