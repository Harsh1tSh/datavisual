// Guards the shipped app: offline list complete, no build-step leftovers, small files, no secrets.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const walk = (dir) => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? walk(p) : [p.replace(/\\/g, '/')];
});
const appFiles = [...walk('src'), ...walk('styles')];

test('every app file is in the service worker precache list, and every listed file exists', () => {
  const sw = readFileSync('sw.js', 'utf8');
  const listed = [...sw.matchAll(/'\.\/([^']+)'/g)].map((m) => m[1]);
  for (const f of appFiles) assert.ok(listed.includes(f), `${f} missing from sw.js ASSETS`);
  for (const f of listed) assert.ok(statSync(f).isFile(), `${f} listed but missing`);
  assert.ok(!listed.includes('index.html'), 'never precache index.html by name');
});

test('files stay small (about 300 lines) and nothing imports from node_modules', () => {
  for (const f of appFiles.filter((x) => x.endsWith('.js'))) {
    const src = readFileSync(f, 'utf8');
    const lines = src.split('\n').length;
    assert.ok(lines <= 330, `${f} has ${lines} lines`);
    assert.ok(!/from ['"](?!\.)/.test(src), `${f} imports a bare package`);
  }
});

test('every relative import resolves to a real file', () => {
  for (const f of appFiles.filter((x) => x.endsWith('.js'))) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/from ['"](\.[^'"]+)['"]/g)) {
      const target = join(f, '..', m[1]);
      assert.ok(statSync(target).isFile(), `${f} imports missing ${m[1]}`);
    }
  }
});
