import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { newTable, emptySchema, relations } from '../src/core/model.js';
import { addRelationship, linkByDrag, cardinality, singular } from '../src/core/relate.js';
import { parseQuickColumn, isQuick } from '../src/core/quick.js';
import { schemaFile } from '../src/core/sqlgen.js';

function base() {
  const s = emptySchema();
  s.tables.push(newTable({ name: 'users', columns: [{ name: 'id', type: 'uuid', pk: true, nullable: false, default: 'gen_random_uuid()' }, { name: 'email', type: 'text', unique: true, nullable: false }] }));
  s.tables.push(newTable({ name: 'posts' }));
  s.tables.push(newTable({ name: 'categories' }));
  return s;
}
const T = (s, n) => s.tables.find((t) => t.name === n);
const C = (t, n) => t.columns.find((c) => c.name === n);

test('one-to-many: users has many posts adds posts.user_id (uuid, indexed)', () => {
  const s = base();
  const r = addRelationship(s, { kind: 'one-to-many', oneId: T(s, 'users').id, manyId: T(s, 'posts').id, required: true });
  const c = C(T(s, 'posts'), 'user_id');
  assert.equal(c.type, 'uuid');
  assert.equal(c.nullable, false);
  assert.equal(c.fk.tableId, T(s, 'users').id);
  assert.equal(c.fk.onDelete, 'cascade');
  assert.equal(cardinality(T(s, 'posts'), c), 'many-to-one');
  assert.ok(T(s, 'posts').indexes.some((i) => i.columnIds[0] === c.id), 'FK is indexed');
  assert.match(r.text, /users has many posts/);
});

test('one-to-one: unique FK', () => {
  const s = base();
  s.tables.push(newTable({ name: 'profiles' }));
  addRelationship(s, { kind: 'one-to-one', oneId: T(s, 'users').id, manyId: T(s, 'profiles').id });
  const c = C(T(s, 'profiles'), 'user_id');
  assert.equal(c.unique, true);
  assert.equal(cardinality(T(s, 'profiles'), c), 'one-to-one');
});

test('many-to-many: junction with composite PK and two cascading FKs', () => {
  const s = base();
  const r = addRelationship(s, { kind: 'many-to-many', oneId: T(s, 'posts').id, manyId: T(s, 'categories').id });
  const j = s.tables.find((t) => t.id === r.tableId);
  assert.equal(j.name, 'post_categories');
  assert.deepEqual(j.columns.filter((c) => c.pk).map((c) => c.name), ['post_id', 'category_id']);
  assert.equal(j.columns.filter((c) => c.fk?.onDelete === 'cascade').length, 2);
  assert.equal(relations(s).filter((x) => x.from === j).length, 2);
});

test('self relationships: parent_id tree and self many-to-many', () => {
  const s = base();
  addRelationship(s, { kind: 'one-to-many', oneId: T(s, 'categories').id, manyId: T(s, 'categories').id });
  const p = C(T(s, 'categories'), 'parent_id');
  assert.equal(p.nullable, true);
  assert.equal(p.fk.onDelete, 'set null');
  const r = addRelationship(s, { kind: 'many-to-many', oneId: T(s, 'users').id, manyId: T(s, 'users').id, junctionName: 'follows' });
  const j = s.tables.find((t) => t.id === r.tableId);
  assert.deepEqual(j.columns.slice(0, 2).map((c) => c.name), ['user_id', 'related_user_id']);
});

test('two relationships to the same table get distinct names', () => {
  const s = base();
  addRelationship(s, { kind: 'one-to-many', oneId: T(s, 'users').id, manyId: T(s, 'posts').id });
  addRelationship(s, { kind: 'one-to-many', oneId: T(s, 'users').id, manyId: T(s, 'posts').id, columnName: 'editor_id' });
  addRelationship(s, { kind: 'one-to-many', oneId: T(s, 'users').id, manyId: T(s, 'posts').id });
  assert.deepEqual(T(s, 'posts').columns.filter((c) => c.fk).map((c) => c.name), ['user_id', 'editor_id', 'user_id_2']);
});

test('drag from a key column onto a table = one-to-many', () => {
  const s = base();
  const users = T(s, 'users'), posts = T(s, 'posts');
  linkByDrag(s, { fromTableId: users.id, fromColumnId: C(users, 'id').id, toTableId: posts.id });
  assert.equal(C(users, 'id').fk, null, 'users.id must not point at posts');
  assert.equal(C(posts, 'user_id').fk.tableId, users.id);
});

test('drag from a plain column onto a table = that column points at the key', () => {
  const s = base();
  const posts = T(s, 'posts');
  posts.columns.push({ ...posts.columns[0], id: 'c_author', name: 'author_id', pk: false, identity: '', type: 'text' });
  linkByDrag(s, { fromTableId: posts.id, fromColumnId: 'c_author', toTableId: T(s, 'users').id });
  const a = C(posts, 'author_id');
  assert.equal(a.fk.tableId, T(s, 'users').id);
  assert.equal(a.type, 'uuid', 'type follows the key');
});

test('drag key column onto a plain column: the plain column points back', () => {
  const s = base();
  const users = T(s, 'users'), posts = T(s, 'posts');
  posts.columns.push({ ...posts.columns[1], id: 'c_owner', name: 'owner', default: '', type: 'text' });
  linkByDrag(s, { fromTableId: users.id, fromColumnId: C(users, 'email').id, toTableId: posts.id, toColumnId: 'c_owner' });
  assert.equal(C(posts, 'owner').fk.columnId, C(users, 'email').id);
  assert.equal(C(users, 'email').fk, null);
});

test('relationships need a key on the "one" side, with a clear message', () => {
  const s = base();
  s.tables.push(newTable({ name: 'logs', columns: [{ name: 'line', type: 'text' }] }));
  assert.throws(() => addRelationship(s, { kind: 'one-to-many', oneId: T(s, 'logs').id, manyId: T(s, 'posts').id }), /no primary key/);
});

test('every relationship kind produces SQL that SQLite accepts and enforces', () => {
  const s = base();
  addRelationship(s, { kind: 'one-to-many', oneId: T(s, 'users').id, manyId: T(s, 'posts').id, required: true });
  addRelationship(s, { kind: 'many-to-many', oneId: T(s, 'posts').id, manyId: T(s, 'categories').id });
  addRelationship(s, { kind: 'one-to-many', oneId: T(s, 'categories').id, manyId: T(s, 'categories').id });
  const db = new DatabaseSync(':memory:');
  db.exec('pragma foreign_keys = on;');
  db.exec(schemaFile(s, 'sqlite'));
  assert.throws(() => db.exec("insert into posts (user_id) values ('nobody')"), /FOREIGN KEY/);
});

test('quick column syntax', () => {
  assert.deepEqual(parseQuickColumn('email text unique !'), { name: 'email', type: 'text', unique: true, nullable: false, unknown: [] });
  assert.deepEqual(parseQuickColumn('price money = 0'), { name: 'price', type: 'numeric(12,2)', default: '0', unknown: [] });
  assert.deepEqual(parseQuickColumn('author_id -> users'), { name: 'author_id', ref: 'users', unknown: [] });
  assert.deepEqual(parseQuickColumn('id pk'), { name: 'id', pk: true, nullable: false, type: 'bigint', unknown: [] });
  assert.deepEqual(parseQuickColumn('nickname?'), { name: 'nickname', nullable: true, unknown: [] });
  assert.deepEqual(parseQuickColumn('status order_status not null', { enums: ['order_status'] }), { name: 'status', type: 'order_status', nullable: false, unknown: [] });
  assert.deepEqual(parseQuickColumn('total numeric(10, 2) =0').type, 'numeric(10,2)');
  assert.deepEqual(parseQuickColumn('x text banana').unknown, ['banana']);
  assert.equal(isQuick('email'), false);
  assert.equal(isQuick('email text'), true);
  assert.equal(singular('categories'), 'category');
  assert.equal(singular('statuses'), 'status');
  assert.equal(singular('boxes'), 'box');
  assert.equal(singular('people'), 'person');
  // Invariant words, -ie and -che plurals, and words that only change their last part.
  for (const [p, one] of [['movies', 'movie'], ['series', 'series'], ['houses', 'house'], ['caches', 'cache'], ['news', 'news'], ['gas', 'gas'], ['quizzes', 'quiz'], ['order_items', 'order_item']]) {
    assert.equal(singular(p), one, p);
  }
});

test('planLink explains every refusal in plain words', async () => {
  const { planLink } = await import('../src/core/relate.js');
  const s = base();
  const users = T(s, 'users'), posts = T(s, 'posts');
  posts.columns.push({ ...posts.columns[1], id: 'c_title', name: 'title', default: '', type: 'text', nullable: true });
  users.columns.push({ ...users.columns[1], id: 'c_nick', name: 'nickname', unique: false, nullable: true });
  s.tables.push(newTable({ name: 'logs', columns: [{ name: 'line', type: 'text' }] }));
  s.tables.push(newTable({ name: 'pairs', columns: [{ name: 'a', type: 'bigint', pk: true }, { name: 'b', type: 'bigint', pk: true }] }));
  const r = (args) => planLink(s, args);
  assert.match(r({ fromTableId: posts.id, fromColumnId: 'c_title' }).reason, /Drop on a table/);
  assert.match(r({ fromTableId: posts.id, fromColumnId: 'c_title', toTableId: T(s, 'logs').id }).reason, /logs has no primary key/);
  assert.match(r({ fromTableId: posts.id, fromColumnId: 'c_title', toTableId: T(s, 'pairs').id }).reason, /made of 2 columns \(a, b\)/);
  assert.match(r({ fromTableId: users.id, fromColumnId: C(users, 'id').id, toTableId: users.id }).reason, /drop on one of its own columns/);
  assert.match(r({ fromTableId: posts.id, fromColumnId: 'c_title', toTableId: posts.id, toColumnId: 'c_title' }).reason, /same column/);
  assert.match(r({ fromTableId: posts.id, fromColumnId: 'c_title', toTableId: users.id, toColumnId: 'c_nick' }).reason, /Neither posts.title nor users.nickname is unique.*drop on users.id/);
  // External tables are never changed.
  const { authUsersTable } = await import('../src/core/model.js');
  const au = authUsersTable(); s.tables.push(au);
  assert.match(r({ fromTableId: users.id, fromColumnId: C(users, 'id').id, toTableId: au.id }).reason, /external/);
  // Allowed plans say what will happen, including type changes and the kind.
  const ok = r({ fromTableId: posts.id, fromColumnId: 'c_title', toTableId: users.id });
  assert.equal(ok.ok, true);
  assert.match(ok.text, /posts.title → users.id \(type text → uuid\): one user has many posts/);
  const add = r({ fromTableId: users.id, fromColumnId: C(users, 'id').id, toTableId: posts.id });
  assert.match(add.text, /Adds posts.user_id → users.id: one user has many posts/);
  linkByDrag(s, { fromTableId: posts.id, fromColumnId: 'c_title', toTableId: users.id });
  assert.match(r({ fromTableId: posts.id, fromColumnId: 'c_title', toTableId: users.id }).reason, /Already connected/);
});
