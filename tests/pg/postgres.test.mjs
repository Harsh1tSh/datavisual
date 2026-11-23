// Runs generated migrations in real Postgres (PGlite, WASM) and reads the result back
// through DataVisual's own catalog query. Dev-only: install with `npm install` in tests/pg.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { shopV1, shopV2, shopV3, shape } from '../helpers.mjs';
import { emptySchema } from '../../src/core/model.js';
import { withNames } from '../../src/core/names.js';
import { migrationFile, schemaFile } from '../../src/core/sqlgen.js';
import { CATALOG_QUERY, importCatalog } from '../../src/core/import/catalog.js';

const S0 = emptySchema();
const S1 = withNames(shopV1());
const S2 = withNames(shopV2(S1));
const S3 = withNames(shopV3(S2));

async function freshDb() {
  const db = new PGlite();
  await db.exec(`create schema auth; create table auth.users (id uuid primary key, email varchar(255));
    insert into auth.users values ('00000000-0000-0000-0000-000000000001', 'a@b.co');`);
  return db;
}

async function readBack(db) {
  const r = await db.query(CATALOG_QUERY);
  const { schema, skipped } = importCatalog(JSON.stringify(r.rows[0].datavisual_schema));
  assert.deepEqual(skipped, [], 'catalog import skipped statements');
  return schema;
}

const same = (actual, expected, msg) => assert.deepEqual(shape(actual, { checks: true }), shape(expected, { checks: true }), msg);

for (const dialect of ['postgres', 'supabase']) {
  test(`${dialect}: v1 → v2 → v3 run in Postgres with data, and the catalog matches the design`, async () => {
    const db = await freshDb();
    await db.exec(migrationFile(S0, S1, dialect).text);
    same(await readBack(db), S1, 'after v1');

    await db.exec(`insert into profiles (id, email, display_name) values ('00000000-0000-0000-0000-000000000001', 'a@b.co', 'Ann');
      insert into products (name, price) values ('Mug', 9.5);
      insert into orders (profile_id, status) values ('00000000-0000-0000-0000-000000000001', 'paid');
      insert into order_items (order_id, product_id) select id, 1 from orders;`);

    await db.exec(migrationFile(S1, S2, dialect).text);
    same(await readBack(db), S2, 'after v2');
    const kept = await db.query('select full_name from profiles');
    assert.equal(kept.rows[0].full_name, 'Ann', 'rename kept the data');

    await db.exec(migrationFile(S2, S3, dialect).text);
    same(await readBack(db), S3, 'after v3');
    const st = await db.query('select status::text as s from orders');
    assert.equal(st.rows[0].s, 'paid', 'enum rebuild kept the value');
  });
}

test('postgres: down migrations walk v3 → v2 → v1 back', async () => {
  const db = await freshDb();
  for (const [a, b] of [[S0, S1], [S1, S2], [S2, S3]]) await db.exec(migrationFile(a, b, 'postgres').text);
  await db.exec(migrationFile(S3, S2, 'postgres').text);
  same(await readBack(db), S2, 'down to v2');
  await db.exec(migrationFile(S2, S1, 'postgres').text);
  same(await readBack(db), S1, 'down to v1');
});

test('postgres: full schema file equals the migration chain', async () => {
  const db = await freshDb();
  await db.exec(schemaFile(S3, 'postgres'));
  same(await readBack(db), S3);
});

test('postgres: wrapped in a transaction still runs', async () => {
  const db = await freshDb();
  await db.exec(migrationFile(S0, S1, 'postgres', { wrapInTransaction: true }).text);
  same(await readBack(db), S1);
});
