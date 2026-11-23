// samples/showcase.sql is the file users upload first, so it must be right: real Postgres
// runs it, DataVisual reads it exactly as Postgres does, and the diagram draws what Postgres
// enforces. pgvector isn't bundled with PGlite, so only for this check `vector(1536)` runs as
// real[] (citext, the other extension, runs for real).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { citext } from '@electric-sql/pglite/contrib/citext';
import { shape } from '../helpers.mjs';
import { relations, tableLabel } from '../../src/core/model.js';
import { parseSql } from '../../src/core/import/ddl.js';
import { CATALOG_QUERY, importCatalog } from '../../src/core/import/catalog.js';
import { cardinality } from '../../src/core/relate.js';
import { schemaFile } from '../../src/core/sqlgen.js';
import { lintSchema } from '../../src/core/lint.js';

const sql = readFileSync(new URL('../../samples/showcase.sql', import.meta.url), 'utf8');
const runnable = sql.replace('create extension if not exists vector;', '').replace('vector(1536)', 'real[]');

async function truth(text) {
  const db = new PGlite({ extensions: { citext } });
  await db.exec(`create schema auth; create table auth.users (id uuid primary key);`);
  await db.exec(text);
  const r = await db.query(CATALOG_QUERY);
  return importCatalog(JSON.stringify(r.rows[0].datavisual_schema)).schema;
}

test('showcase.sql runs in Postgres and DataVisual reads it exactly as Postgres does', async () => {
  const pg = await truth(runnable);
  const { schema: mine, skipped } = parseSql(sql);
  assert.deepEqual(skipped.map((x) => x.kind), ['CREATE EXTENSION', 'CREATE EXTENSION'], 'only the extension lines are skipped');
  const emb = mine.tables.find((t) => t.name === 'courses').columns.find((c) => c.name === 'embedding');
  assert.equal(emb.type, 'vector(1536)');
  emb.type = 'real[]';
  assert.deepEqual(shape(mine), shape(pg));
  assert.equal(mine.tables.filter((t) => !t.external).length, 15);
});

test('showcase.sql has every relationship kind, the right way round', () => {
  const s = parseSql(sql).schema;
  const rel = Object.fromEntries(relations(s).map((r) => [`${r.from.name}.${r.column.name}`, { to: `${tableLabel(r.to)}.${r.toColumn.name}`, kind: cardinality(r.from, r.column), optional: r.column.nullable }]));
  assert.deepEqual(rel['courses.instructor_id'], { to: 'instructors.id', kind: 'many-to-one', optional: false });
  assert.deepEqual(rel['profiles.user_id'], { to: 'auth.users.id', kind: 'one-to-one', optional: false });
  assert.equal(rel['instructors.profile_id'].kind, 'one-to-one');
  assert.equal(rel['instructor_payouts.instructor_id'].kind, 'one-to-one');
  assert.deepEqual(rel['categories.parent_id'], { to: 'categories.id', kind: 'many-to-one', optional: true });
  assert.equal(rel['comments.reply_to_id'].to, 'comments.id');
  assert.equal(rel['lessons.preview_video_id'].optional, true);
  assert.equal(rel['messages.sender_id'].to, rel['messages.recipient_id'].to);
  for (const k of ['enrollments.student_id', 'enrollments.course_id', 'course_tags.course_id', 'course_tags.tag_id']) assert.equal(rel[k].kind, 'many-to-one', k);
  assert.equal(Object.keys(rel).length, 22);
});

test('showcase.sql regenerates cleanly and the schema doctor finds nothing', async () => {
  const mine = parseSql(sql).schema;
  const out = schemaFile(mine, 'supabase');
  assert.match(out, /create extension if not exists citext;/);
  assert.match(out, /create extension if not exists vector;/);
  const pg = await truth(out.replace('create extension if not exists vector;', '').replace('vector(1536)', 'real[]'));
  assert.equal(pg.tables.filter((t) => !t.external).length, 15);
  assert.deepEqual(lintSchema(mine).map((f) => `${f.level} ${f.text}`), [], 'a sample people learn from has no warnings');
});
