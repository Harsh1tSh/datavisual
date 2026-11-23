import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shopV1, shopV2, shopV3 } from './helpers.mjs';
import { clone, emptySchema, renameEnum } from '../src/core/model.js';
import { withNames } from '../src/core/names.js';
import { diffSchemas } from '../src/core/diff.js';
import { migrationFile, plan, fileName, suggestName, versionFiles } from '../src/core/sqlgen.js';
import { normalizeType, typeFamily } from '../src/core/types.js';

const S1 = withNames(shopV1());
const S2 = withNames(shopV2(S1));
const S3 = withNames(shopV3(S2));
const kinds = (ops) => ops.map((o) => o.op);

test('moving or recolouring a card is not a change', () => {
  const s = clone(S1);
  s.tables[1].x += 300; s.tables[1].color = 'violet';
  assert.equal(diffSchemas(S1, s).ops.length, 0);
});

test('a rename is a RENAME, never drop + add', () => {
  const { ops } = diffSchemas(S1, S2);
  assert.ok(ops.some((o) => o.op === 'column.rename' && o.from.name === 'display_name' && o.to.name === 'full_name'));
  assert.ok(ops.some((o) => o.op === 'table.rename' && o.to.name === 'catalog_items'));
  assert.ok(!ops.some((o) => o.op === 'column.drop' && o.column.name === 'display_name'));
});

test('renaming an enum does not count as a type change on its columns', () => {
  const s = clone(S1);
  renameEnum(s, s.enums[0].id, 'order_state');
  assert.deepEqual(kinds(diffSchemas(S1, s).ops), ['enum.rename']);
});

test('constraint names are frozen: renaming a table keeps its old PK name', () => {
  const sql = migrationFile(S2, S3, 'postgres').text;
  assert.match(sql, /drop constraint order_items_pkey/);
  const renamedTableUnique = S2.tables.find((t) => t.name === 'catalog_items').columns.find((c) => c.name === 'name');
  assert.equal(renamedTableUnique.uniqueName, 'catalog_items_name_key');
});

test('destructive and risky changes are flagged', () => {
  const p = plan(S2, S3, 'postgres');
  assert.ok(p.warnings.some((w) => /Drop table reviews/.test(w)));
  assert.ok(p.warnings.some((w) => /Remove value 'shipped'/.test(w)));
  assert.ok(p.warnings.some((w) => /full_name: NOT NULL/.test(w)));
  assert.match(p.sql, /-- ⚠ Drop table reviews/);
});

test('statement order: FKs dropped first, added last', () => {
  const { ops } = diffSchemas(emptySchema(), S1);
  const firstFk = ops.findIndex((o) => o.op === 'fk.add');
  const lastCreate = ops.map((o) => o.op).lastIndexOf('table.create');
  assert.ok(firstFk > lastCreate);
});

test('identifiers are quoted only when needed', () => {
  const s = clone(S1);
  s.tables[2].name = 'order';
  s.tables[2].columns[1].name = 'User Name';
  const sql = migrationFile(emptySchema(), withNames(s), 'postgres').text;
  assert.match(sql, /create table public\."order"/);
  assert.match(sql, /"User Name" text/);
  assert.match(sql, /create table public\.orders/);
});

test('mysql: types, enums inline, backticks, MODIFY for alters, non-transactional warning', () => {
  const v1 = migrationFile(emptySchema(), S1, 'mysql').text;
  assert.match(v1, / status enum\('pending', 'paid', 'shipped'\) not null default 'pending'/);
  assert.match(v1, / id char\(36\) not null default \(uuid\(\)\)/);
  assert.match(v1, / email varchar\(255\) not null/, 'unique text becomes varchar');
  assert.match(v1, / created_at datetime\(6\) not null default current_timestamp\(6\)/);
  assert.match(v1, / tags json/);
  assert.match(v1, / id bigint not null auto_increment/);
  assert.match(v1, /DDL outside transactions/);
  assert.match(migrationFile(emptySchema(), withNames(shopV1()), 'mysql', { }).text.replace(/`/g, ''), /status enum/);
  assert.match(v1, /Reference to auth\.users skipped/);
  assert.ok(!/create type/.test(v1));
  const v2 = migrationFile(S1, S2, 'mysql').text;
  assert.match(v2, /rename table products to catalog_items;/);
  assert.match(v2, /alter table profiles rename column display_name to full_name;/);
  assert.match(v2, /alter table orders modify column status enum\('pending', 'paid', 'shipped', 'cancelled'\)/);
  assert.match(v2, /alter table profiles modify column full_name text;/);
  assert.match(v2, /modify column name varchar\(255\) not null;\nalter table catalog_items add constraint catalog_items_name_key unique \(name\);/, 'text gains a key → varchar first');
  assert.match(migrationFile(emptySchema(), withNames(clone({ tables: [], enums: [] })), 'mysql').text, /No changes/);
  const v3 = migrationFile(S2, S3, 'mysql').text;
  assert.match(v3, /alter table order_items drop primary key;/);
  assert.match(v3, /drop table reviews;/);
  assert.ok(!/drop foreign key reviews_product_id_fkey/.test(v3), 'FK of a dropped table goes with the table');
});

test('every database gets frozen up and down files', () => {
  const files = versionFiles(S1, S2, { title: 'v2', project: 'Shop', createdAt: '2026-11-23T09:15:00.000Z' });
  assert.deepEqual(Object.keys(files).sort(), ['mysql', 'postgres', 'sqlite', 'supabase']);
  for (const f of Object.values(files)) { assert.ok(f.up.length > 100); assert.ok(f.down.length > 100); }
});

test('file names follow the chosen convention', () => {
  const v = { n: 2, name: 'Add Orders!', createdAt: '2026-11-23T09:15:07.000Z' };
  assert.equal(fileName(v, 'supabase'), '20261123091507_add_orders.sql');
  assert.equal(fileName(v, 'numbered'), '0002_add_orders.sql');
  assert.equal(fileName(v, 'plain'), 'add_orders.sql');
  assert.equal(fileName({ ...v, originalName: '0007_old.sql' }, 'supabase'), '0007_old.sql');
});

test('suggested names describe the change', () => {
  assert.equal(suggestName(diffSchemas(S1, S2).ops).startsWith('create_reviews'), true);
  assert.equal(suggestName(diffSchemas(S2, S3).ops).startsWith('update_'), true);
});

test('types normalise catalog spellings and get a colour family', () => {
  assert.equal(normalizeType('timestamp with time zone'), 'timestamptz');
  assert.equal(normalizeType('character varying(255)'), 'varchar(255)');
  assert.equal(normalizeType('INT4'), 'integer');
  assert.equal(normalizeType('public.order_status[]'), 'order_status[]');
  assert.equal(typeFamily('uuid'), 'id');
  assert.equal(typeFamily('order_status', ['order_status']), 'enum');
  assert.equal(typeFamily('jsonb'), 'json');
});
