// SQLite imports (checked against node:sqlite) and MySQL imports (hand-written expectations; no MySQL engine runs here).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { parseSql } from '../src/core/import/ddl.js';
import { relations } from '../src/core/model.js';
import { cardinality } from '../src/core/relate.js';
import { schemaFile } from '../src/core/sqlgen.js';

const read = (f) => readFileSync(new URL(`fixtures/${f}`, import.meta.url), 'utf8');

/** Structure of a SQLite database, from its own PRAGMAs. */
function sqliteTruth(db) {
  const out = {};
  for (const { name } of db.prepare("select name from sqlite_master where type='table' and name not like 'sqlite_%' order by name").all()) {
    const cols = db.prepare(`pragma table_info("${name}")`).all();
    const unique = db.prepare(`pragma index_list("${name}")`).all().filter((i) => i.unique && i.origin !== 'pk')
      .map((i) => db.prepare(`pragma index_info("${i.name}")`).all().map((c) => c.name).join(','));
    out[name] = {
      columns: cols.map((c) => `${c.name}:${c.type.toLowerCase()}${c.notnull ? '!' : ''}${c.pk ? `#${c.pk}` : ''}`),
      fks: db.prepare(`pragma foreign_key_list("${name}")`).all().map((f) => `${f.from}->${f.table}.${f.to}:${f.on_delete.toLowerCase()}`).sort(),
      unique: unique.sort(),
    };
  }
  return out;
}

/** The same facts, from DataVisual's model of the SQL. */
function modelFacts(s) {
  const out = {};
  for (const t of [...s.tables].sort((a, b) => a.name.localeCompare(b.name))) {
    const pks = t.columns.filter((c) => c.pk);
    const auto = (c) => c.pk && pks.length === 1 && c.identity;
    out[t.name] = {
      columns: t.columns.map((c) => `${c.name}:${c.type}${!c.nullable && !auto(c) ? '!' : ''}${c.pk ? `#${pks.indexOf(c) + 1}` : ''}`),
      fks: t.columns.filter((c) => c.fk).map((c) => {
        const rt = s.tables.find((x) => x.id === c.fk.tableId);
        return `${c.name}->${rt.name}.${rt.columns.find((x) => x.id === c.fk.columnId).name}:${c.fk.onDelete}`;
      }).sort(),
      unique: [...t.columns.filter((c) => c.unique).map((c) => c.name),
        ...t.indexes.filter((i) => i.unique).map((i) => i.columnIds.map((id) => t.columns.find((c) => c.id === id).name).join(','))].sort(),
    };
  }
  return out;
}

test('Library (SQLite): DataVisual reads the SQLite file the way SQLite does (forward reference included)', () => {
  const sql = read('library_sqlite.sql');
  const db = new DatabaseSync(':memory:');
  db.exec(sql);
  const { schema, skipped } = parseSql(sql);
  assert.deepEqual(skipped, []);
  assert.deepEqual(modelFacts(schema), sqliteTruth(db));
});

test('Library (SQLite): relationships and their kinds', () => {
  const s = parseSql(read('library_sqlite.sql')).schema;
  const rel = Object.fromEntries(relations(s).map((r) => [`${r.from.name}.${r.column.name}`, `${r.to.name}:${cardinality(r.from, r.column)}`]));
  assert.deepEqual(rel, {
    'book_authors.book_id': 'books:many-to-one', 'book_authors.author_id': 'authors:many-to-one',
    'loans.book_id': 'books:many-to-one', 'loans.member_id': 'members:many-to-one', 'members.referred_by': 'members:many-to-one',
  });
});

test('Library (SQLite): the regenerated SQLite file builds the same database and enforces the rules', () => {
  const s = parseSql(read('library_sqlite.sql')).schema;
  const a = new DatabaseSync(':memory:');
  a.exec(read('library_sqlite.sql'));
  const b = new DatabaseSync(':memory:');
  b.exec(schemaFile(s, 'sqlite'));
  const strip = (x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, { ...v, unique: v.unique.length }]));
  assert.deepEqual(strip(sqliteTruth(b)), strip(sqliteTruth(a)));
  b.exec('pragma foreign_keys = on;');
  assert.throws(() => b.exec("insert into books (isbn, title, copies) values ('1', 'x', -1)"), /CHECK/);
  assert.throws(() => b.exec('insert into loans (book_id, member_id) values (99, 99)'), /FOREIGN KEY/);
});

test('Shop (MySQL): the MySQL dump is read rule for rule', () => {
  const { schema: s, skipped } = parseSql(read('shop_mysql.sql'));
  assert.deepEqual(skipped, [], 'SET and DROP TABLE IF EXISTS are not schema');
  const T = (n) => s.tables.find((t) => t.name === n);
  const C = (t, c) => T(t).columns.find((x) => x.name === c);
  assert.equal(T('customers').comment, 'Shop customers');
  assert.deepEqual([C('customers', 'id').type, C('customers', 'id').identity, C('customers', 'id').pk], ['integer', 'by default', true]);
  assert.deepEqual([C('customers', 'is_vip').type, C('customers', 'is_vip').default], ['boolean', 'false']);
  assert.equal(C('customers', 'email').unique, true);
  assert.equal(C('customers', 'email').uniqueName, 'customers_email_unique');
  assert.equal(C('customers', 'updated_at').nullable, true);
  assert.deepEqual(s.enums.map((e) => [e.name, e.values]), [['products_status', ['draft', 'active', 'retired']]]);
  assert.equal(C('products', 'status').default, "'draft'");
  assert.equal(C('products', 'price').type, 'numeric(10,2)');
  assert.equal(C('orders', 'total').default, '0.00');
  assert.equal(C('orders', 'placed_at').type, 'timestamp');
  assert.equal(C('orders', 'id').type, 'bigint');
  assert.deepEqual(T('order_lines').columns.filter((c) => c.pk).map((c) => c.name), ['order_id', 'product_id']);
  assert.equal(C('order_lines', 'qty').default, '1');
  const rel = Object.fromEntries(relations(s).map((r) => [`${r.from.name}.${r.column.name}`, `${r.to.name}:${r.column.fk.onDelete}:${r.column.nullable ? 'optional' : 'required'}`]));
  assert.deepEqual(rel, {
    'addresses.customer_id': 'customers:cascade:required',
    'orders.customer_id': 'customers:no action:required',
    'orders.shipping_address_id': 'addresses:no action:required',
    'orders.billing_address_id': 'addresses:set null:optional',
    'order_lines.order_id': 'orders:cascade:required',
    'order_lines.product_id': 'products:no action:required',
  });
  assert.ok(T('products').indexes.some((i) => i.name === 'products_status_index'));
});

test('Shop (MySQL): the MySQL dump round-trips through DataVisual\'s own MySQL output', () => {
  const s = parseSql(read('shop_mysql.sql')).schema;
  const again = parseSql(schemaFile(s, 'mysql')).schema;
  const facts = (x) => x.tables.map((t) => `${t.name}(${t.columns.map((c) => `${c.name} ${c.type}${c.nullable ? '?' : ''}${c.pk ? ' pk' : ''}${c.unique ? ' uq' : ''}${c.fk ? ' fk' : ''}`).join(', ')})`).sort();
  assert.deepEqual(facts(again), facts(s));
});
