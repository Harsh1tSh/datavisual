import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shopV1, shopV2, shopV3, shape } from './helpers.mjs';
import { newProject, clone, emptySchema } from '../src/core/model.js';
import { withNames } from '../src/core/names.js';
import { migrationFile } from '../src/core/sqlgen.js';
import { pending, saveVersion, discardDraft, projectFromMigrations, projectFromSchema, migrationsZip, backupJson, restoreBackup, versionFileName } from '../src/core/project.js';
import { lintSchema } from '../src/core/lint.js';
import { schemaMarkdown } from '../src/core/context.js';
import { autoLayout } from '../src/core/layout.js';
import { cardSize } from '../src/core/geometry.js';

test('save versions: v1 is the full create, v2 only the delta, files frozen', () => {
  const p = newProject('Shop');
  p.draft = shopV1();
  assert.ok(pending(p).ops.length > 5);
  const v1 = saveVersion(p, 'init', new Date('2026-11-23T09:00:00Z'));
  assert.match(v1.files.supabase.up, /create table public\.profiles/);
  assert.equal(pending(p).ops.length, 0, 'nothing pending after save');
  assert.equal(versionFileName(p, v1), '20261123090000_init.sql');

  p.draft = shopV2(p.draft);
  const v2 = saveVersion(p, 'reviews', new Date('2026-11-24T09:00:00Z'));
  assert.ok(!/create table public\.profiles/.test(v2.files.supabase.up), 'v2 does not recreate');
  assert.match(v2.files.supabase.up, /rename column display_name to full_name/);
  const frozen = v2.files.postgres.up;
  p.draft = shopV3(p.draft);
  saveVersion(p, 'tidy');
  assert.equal(p.versions[1].files.postgres.up, frozen, 'old files never change');
});

test('discard restores the last saved version', () => {
  const p = newProject('x');
  p.draft = shopV1();
  saveVersion(p, 'init');
  p.draft.tables.pop();
  assert.ok(pending(p).ops.length);
  discardDraft(p);
  assert.equal(pending(p).ops.length, 0);
});

test('open existing migrations → versions marked applied, next save is just the delta', () => {
  const S1 = withNames(shopV1());
  const S2 = withNames(shopV2(S1));
  const files = [
    { name: '20261101000000_init.sql', text: migrationFile(emptySchema(), S1, 'supabase').text },
    { name: '20261110000000_reviews.sql', text: migrationFile(S1, S2, 'supabase').text },
  ];
  const { project: p } = projectFromMigrations('Imported', files, 'supabase');
  assert.equal(p.versions.length, 2);
  assert.ok(p.versions.every((v) => v.baseline));
  assert.equal(versionFileName(p, p.versions[1]), '20261110000000_reviews.sql');
  assert.equal(p.versions[0].files.supabase.up, files[0].text, 'original SQL kept byte for byte');
  assert.equal(pending(p).ops.length, 0);
  assert.deepEqual(shape(p.draft), shape(S2));
  assert.ok(p.draft.tables.every((t) => t.x > 0 || t.y > 0), 'laid out');
  // Edit and save: only the change.
  p.draft.tables.find((t) => t.name === 'reviews').columns.push({ id: 'c_new', name: 'title', type: 'text', nullable: true, pk: false, unique: false, identity: '', default: '', comment: '', fk: null });
  const v3 = saveVersion(p, 'review titles');
  assert.match(v3.files.supabase.up, /alter table public\.reviews add column title text;/);
  assert.ok(!/create table/.test(v3.files.supabase.up));
});

test('projectFromSchema makes a baseline version', () => {
  const p = projectFromSchema('From DB', shopV1(), 'supabase');
  assert.equal(p.versions.length, 1);
  assert.ok(p.versions[0].baseline);
  assert.equal(pending(p).ops.length, 0);
});

test('zip has the migrations folder, downs apart, schema and context', () => {
  const p = newProject('Shop');
  p.draft = shopV1();
  saveVersion(p, 'init');
  const zip = migrationsZip(p, 'supabase');
  const text = new TextDecoder('latin1').decode(zip);
  assert.ok(text.startsWith('PK'));
  assert.match(text, /supabase\/migrations\/\d{14}_init\.sql/);
  assert.match(text, /down\/\d{14}_init\.down\.sql/);
  assert.match(text, /SCHEMA\.md/);
});

test('backup round-trips and refuses other files', () => {
  const p = newProject('Shop');
  p.draft = shopV1();
  saveVersion(p, 'init');
  const r = restoreBackup(backupJson(p));
  assert.notEqual(r.id, p.id);
  assert.deepEqual(r.versions, p.versions);
  assert.throws(() => restoreBackup('{"hello":1}'), /not a DataVisual backup/);
});

test('doctor flags real problems', () => {
  const s = clone(shopV1());
  s.tables.find((t) => t.name === 'products').rls = false;
  s.tables.find((t) => t.name === 'order_items').columns[2].fk = null;
  const issues = lintSchema(s, 'supabase');
  const ids = issues.map((i) => i.id);
  assert.ok(ids.includes('rls-off'));
  assert.ok(issues.some((i) => i.id === 'fk-index' && /order_items\.product_id/.test(i.text)), 'second PK column is not indexed');
  assert.ok(!issues.some((i) => i.id === 'fk-index' && /orders\.profile_id/.test(i.text)), 'indexed FK passes');
  const t = s.tables.find((x) => x.name === 'orders');
  t.columns[1].type = 'bigint';
  assert.ok(lintSchema(s).some((i) => i.id === 'fk-type'));
});

test('context markdown names every table, relation and enum', () => {
  const md = schemaMarkdown(shopV1(), { project: 'Shop', date: new Date('2026-11-23') });
  for (const s of ['### profiles', '### orders', '`order_status`', '→ `auth.users.id` (on delete cascade)', '```mermaid', 'erDiagram']) assert.ok(md.includes(s), s);
});

test('auto-layout puts parents left of children with no overlaps', () => {
  const s = shopV1();
  autoLayout(s);
  const by = (n) => s.tables.find((t) => t.name === n);
  assert.ok(by('users').x < by('profiles').x);
  assert.ok(by('profiles').x < by('orders').x);
  assert.ok(by('orders').x < by('order_items').x);
  for (const a of s.tables) for (const b of s.tables) {
    if (a === b) continue;
    const A = cardSize(a), B = cardSize(b);
    const overlap = a.x < b.x + B.w && b.x < a.x + A.w && a.y < b.y + B.h && b.y < a.y + A.h;
    assert.ok(!overlap, `${a.name} overlaps ${b.name}`);
  }
});

test('a growing table pushes the tables below it down instead of covering them', async () => {
  const { makeRoom } = await import('../src/core/layout.js');
  const { newTable, newColumn } = await import('../src/core/model.js');
  const s = { tables: [newTable({ name: 'a', x: 0, y: 0 }), newTable({ name: 'b', x: 0, y: 120 }), newTable({ name: 'c', x: 0, y: 240 }), newTable({ name: 'side', x: 600, y: 100 })], enums: [] };
  for (let i = 0; i < 8; i++) s.tables[0].columns.push(newColumn({ name: `c${i}` }));
  makeRoom(s, s.tables[0].id);
  const [a, b, c, side] = s.tables;
  assert.ok(b.y >= a.y + cardSize(a).h, 'b moved below a');
  assert.ok(c.y >= b.y + cardSize(b).h, 'c moved below b (cascade)');
  assert.equal(side.y, 100, 'tables beside it are left alone');
});
