// Guarded ("safe to re-run") migrations folders, with real Postgres as the oracle.
// Fixture: tests/fixtures/guarded — enums and FKs inside DO blocks, ELSE-branch DDL, dynamic
// EXECUTE, partial and GIN indexes, a check dropped and re-added unchanged, a composite
// UNIQUE constraint dropped later, and a uuid_generate_v4() default.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import { shape } from '../helpers.mjs';
import { replayMigrations, sortMigrationFiles } from '../../src/core/import/replay.js';
import { CATALOG_QUERY, importCatalog } from '../../src/core/import/catalog.js';
import { projectFromMigrations } from '../../src/core/project.js';
import { migrationFile, schemaFile } from '../../src/core/sqlgen.js';
import { emptySchema } from '../../src/core/model.js';

const dir = new URL('../fixtures/guarded/', import.meta.url);
const files = sortMigrationFiles(readdirSync(dir).filter((f) => f.endsWith('.sql')).map((name) => ({ name, text: readFileSync(new URL(name, dir), 'utf8') })));
const fresh = () => new PGlite({ extensions: { uuid_ossp } });
async function truth(db) {
  const r = await db.query(CATALOG_QUERY);
  const t = importCatalog(JSON.stringify(r.rows[0].datavisual_schema));
  assert.deepEqual(t.skipped, []);
  return t.schema;
}

test('DO blocks: enums, guarded columns and late foreign keys are read; ELSE branches are not', () => {
  const { schema } = replayMigrations(files);
  assert.deepEqual(schema.enums.map((e) => [e.name, e.values]), [['loan_status', ['Open', 'Returned', 'Lost']]]);
  const t = (n) => schema.tables.find((x) => x.name === n);
  const fk = (tn, cn) => { const c = t(tn).columns.find((x) => x.name === cn); return c.fk && `${schema.tables.find((x) => x.id === c.fk.tableId).name} ${c.fk.onDelete}`; };
  assert.equal(fk('loan', 'member_id'), 'member cascade');
  assert.equal(fk('loan', 'payment_ref'), 'payment set null');
  assert.ok(t('member').columns.some((c) => c.name === 'last_seen_at'));
  assert.ok(!t('member').columns.some((c) => c.name === 'last_seen_backup'), 'ELSE branch must not run');
  const ix = Object.fromEntries(t('book').indexes.map((i) => [i.name, i]));
  assert.equal(ix.idx_book_tags.using, 'gin');
  assert.equal(ix.uq_book_latest.where, 'is_latest = true');
  assert.ok(!ix.uq_book_shelf_edition, 'dropped composite unique is gone');
});

test('the report says why each statement was skipped, and nothing is a false alarm', () => {
  const r = replayMigrations(files);
  const cats = r.steps.map((s) => s.skipped.map((k) => k.category).sort().join(' '));
  assert.deepEqual(cats, ['code code code data extension', 'data dynamic', '']);
  assert.deepEqual(r.steps.flatMap((s) => s.notes).filter((n) => !/ELSE branch or loop/.test(n)), [], 'no "not found" notes for DROP … IF EXISTS');
  assert.equal(r.steps[1].notes.length, 1, 'the ELSE-branch column is reported once');
});

test('after every file, the design equals what Postgres has after the same files', async () => {
  const r = replayMigrations(files);
  const db = fresh();
  for (let i = 0; i < files.length; i++) {
    await db.exec(files[i].text);
    assert.deepEqual(shape(r.steps[i].schema), shape(await truth(db)), `differs after ${files[i].name}`);
  }
});

for (const dialect of ['postgres', 'supabase']) {
  test(`${dialect}: generated files run in Postgres: schema.sql, every up in order, every down back to empty`, async () => {
    const { project } = projectFromMigrations('x', files, dialect);
    const ref = fresh();
    for (const f of files) await ref.exec(f.text);
    const full = fresh();
    await full.exec(schemaFile(project.draft, dialect));
    assert.deepEqual(shape(await truth(full)), shape(await truth(ref)), 'schema.sql');

    const db = fresh();
    const step = fresh();
    let prev = emptySchema();
    for (let i = 0; i < project.versions.length; i++) {
      await step.exec(files[i].text);
      await db.exec(migrationFile(prev, project.versions[i].snapshot, dialect).text);
      assert.deepEqual(shape(await truth(db)), shape(await truth(step)), `up ${files[i].name}`);
      prev = project.versions[i].snapshot;
    }
    for (let i = project.versions.length - 1; i >= 0; i--) {
      const before = i ? project.versions[i - 1].snapshot : emptySchema();
      await db.exec(migrationFile(project.versions[i].snapshot, before, dialect).text);
      assert.deepEqual(shape(await truth(db)), shape(before), `down ${files[i].name}`);
    }
  });

  test(`${dialect}: re-declaring a check unchanged is not a change, so no version shows a warning`, () => {
    const { project } = projectFromMigrations('x', files, dialect);
    assert.deepEqual(project.versions.map((v) => v.files[dialect].warnings), [[], [], []]);
    assert.doesNotMatch(migrationFile(project.versions[1].snapshot, project.versions[2].snapshot, dialect).text, /chk_book_edition/);
  });
}

test('extensions needed by default functions come first in generated Postgres files', () => {
  const { project } = projectFromMigrations('x', files, 'postgres');
  const sql = schemaFile(project.draft, 'postgres');
  assert.match(sql, /create extension if not exists "uuid-ossp";[\s\S]*uuid_generate_v4\(\)/);
});
