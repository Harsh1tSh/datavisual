// Import tests with real Postgres as the oracle (fixtures in tests/fixtures).
// For each fixture: run it in PGlite → read the catalog back = the truth.
// DataVisual's own reading of the same SQL, its rendering and its generated migrations must agree.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { PGlite } from '@electric-sql/pglite';
import { shape } from '../helpers.mjs';
import { clone, newColumn, newTable, newEnum, relations, tableLabel } from '../../src/core/model.js';
import { withNames } from '../../src/core/names.js';
import { parseSql } from '../../src/core/import/ddl.js';
import { replayMigrations } from '../../src/core/import/replay.js';
import { CATALOG_QUERY, importCatalog } from '../../src/core/import/catalog.js';
import { migrationFile, schemaFile } from '../../src/core/sqlgen.js';
import { projectFromMigrations, saveVersion, pending } from '../../src/core/project.js';
import { lintSchema } from '../../src/core/lint.js';
import { schemaMarkdown } from '../../src/core/context.js';
import { cardinality } from '../../src/core/relate.js';
import { cardSvg, edgesSvg } from '../../src/ui/render-svg.js';
import { expectedDrawing as expectOracle } from '../expect-drawing.mjs';

const FX = new URL('../fixtures/', import.meta.url);
const read = (f) => readFileSync(new URL(f, FX), 'utf8');

async function freshDb() {
  const db = new PGlite();
  await db.exec(`create schema auth;
    create table auth.users (id uuid primary key, email varchar(255));
    create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;`);
  return db;
}
async function truthOf(db) {
  const r = await db.query(CATALOG_QUERY);
  const { schema, skipped } = importCatalog(JSON.stringify(r.rows[0].datavisual_schema));
  assert.deepEqual(skipped, [], 'catalog import skipped statements');
  return schema;
}
const eq = (a, b, msg) => assert.deepEqual(shape(a), shape(b), msg);

/** What the canvas draws for each column and line, read from the actual SVG markup. */
function drawn(schema) {
  const cols = {};
  for (const t of schema.tables.filter((x) => !x.external)) {
    const svg = cardSvg(t, {});
    for (const seg of svg.split('<g class="row').slice(1)) {
      const id = seg.match(/data-c="([^"]+)"/)[1];
      const c = t.columns.find((x) => x.id === id);
      cols[`${t.name}.${c.name}`] = {
        badges: [...seg.matchAll(/data-b="(\w+)"/g)].map((m) => m[1]).sort().join(' '),
        nullable: seg.includes('ico-null'),
      };
    }
  }
  const edges = {};
  for (const seg of edgesSvg(schema).split('<g class="edge').slice(1)) {
    const id = seg.match(/data-edge="([^"]+)"/)[1];
    const labels = [...seg.matchAll(/class="card-lbl"[^>]*>([1N])</g)].map((m) => m[1]);
    const t = schema.tables.find((x) => x.columns.some((c) => c.id === id));
    edges[`${t.name}.${t.columns.find((c) => c.id === id).name}`] = labels.join('-');
  }
  return { cols, edges };
}

const expectedDrawing = (truth) => {
  const e = expectOracle(truth);
  for (const k of Object.keys(e.cols)) delete e.cols[k].type;
  return e;
};

for (const [fixture, file] of [['Tasks app', 'tasks_app.sql'], ['Social app', 'social_app.sql'], ['Flawed', 'flawed.sql']]) {
  test(`${fixture}: DataVisual reads ${file} exactly as Postgres does`, async () => {
    const sql = read(file);
    const db = await freshDb();
    await db.exec(sql);
    const truth = await truthOf(db);
    const { schema: mine, skipped } = parseSql(sql);
    eq(mine, truth, `${fixture}: imported model differs from Postgres`);
    assert.ok(skipped.every((s) => /POLICY|FUNCTION|CREATE OR/.test(s.kind)), `${fixture}: unexpected skipped: ${skipped.map((s) => s.kind)}`);
  });

  test(`${fixture}: the diagram draws what Postgres enforces (badges, nullability, 1/N lines)`, async () => {
    const sql = read(file);
    const db = await freshDb();
    await db.exec(sql);
    const truth = await truthOf(db);
    const got = drawn(parseSql(sql).schema);
    const want = expectedDrawing(truth);
    for (const [k, v] of Object.entries(want.cols)) assert.deepEqual(got.cols[k], v, `${fixture}: column ${k} is drawn wrong`);
    assert.deepEqual(got.edges, want.edges, `${fixture}: relationship lines (child.column: childEnd-parentEnd)`);
  });

  test(`${fixture}: generated Postgres + SQLite schema files rebuild the same database`, async () => {
    const sql = read(file);
    const mine = parseSql(sql).schema;
    const db = await freshDb();
    await db.exec(schemaFile(mine, 'postgres'));
    eq(await truthOf(db), mine, `${fixture}: regenerated Postgres differs`);
    const lite = new DatabaseSync(':memory:');
    lite.exec(schemaFile(mine, 'sqlite'));
    const liteTables = lite.prepare("select name from sqlite_master where type='table' and name not like 'sqlite_%'").all().map((r) => r.name).sort();
    assert.deepEqual(liteTables, mine.tables.filter((t) => !t.external).map((t) => t.name).sort(), `${fixture}: SQLite tables`);
  });
}

test('Tasks app: every relationship type is present and labelled the right way round', () => {
  const s = parseSql(read('tasks_app.sql')).schema;
  const rel = Object.fromEntries(relations(s).map((r) => [`${r.from.name}.${r.column.name}`, { to: `${tableLabel(r.to)}.${r.toColumn.name}`, kind: cardinality(r.from, r.column), del: r.column.fk.onDelete, optional: r.column.nullable }]));
  assert.deepEqual(rel['profiles.id'], { to: 'auth.users.id', kind: 'one-to-one', del: 'cascade', optional: false });
  assert.deepEqual(rel['tasks.parent_id'], { to: 'tasks.id', kind: 'many-to-one', del: 'set null', optional: true });
  assert.deepEqual(rel['tasks.assignee_id'], { to: 'profiles.id', kind: 'many-to-one', del: 'set null', optional: true });
  assert.deepEqual(rel['tasks.created_by'], { to: 'profiles.id', kind: 'many-to-one', del: 'restrict', optional: false });
  assert.deepEqual(rel['organisations.owner_id'].del, 'restrict');
  assert.equal(rel['task_labels.task_id'].kind, 'many-to-one', 'junction side of many-to-many');
  assert.equal(Object.keys(rel).length, 14);
});

test('The tasks app evolves with data in the tables; data survives and Postgres matches', async () => {
  const v1 = withNames(parseSql(read('tasks_app.sql')).schema);
  const db = await freshDb();
  await db.exec(migrationFile({ tables: [], enums: [] }, v1, 'supabase').text);
  const uid = '00000000-0000-0000-0000-00000000000a';
  await db.exec(`insert into auth.users values ('${uid}', 'a@x.io');
    insert into profiles (id, username) values ('${uid}', 'demo');
    insert into organisations (slug, name, owner_id) values ('acme', 'Acme', '${uid}');
    insert into projects (org_id, slug, name) select id, 'web', 'Website' from organisations;
    insert into tasks (project_id, created_by, title) select id, '${uid}', 'Ship it' from projects;
    insert into labels (project_id, name) select id, 'bug' from projects;
    insert into task_labels select t.id, l.id from tasks t, labels l;
    insert into comments (task_id, author_id, body) select id, '${uid}', 'go' from tasks;`);

  const v2 = clone(v1);
  const T = (n) => v2.tables.find((t) => t.name === n);
  T('task_labels').name = 'task_tags';
  T('comments').columns.find((c) => c.name === 'author_id').fk.onDelete = 'cascade';
  v2.enums.push(newEnum({ name: 'priority', values: ['low', 'normal', 'high'] }));
  T('tasks').columns.push(newColumn({ name: 'priority', type: 'priority', nullable: false, default: "'normal'" }));
  const media = newTable({ name: 'profile_media', columns: [{ name: 'profile_id', type: 'uuid', pk: true, nullable: false }, { name: 'avatar_url', type: 'text' }] });
  media.columns[0].fk = { tableId: T('profiles').id, columnId: T('profiles').columns[0].id, onDelete: 'cascade', onUpdate: 'no action' };
  v2.tables.push(media);
  T('profiles').columns = T('profiles').columns.filter((c) => c.name !== 'avatar_url');
  const v2n = withNames(v2);
  const mig = migrationFile(v1, v2n, 'supabase').text;
  assert.match(mig, /alter table public\.task_labels rename to task_tags/);
  assert.ok(!/create table public\.tasks/.test(mig), 'no recreation of existing tables');
  await db.exec(mig);
  eq(await truthOf(db), v2n, 'after evolution');
  assert.equal((await db.query('select count(*)::int n from task_tags')).rows[0].n, 1, 'junction rows kept through the rename');
  assert.equal((await db.query('select priority::text p from tasks')).rows[0].p, 'normal', 'new required column took its default');
});

test('Migrations folder: replaying the migrations folder equals what Postgres builds after every file', async () => {
  const dir = new URL('migrations_folder/', FX);
  const files = readdirSync(dir).map((name) => ({ name, text: readFileSync(new URL(name, dir), 'utf8') }));
  const { steps } = replayMigrations(files);
  const db = await freshDb();
  for (const step of steps) {
    await db.exec(step.text);
    eq(step.schema, await truthOf(db), `after ${step.name}`);
    assert.deepEqual(step.skipped, [], `${step.name} skipped statements`);
  }
  // Renames stay renames: the table id is the same before and after.
  const before = steps[1].schema.tables.find((t) => t.name === 'customers');
  const after = steps[2].schema.tables.find((t) => t.name === 'accounts');
  assert.equal(before.id, after.id);

  const { project: p } = projectFromMigrations('Support desk', files, 'supabase');
  assert.equal(p.versions.length, 4);
  assert.equal(pending(p).ops.length, 0, 'opening the folder leaves nothing pending');
  p.draft.tables.find((t) => t.name === 'tickets').columns.push(newColumn({ name: 'priority', type: 'smallint', nullable: false, default: '3' }));
  const v5 = saveVersion(p, 'ticket priority');
  assert.equal(v5.files.supabase.up.match(/^alter table/gm).length, 1, 'the new file is exactly one change');
  await db.exec(v5.files.supabase.up);
  eq(await truthOf(db), p.draft, 'the new migration applied on top of the real database');
});

test('Shop (MySQL): the MySQL dump ports to Postgres and runs', async () => {
  const s = parseSql(read('shop_mysql.sql')).schema;
  const db = await freshDb();
  await db.exec(schemaFile(s, 'postgres'));
  eq(await truthOf(db), withNames(s), 'ported schema');
});

test('Flawed: the doctor flags every planted problem', () => {
  const ids = new Set(lintSchema(parseSql(read('flawed.sql')).schema, 'supabase').map((i) => i.id));
  for (const id of ['no-pk', 'json', 'tz', 'naming', 'fk-type', 'fk-index', 'rls-off']) assert.ok(ids.has(id), `doctor missed ${id}`);
});

test('Context markdown lists every relationship for every fixture', () => {
  for (const f of ['tasks_app.sql', 'social_app.sql', 'shop_mysql.sql', 'library_sqlite.sql']) {
    const s = parseSql(read(f)).schema;
    const md = schemaMarkdown(s);
    for (const r of relations(s)) assert.ok(md.includes(`\`${tableLabel(r.from)}.${r.column.name}\` → \`${tableLabel(r.to)}.${r.toColumn.name}\``), `${f}: ${r.from.name}.${r.column.name}`);
  }
});
