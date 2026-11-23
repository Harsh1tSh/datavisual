// Runs generated SQLite migrations in node:sqlite (SQLite 3.47) with data in the tables.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { shopV1, shopV2, shopV3 } from './helpers.mjs';
import { emptySchema, tableLabel } from '../src/core/model.js';
import { withNames } from '../src/core/names.js';
import { migrationFile, schemaFile } from '../src/core/sqlgen.js';

const S0 = emptySchema();
const S1 = withNames(shopV1());
const S2 = withNames(shopV2(S1));
const S3 = withNames(shopV3(S2));

/** What SQLite actually has: tables → columns (name, notnull, pk) + FK targets + indexes. */
function actual(db) {
  const out = {};
  const tables = db.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name").all();
  for (const { name } of tables) {
    const cols = db.prepare(`pragma table_info("${name}")`).all();
    const fks = db.prepare(`pragma foreign_key_list("${name}")`).all();
    out[name] = {
      columns: cols.map((c) => `${c.name}${c.notnull ? '!' : ''}${c.pk ? '#' : ''}`).sort(),
      fks: fks.map((f) => `${f.from}->${f.table}.${f.to}`).sort(),
    };
  }
  return out;
}

/** What the design says SQLite should have. */
function expected(s) {
  const out = {};
  for (const t of s.tables.filter((x) => !x.external)) {
    const pkCount = t.columns.filter((c) => c.pk).length;
    out[t.name] = {
      columns: t.columns.map((c) => {
        // An INTEGER PRIMARY KEY AUTOINCREMENT column reports notnull = 0 in SQLite.
        const auto = c.pk && pkCount === 1 && c.identity;
        return `${c.name}${!c.nullable && !auto ? '!' : ''}${c.pk ? '#' : ''}`;
      }).sort(),
      fks: t.columns.filter((c) => c.fk).map((c) => {
        const rt = s.tables.find((x) => x.id === c.fk.tableId);
        if (rt.external) return null;
        return `${c.name}->${rt.name}.${rt.columns.find((x) => x.id === c.fk.columnId).name}`;
      }).filter(Boolean).sort(),
    };
  }
  return out;
}

test('sqlite: v1 → v2 → v3 run with data, rebuilds keep rows, structure matches the design', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('pragma foreign_keys = on;');
  db.exec(migrationFile(S0, S1, 'sqlite').text);
  assert.deepEqual(actual(db), expected(S1), 'after v1');

  db.exec(`insert into profiles (id, email, display_name) values ('u1', 'a@b.co', 'Ann');
    insert into products (name, price) values ('Mug', 9.5);
    insert into orders (id, profile_id, status) values ('o1', 'u1', 'paid');
    insert into order_items (order_id, product_id) values ('o1', 1);`);

  db.exec(migrationFile(S1, S2, 'sqlite').text);
  assert.deepEqual(actual(db), expected(S2), 'after v2');
  assert.equal(db.prepare('select full_name from profiles').get().full_name, 'Ann');
  assert.equal(db.prepare('select count(*) n from catalog_items').get().n, 1, 'renamed table kept its rows');
  assert.equal(db.prepare('select total from orders').get().total, 0, 'new column got its default');

  db.exec(migrationFile(S2, S3, 'sqlite').text);
  assert.deepEqual(actual(db), expected(S3), 'after v3');
  assert.equal(db.prepare('select status from orders').get().status, 'paid', 'rebuild kept the enum value');
  assert.equal(db.prepare('select count(*) n from order_items').get().n, 1, 'PK rebuild kept the rows');
  assert.equal(db.prepare('pragma foreign_key_check').all().length, 0, 'no dangling references');

  // The enum CHECK rejects a removed value.
  assert.throws(() => db.exec("update orders set status = 'shipped'"), /CHECK/);
});

test('sqlite: full schema file and down migrations', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(schemaFile(S3, 'sqlite'));
  assert.deepEqual(actual(db), expected(S3));
  db.exec(migrationFile(S3, S2, 'sqlite').text);
  assert.deepEqual(actual(db), expected(S2), 'down to v2');
  db.exec(migrationFile(S2, S1, 'sqlite').text);
  assert.deepEqual(actual(db), expected(S1), 'down to v1');
});

test('sqlite: wrapped in a transaction keeps the pragmas outside it', () => {
  const db = new DatabaseSync(':memory:');
  for (const [a, b] of [[S0, S1], [S1, S2], [S2, S3]]) db.exec(migrationFile(a, b, 'sqlite', { wrapInTransaction: true }).text);
  assert.deepEqual(actual(db), expected(S3));
});

test('sqlite: references to auth.users are left out with a note', () => {
  const f = migrationFile(S0, S1, 'sqlite').text;
  assert.match(f, /note: profiles\.id: reference to auth\.users skipped/);
  assert.ok(!/references users/i.test(f));
  assert.ok(tableLabel(S1.tables[0]) === 'auth.users');
});
