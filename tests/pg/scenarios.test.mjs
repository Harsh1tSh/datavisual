// Changes that are easy to get wrong, kept working: each design is saved as version 1, rows are
// inserted, then version 2 runs on top, in real Postgres (PGlite) and in SQLite. Rows matter:
// many failures only show up when a table already has data.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { PGlite } from '@electric-sql/pglite';
import { newTable, newColumn, newEnum, newIndex, newCheck, authUsersTable, clone, emptySchema, removeColumn, removeTable, columnNames, followRenames, ensureValueKeys } from '../../src/core/model.js';
import { withNames } from '../../src/core/names.js';
import { migrationFile } from '../../src/core/sqlgen.js';
import { addRelationship } from '../../src/core/relate.js';
import { lintSchema } from '../../src/core/lint.js';

const T = (s, name) => s.tables.find((t) => t.name === name);
const C = (t, name) => t.columns.find((c) => c.name === name);
const id = (extra = {}) => ({ name: 'id', type: 'bigint', pk: true, nullable: false, identity: 'by default', ...extra });
const link = (s, from, col, to, toCol = 'id', extra = {}) => {
  const tt = T(s, to);
  C(T(s, from), col).fk = { tableId: tt.id, columnId: C(tt, toCol).id, onDelete: 'no action', onUpdate: 'no action', ...extra };
};
/** Edit a saved design the way the editor does (renames follow into checks and filters). */
const editOf = (s1, fn) => { const s = clone(s1); const names = columnNames(s); fn(s); followRenames(s, names); return s; };

const scenarios = [
  {
    name: 'delete a table and add a new one with the same name',
    v1: () => ({ tables: [newTable({ name: 'notes', columns: [id(), { name: 'body', type: 'text' }] })], enums: [] }),
    rows: "insert into notes (body) values ('old');",
    v2: (s) => { removeTable(s, T(s, 'notes').id); s.tables.push(newTable({ name: 'notes', columns: [id(), { name: 'title', type: 'text' }] })); },
  },
  {
    name: 'delete a column and add one with the same name',
    v1: () => ({ tables: [newTable({ name: 'items', columns: [id(), { name: 'price', type: 'integer' }] })], enums: [] }),
    rows: 'insert into items (price) values (5);',
    v2: (s) => { const t = T(s, 'items'); removeColumn(s, t.id, C(t, 'price').id); t.columns.push(newColumn({ name: 'price', type: 'numeric(10,2)' })); },
  },
  {
    name: 'delete a table, then rename another table to its name',
    v1: () => ({ tables: [newTable({ name: 'a', columns: [id()] }), newTable({ name: 'b', columns: [id()] })], enums: [] }),
    rows: 'insert into a default values; insert into b default values;',
    v2: (s) => { removeTable(s, T(s, 'a').id); T(s, 'b').name = 'a'; },
  },
  {
    name: 'delete a column, then rename another column to its name',
    v1: () => ({ tables: [newTable({ name: 't', columns: [id(), { name: 'x', type: 'text' }, { name: 'y', type: 'text' }] })], enums: [] }),
    rows: "insert into t (x, y) values ('1', '2');",
    v2: (s) => { const t = T(s, 't'); removeColumn(s, t.id, C(t, 'x').id); C(t, 'y').name = 'x'; },
  },
  {
    name: 'swap two table names',
    v1: () => ({ tables: [newTable({ name: 'cats', columns: [id()] }), newTable({ name: 'dogs', columns: [id()] })], enums: [] }),
    rows: 'insert into cats default values;',
    v2: (s) => { T(s, 'cats').name = 'tmp'; T(s, 'dogs').name = 'cats'; T(s, 'tmp').name = 'dogs'; },
  },
  {
    name: 'swap two column names, and chain renames a → b → c',
    v1: () => ({ tables: [newTable({ name: 't', columns: [id(), { name: 'a', type: 'text' }, { name: 'b', type: 'text' }, { name: 'c', type: 'text' }] })], enums: [] }),
    rows: "insert into t (a, b, c) values ('A', 'B', 'C');",
    v2: (s) => { const t = T(s, 't'); C(t, 'a').name = 'q'; C(t, 'b').name = 'a'; C(t, 'q').name = 'b'; C(t, 'c').name = 'd'; },
  },
  {
    name: 'rename a column used by a CHECK and a partial index',
    v1: () => {
      const t = newTable({ name: 'orders', columns: [id(), { name: 'qty', type: 'integer', nullable: false, default: '1' }], checks: [{ expr: 'qty > 0' }] });
      t.indexes.push(newIndex({ columnIds: [t.columns[0].id], where: 'qty > 10' }));
      return { tables: [t], enums: [] };
    },
    rows: 'insert into orders (qty) values (3);',
    v2: (s) => { C(T(s, 'orders'), 'qty').name = 'quantity'; },
    after: (s) => assert.equal(T(s, 'orders').checks[0].expr, 'quantity > 0'),
  },
  {
    name: 'drop a column used by a CHECK and a partial index',
    v1: () => {
      const t = newTable({ name: 'orders', columns: [id(), { name: 'qty', type: 'integer' }, { name: 'note', type: 'text' }], checks: [{ expr: 'qty > 0' }] });
      t.indexes.push(newIndex({ columnIds: [t.columns[2].id], where: 'qty > 10' }));
      return { tables: [t], enums: [] };
    },
    rows: "insert into orders (qty, note) values (3, 'x');",
    v2: (s) => { const t = T(s, 'orders'); removeColumn(s, t.id, C(t, 'qty').id); },
  },
  {
    name: 'change the type of a checked column',
    v1: () => ({ tables: [newTable({ name: 'p', columns: [id(), { name: 'price', type: 'integer' }], checks: [{ expr: 'price >= 0' }] })], enums: [] }),
    rows: 'insert into p (price) values (5);',
    v2: (s) => { C(T(s, 'p'), 'price').type = 'numeric(10,2)'; },
  },
  {
    name: 'widen a key and its child from integer to bigint',
    v1: () => {
      const s = { tables: [newTable({ name: 'parents', columns: [{ name: 'id', type: 'integer', pk: true, nullable: false }] }),
        newTable({ name: 'kids', columns: [id(), { name: 'parent_id', type: 'integer' }] })], enums: [] };
      link(s, 'kids', 'parent_id', 'parents');
      return s;
    },
    rows: 'insert into parents (id) values (1); insert into kids (parent_id) values (1);',
    v2: (s) => { C(T(s, 'parents'), 'id').type = 'bigint'; C(T(s, 'kids'), 'parent_id').type = 'bigint'; },
  },
  {
    name: 'key and child from bigint to text',
    v1: () => {
      const s = { tables: [newTable({ name: 'parents', columns: [{ name: 'id', type: 'bigint', pk: true, nullable: false }] }),
        newTable({ name: 'kids', columns: [id(), { name: 'parent_id', type: 'bigint' }] })], enums: [] };
      link(s, 'kids', 'parent_id', 'parents');
      return s;
    },
    rows: 'insert into parents (id) values (1); insert into kids (parent_id) values (1);',
    v2: (s) => { C(T(s, 'parents'), 'id').type = 'text'; C(T(s, 'kids'), 'parent_id').type = 'text'; },
  },
  {
    name: 'key and child from bigint to uuid (empty tables)',
    v1: () => {
      const s = { tables: [newTable({ name: 'parents', columns: [{ name: 'id', type: 'bigint', pk: true, nullable: false }] }),
        newTable({ name: 'kids', columns: [id(), { name: 'parent_id', type: 'bigint' }] })], enums: [] };
      link(s, 'kids', 'parent_id', 'parents');
      return s;
    },
    v2: (s) => { C(T(s, 'parents'), 'id').type = 'uuid'; C(T(s, 'kids'), 'parent_id').type = 'uuid'; },
  },
  {
    name: 'integer key becomes serial',
    v1: () => ({ tables: [newTable({ name: 'n', columns: [{ name: 'id', type: 'integer', pk: true, nullable: false }, { name: 'v', type: 'text' }] })], enums: [] }),
    rows: "insert into n (id, v) values (7, 'x');",
    v2: (s) => { C(T(s, 'n'), 'id').type = 'serial'; },
    pgCheck: "insert into n (v) values ('y');", // the sequence starts after the existing rows
  },
  {
    name: 'add identity to a nullable column',
    v1: () => ({ tables: [newTable({ name: 'n', columns: [id(), { name: 'seq', type: 'bigint' }] })], enums: [] }),
    rows: 'insert into n (seq) values (1);',
    v2: (s) => { C(T(s, 'n'), 'seq').identity = 'by default'; },
  },
  {
    name: 'foreign key to a unique index added in the same version',
    v1: () => ({ tables: [newTable({ name: 'codes', columns: [id(), { name: 'code', type: 'text', nullable: false }] }), newTable({ name: 'uses', columns: [id(), { name: 'code', type: 'text' }] })], enums: [] }),
    rows: "insert into codes (code) values ('A');",
    v2: (s) => { const c = T(s, 'codes'); c.indexes.push(newIndex({ columnIds: [C(c, 'code').id], unique: true })); link(s, 'uses', 'code', 'codes', 'code'); },
  },
  {
    name: 'drop two tables that point at each other',
    v1: () => {
      const s = { tables: [newTable({ name: 'a', columns: [id(), { name: 'b_id', type: 'bigint' }] }), newTable({ name: 'b', columns: [id(), { name: 'a_id', type: 'bigint' }] })], enums: [] };
      link(s, 'a', 'b_id', 'b'); link(s, 'b', 'a_id', 'a');
      return s;
    },
    v2: (s) => { removeTable(s, T(s, 'a').id); removeTable(s, T(s, 'b').id); },
  },
  {
    name: 'many-to-many of user and users, and of a table with long names',
    v1: () => ({ tables: [newTable({ name: 'user', columns: [id()] }), newTable({ name: 'users', columns: [id()] }),
      newTable({ name: 'a_really_quite_extraordinarily_long_table_name_one', columns: [id()] }),
      newTable({ name: 'a_really_quite_extraordinarily_long_table_name_two', columns: [id()] })], enums: [] }),
    v2: (s) => {
      addRelationship(s, { kind: 'many-to-many', oneId: T(s, 'user').id, manyId: T(s, 'users').id });
      addRelationship(s, { kind: 'many-to-many', oneId: s.tables[2].id, manyId: s.tables[3].id });
    },
  },
  {
    name: 'many-to-many with external auth.users, made twice',
    pgOnly: true,
    v1: () => ({ tables: [authUsersTable(), newTable({ name: 'teams', columns: [id()] })], enums: [] }),
    v2: (s) => {
      const au = s.tables.find((t) => t.schema === 'auth');
      addRelationship(s, { kind: 'many-to-many', oneId: au.id, manyId: T(s, 'teams').id });
      addRelationship(s, { kind: 'many-to-many', oneId: au.id, manyId: T(s, 'teams').id });
    },
  },
  {
    name: 'a table in another schema, with a link into it',
    v1: () => ({ tables: [newTable({ name: 'posts', columns: [id(), { name: 'author_id', type: 'bigint' }] })], enums: [] }),
    v2: (s) => { s.tables.push(newTable({ name: 'authors', schema: 'billing', columns: [id()] })); link(s, 'posts', 'author_id', 'authors'); },
  },
  {
    name: 'ticking External does not drop the table',
    v1: () => ({ tables: [newTable({ name: 'users', columns: [id()] }), newTable({ name: 'posts', columns: [id(), { name: 'user_id', type: 'bigint' }] })], enums: [] }),
    setup: (s) => link(s, 'posts', 'user_id', 'users'),
    rows: 'insert into users default values; insert into posts (user_id) values (1);',
    v2: (s) => { T(s, 'users').external = true; },
    sqlCheck: (sql) => assert.ok(!/drop table/.test(sql), sql),
    pgCheck: 'select count(*) from users;',
  },
  {
    name: 'add two enum values before the first one',
    pgOnly: true,
    v1: () => ({ tables: [newTable({ name: 'o', columns: [id(), { name: 's', type: 'status' }] })], enums: [newEnum({ name: 'status', values: ['c'] })] }),
    rows: "insert into o (s) values ('c');",
    v2: (s) => { s.enums[0].values = ['a', 'b', 'c']; },
  },
  {
    name: 'add an enum value and use it as the default, inside a transaction',
    pgOnly: true,
    wrap: true,
    v1: () => ({ tables: [newTable({ name: 'o', columns: [id(), { name: 's', type: 'status', default: "'a'" }] })], enums: [newEnum({ name: 'status', values: ['a'] })] }),
    v2: (s) => { s.enums[0].values = ['a', 'b']; C(T(s, 'o'), 's').default = "'b'"; },
  },
  {
    name: 'remove the enum value used as the default',
    v1: () => ({ tables: [newTable({ name: 'o', columns: [id(), { name: 's', type: 'status', default: "'a'" }] })], enums: [newEnum({ name: 'status', values: ['a', 'b'] })] }),
    rows: "insert into o (s) values ('b');",
    v2: (s) => { s.enums[0].values = ['b']; C(T(s, 'o'), 's').default = "'b'"; },
  },
  {
    name: 'rename an enum value on a table with rows',
    v1: () => ({ tables: [newTable({ name: 'o', columns: [id(), { name: 's', type: 'status' }] })], enums: [ensureValueKeys(newEnum({ name: 'status', values: ['draft', 'live'] }))] }),
    rows: "insert into o (s) values ('draft');",
    v2: (s) => { s.enums[0].values[0] = 'pending'; },
    pgCheck: "do $$ begin if (select s::text from o limit 1) <> 'pending' then raise exception 'row not renamed'; end if; end $$;",
    liteCheck: (db) => assert.equal(db.prepare('select s from o').get().s, 'pending'),
  },
  {
    name: 'remove an enum value used by a CHECK and a partial index',
    pgOnly: true,
    v1: () => {
      const t = newTable({ name: 'o', columns: [id(), { name: 's', type: 'status' }], checks: [{ expr: "s <> 'c'" }] });
      t.indexes.push(newIndex({ columnIds: [t.columns[0].id], where: "s = 'a'" }));
      return { tables: [t], enums: [newEnum({ name: 'status', values: ['a', 'b', 'c'] })] };
    },
    rows: "insert into o (s) values ('a');",
    v2: (s) => { s.enums[0].values = ['a', 'c']; },
  },
  {
    name: 'delete an enum and create a new one with the same name',
    pgOnly: true,
    v1: () => ({ tables: [newTable({ name: 'o', columns: [id(), { name: 's', type: 'status' }] })], enums: [newEnum({ name: 'status', values: ['a'] })] }),
    v2: (s) => { s.enums = [newEnum({ name: 'status', values: ['x', 'y'] })]; },
  },
  {
    name: 'a mixed-case enum such as OrderStatus',
    v1: () => ({ tables: [newTable({ name: 'o', columns: [id()] })], enums: [newEnum({ name: 'OrderStatus', values: ['new'] })] }),
    v2: (s) => { T(s, 'o').columns.push(newColumn({ name: 'st', type: 'OrderStatus', default: "'new'" })); },
  },
  {
    name: 'reorder enum values',
    v1: () => ({ tables: [newTable({ name: 'o', columns: [id(), { name: 's', type: 'status' }] })], enums: [newEnum({ name: 'status', values: ['a', 'b'] })] }),
    rows: "insert into o (s) values ('a');",
    v2: (s) => { s.enums[0].values = ['b', 'a']; },
    pgCheck: "do $$ begin if (select enum_range(null::status))::text <> '{b,a}' then raise exception 'order kept'; end if; end $$;",
  },
  {
    name: 'reserved words as names, and a new table named like a new primary key',
    v1: () => ({ tables: [newTable({ name: 'z', columns: [id()] })], enums: [] }),
    v2: (s) => {
      s.tables.push(newTable({ name: 'a', columns: [id()] }), newTable({ name: 'a_pkey', columns: [id()] }));
      s.tables.push(newTable({ name: 'collation', columns: [id(), { name: 'current_schema', type: 'text' }, { name: 'system_user', type: 'text' }, { name: 'abort', type: 'text' }, { name: 'action', type: 'text' }] }));
    },
  },
  {
    name: 'names and values with line breaks never become SQL',
    v1: () => ({ tables: [newTable({ name: 'victim', columns: [id()] })], enums: [] }),
    rows: 'insert into victim default values;',
    v2: (s) => {
      s.tables.push(newTable({ name: 'x\ndrop table victim; --', comment: "x\\'; drop table victim; --", columns: [id()] }));
      s.enums.push(newEnum({ name: 'e', values: ["a\ndrop table victim; --"] }));
    },
    pgCheck: 'select count(*) from victim;',
    liteCheck: (db) => assert.equal(db.prepare('select count(*) n from victim').get().n, 1),
  },
];

async function pgRun(sc) {
  const db = new PGlite();
  await db.exec('create schema auth; create table auth.users (id uuid primary key, email varchar(255));');
  const s1 = withNames(sc.v1());
  if (sc.setup) sc.setup(s1);
  const v1 = withNames(s1);
  const v2 = editOf(v1, sc.v2);
  sc.after?.(v2);
  assert.deepEqual(lintSchema(v2, 'postgres').filter((i) => i.level === 'error').map((i) => i.text), [], 'the design itself is valid');
  await db.exec(migrationFile(emptySchema(), v1, 'postgres').text);
  if (sc.rows) await db.exec(sc.rows);
  const up = migrationFile(v1, v2, 'postgres', { wrapInTransaction: !!sc.wrap }).text;
  sc.sqlCheck?.(up);
  try { await db.exec(up); } catch (err) { assert.fail(`${err.message}\n\n${up}`); }
  if (sc.pgCheck) await db.exec(sc.pgCheck);
}

function liteRun(sc) {
  const db = new DatabaseSync(':memory:');
  db.exec('pragma foreign_keys = on;');
  const s1 = withNames(sc.v1());
  if (sc.setup) sc.setup(s1);
  const v1 = withNames(s1);
  const v2 = editOf(v1, sc.v2);
  db.exec(migrationFile(emptySchema(), v1, 'sqlite').text);
  if (sc.rows) db.exec(sc.rows);
  const up = migrationFile(v1, v2, 'sqlite').text;
  sc.sqlCheck?.(up);
  try { db.exec(up); } catch (err) { assert.fail(`${err.message}\n\n${up}`); }
  sc.liteCheck?.(db);
  const bad = db.prepare('pragma foreign_key_check').all();
  assert.deepEqual(bad, [], 'foreign keys still hold');
}

for (const sc of scenarios) {
  test(`postgres: ${sc.name}`, () => pgRun(sc));
  if (!sc.pgOnly) test(`sqlite: ${sc.name}`, () => liteRun(sc));
}

test('doctor: a table named like a saved primary key blocks saving', () => {
  const v1 = withNames({ tables: [newTable({ name: 'a', columns: [id()] })], enums: [] });
  const v2 = editOf(v1, (s) => s.tables.push(newTable({ name: 'a_pkey', columns: [id()] })));
  assert.ok(lintSchema(v2, 'postgres').some((i) => i.id === 'name-taken' && i.level === 'error'));
});

test('mysql output: strings escape backslashes, checks drop with DROP CONSTRAINT', () => {
  const v1 = withNames({ tables: [newTable({ name: 't', columns: [id()], checks: [{ expr: 'id > 0' }] })], enums: [] });
  const v2 = editOf(v1, (s) => { T(s, 't').checks = []; T(s, 't').comment = "x\\'; drop table victim; --"; });
  const sql = migrationFile(v1, v2, 'mysql').text;
  assert.match(sql, /drop constraint t_check;/);
  assert.match(sql, /comment = 'x\\\\''; drop table victim; --'/);
});

// ---- first edit after importing a migrations folder, run on the original database ----------

import { projectFromMigrations, saveVersion } from '../../src/core/project.js';

async function afterImport(files, edit) {
  const db = new PGlite();
  for (const f of files) await db.exec(f.text);
  const { project: p } = projectFromMigrations('Imported', files, 'postgres');
  const prev = clone(p.draft);
  const names = columnNames(p.draft);
  edit(p.draft);
  followRenames(p.draft, names);
  const up = migrationFile(prev, p.draft, 'postgres').text;
  try { await db.exec(up); } catch (err) { assert.fail(`${err.message}\n\n${up}`); }
  return up;
}

test('import: an earlier-renamed table keeps its original key names', async () => {
  const files = [
    { name: '0001_init.sql', text: 'create table foo (id bigint primary key, email text unique, owner_id bigint);\ncreate table owners (id bigint primary key);\nalter table foo add foreign key (owner_id) references owners (id);' },
    { name: '0002_rename.sql', text: 'alter table foo rename to bar;\nalter table bar rename column email to mail;' },
  ];
  await afterImport(files, (s) => {
    const t = T(s, 'bar');
    C(t, 'mail').unique = false;
    C(t, 'owner_id').fk = null;
    C(t, 'id').pk = false;
    C(t, 'owner_id').pk = true;
    C(t, 'owner_id').nullable = false;
  });
});

test('import: the second of two unnamed indexes is dropped by its real name', async () => {
  const files = [{ name: '0001_init.sql', text: 'create table t (id bigint primary key, a int);\ncreate index on t (a);\ncreate index on t (a);' }];
  const up = await afterImport(files, (s) => { T(s, 't').indexes.pop(); });
  assert.match(up, /drop index public\.t_a_idx1;/);
});
