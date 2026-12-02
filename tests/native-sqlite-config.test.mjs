import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { posix } from 'node:path';
import test from 'node:test';

const configure = createRequire(import.meta.url)('../app.config.js');
const sqlite = (config = {}) => {
  const entry = configure({ config }).plugins.find(plugin => Array.isArray(plugin) && plugin[0] === 'expo-sqlite');
  assert.ok(entry, 'native transaction connections need an explicit foreign-key default');
  return entry[1];
};
const foreignKeys = options => {
  for (const platform of ['android', 'ios']) {
    const flags = (options[platform]?.customBuildFlags ?? options.customBuildFlags).split(/\s+/u);
    assert.ok(flags.includes('-DSQLITE_DEFAULT_FOREIGN_KEYS=1'), platform);
    assert.ok(!flags.includes('-DSQLITE_DEFAULT_FOREIGN_KEYS=0'), platform);
  }
};

test('new native SQLite transaction connections enforce foreign keys on both operating systems', () => {
  foreignKeys(sqlite());
});

test('native SQLite safety defaults preserve encryption and platform-specific build options', () => {
  const options = sqlite({ plugins: [['expo-sqlite', { useSQLCipher: true, enableFTS: false,
    customBuildFlags: '-DSQLITE_ENABLE_STAT4=1',
    ios: { customBuildFlags: '-DSQLITE_DEFAULT_FOREIGN_KEYS=0 -DSQLITE_ENABLE_DBSTAT_VTAB=1' },
    android: { withSQLiteVecExtension: true } }]] });
  foreignKeys(options);
  assert.equal(options.useSQLCipher, true); assert.equal(options.enableFTS, false);
  assert.equal(options.android.withSQLiteVecExtension, true);
  assert.ok(options.customBuildFlags.includes('-DSQLITE_ENABLE_STAT4=1'));
  assert.ok(options.ios.customBuildFlags.includes('-DSQLITE_ENABLE_DBSTAT_VTAB=1'));
});

test('native CI runs for a standalone change to a native image or a React Native patch', () => {
  const workflow = readFileSync(new URL('../.github/workflows/native-check.yml', import.meta.url), 'utf8');
  const { expo } = JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8'));
  const splash = expo.plugins.find(plugin => Array.isArray(plugin) && plugin[0] === 'expo-splash-screen')[1];
  const images = [expo.icon, expo.ios.icon.light, expo.ios.icon.dark, expo.android.icon,
    expo.android.adaptiveIcon.foregroundImage, splash.image, splash.dark.image]
    .map(file => file.replace(/^\.\//u, ''));
  const patches = readdirSync(new URL('../patches/', import.meta.url)).filter(file => file.endsWith('.patch')).map(file => `patches/${file}`);
  assert.ok(patches.length);
  const triggers = [...workflow.matchAll(/^  (push|pull_request):\n(?:    branches: [^\n]*\n)?    paths: \[([^\n]*)\]/gmu)];
  assert.deepEqual(triggers.map(([, trigger]) => trigger), ['push', 'pull_request']);
  for (const [, trigger, list] of triggers) {
    const paths = [...list.matchAll(/'([^']+)'/gu)].map(([, value]) => value);
    const runsFor = file => paths.some(pattern => posix.matchesGlob(file, pattern));
    const storeIdentity = 'server/appliance-care-api/src/ios-store-identity.json';
    for (const file of [...new Set([...images, ...patches, storeIdentity])]) assert.ok(runsFor(file), `${trigger} must include ${file}`);
    assert.ok(!runsFor('docs/testing-strategy.md'));
  }
});
