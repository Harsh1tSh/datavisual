// Every type in the picker must be real: Postgres creates it, reads it back as the same
// type, and the SQLite and MySQL files for it are generated (SQLite one actually runs).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { PGlite } from '@electric-sql/pglite';
import { PG_TYPES, searchTypes, extensionFor } from '../../src/core/pgtypes.js';
import { newTable, newColumn, emptySchema } from '../../src/core/model.js';
import { schemaFile } from '../../src/core/sqlgen.js';
import { CATALOG_QUERY, importCatalog } from '../../src/core/import/catalog.js';
import { normalizeType } from '../../src/core/types.js';

const builtIn = PG_TYPES.filter((t) => !t.ext);
const typeOf = (t) => t.example || t.name;

function wideTable(types) {
  const s = emptySchema();
  const t = newTable({ name: 'all_types', columns: [{ name: 'id', type: 'bigint', pk: true, nullable: false, identity: 'by default' }] });
  types.forEach((ty, i) => t.columns.push(newColumn({ name: `c${i}_${ty.name.replace(/\W+/g, '_')}`, type: typeOf(ty) })));
  t.columns.push(newColumn({ name: 'c_list', type: 'text[]' }));
  s.tables.push(t);
  return s;
}

test('every built-in type in the picker is created by real Postgres and read back unchanged', async () => {
  const s = wideTable(builtIn.filter((t) => !/serial$/.test(t.name)));
  const db = new PGlite();
  await db.exec(schemaFile(s, 'postgres'));
  const r = await db.query(CATALOG_QUERY);
  const back = importCatalog(JSON.stringify(r.rows[0].datavisual_schema)).schema.tables[0];
  for (const c of s.tables[0].columns) {
    const got = back.columns.find((x) => x.name === c.name);
    assert.ok(got, `${c.name} missing`);
    assert.equal(normalizeType(got.type), normalizeType(c.type), `${c.name}: Postgres reports ${got.type}`);
  }
});

test('serial types become identity-like columns Postgres accepts', async () => {
  const s = wideTable(builtIn.filter((t) => /serial$/.test(t.name)));
  const db = new PGlite();
  await db.exec(schemaFile(s, 'postgres'));
  const r = await db.query("select count(*)::int n from information_schema.columns where table_name = 'all_types'");
  assert.equal(r.rows[0].n, 5);
});

test('every type gets a SQLite file that SQLite runs, and a MySQL file with no gaps', () => {
  const s = wideTable(PG_TYPES.filter((t) => !/serial$/.test(t.name)));
  const lite = new DatabaseSync(':memory:');
  lite.exec(schemaFile(s, 'sqlite'));
  assert.equal(lite.prepare("pragma table_info('all_types')").all().length, s.tables[0].columns.length);
  const my = schemaFile(s, 'mysql');
  for (const c of s.tables[0].columns) assert.match(my, new RegExp(`\\b${c.name}\\b`), `${c.name} missing from MySQL file`);
});

test('extension types bring their extension, once, before the table', () => {
  const s = wideTable(PG_TYPES.filter((t) => t.ext));
  const sql = schemaFile(s, 'supabase');
  for (const ext of new Set(PG_TYPES.filter((t) => t.ext).map((t) => t.ext))) {
    const at = sql.indexOf(`create extension if not exists ${ext};`);
    assert.ok(at >= 0, `missing extension ${ext}`);
    assert.ok(at < sql.indexOf('create table'), `${ext} must come before the table`);
    assert.equal(sql.split(`create extension if not exists ${ext};`).length, 2, `${ext} only once`);
  }
  assert.equal(extensionFor('vector(1536)'), 'vector');
  assert.equal(extensionFor('text'), null);
});

test('search finds types by name, alias and meaning', () => {
  const first = (q) => searchTypes(q)[0]?.name;
  assert.equal(first('uuid'), 'uuid');
  assert.equal(first('int8'), 'bigint');
  assert.equal(first('bool'), 'boolean');
  assert.equal(first('embedding'), 'vector');
  assert.equal(first('ip'), 'inet');
  assert.ok(['timestamptz', 'timestamp'].includes(first('timest')));
  assert.equal(searchTypes('status', ['order_status'])[0].group, 'Your enums');
  assert.ok(PG_TYPES.length >= 50, `catalogue has ${PG_TYPES.length} types`);
  for (const t of PG_TYPES) assert.ok(t.desc.length > 8, `${t.name} needs a real description`);
});
