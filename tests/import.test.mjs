import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shopV1, shopV2, shopV3, shape } from './helpers.mjs';
import { emptySchema } from '../src/core/model.js';
import { withNames } from '../src/core/names.js';
import { migrationFile, schemaFile } from '../src/core/sqlgen.js';
import { applySql, parseSql } from '../src/core/import/ddl.js';
import { replayMigrations, sortMigrationFiles } from '../src/core/import/replay.js';

const S1 = withNames(shopV1());
const S2 = withNames(shopV2(S1));
const S3 = withNames(shopV3(S2));
const same = (a, b, msg) => assert.deepEqual(shape(a), shape(b), msg);

test('import round-trips the generator: full schema → parse → same design', () => {
  const { schema, skipped } = parseSql(schemaFile(S3, 'postgres'));
  assert.deepEqual(skipped, []);
  same(schema, S3);
});

test('replaying a generated migrations folder gives the design and its history', () => {
  const files = [
    { name: '20261101000000_init.sql', text: migrationFile(emptySchema(), S1, 'supabase').text },
    { name: '20261110000000_reviews.sql', text: migrationFile(S1, S2, 'supabase').text },
    { name: '20261120000000_tidy.sql', text: migrationFile(S2, S3, 'supabase').text },
  ];
  const r = replayMigrations(files.slice().reverse()); // order must come from the names
  assert.deepEqual(r.steps.map((s) => s.name), files.map((f) => f.name));
  for (const s of r.steps) assert.deepEqual(s.skipped, [], s.name);
  same(r.steps[0].schema, S1, 'after file 1');
  same(r.steps[1].schema, S2, 'after file 2');
  same(r.steps[2].schema, S3, 'after file 3');
  // Ids are stable across steps, so later diffs see renames, not drop + add.
  const t1 = r.steps[0].schema.tables.find((t) => t.name === 'products');
  const t2 = r.steps[1].schema.tables.find((t) => t.name === 'catalog_items');
  assert.equal(t1.id, t2.id);
});

test('sorts Supabase, numbered and Prisma-style names', () => {
  const names = ['0010_b.sql', '0002_a.sql', '20250101000000_x.sql', '20240101000000_y.sql'];
  assert.deepEqual(sortMigrationFiles(names.map((name) => ({ name }))).map((f) => f.name),
    ['0002_a.sql', '0010_b.sql', '20240101000000_y.sql', '20250101000000_x.sql']);
  const prisma = [{ name: '20240202_add/migration.sql', path: 'migrations/20240202_add/migration.sql' }, { name: '20240101_init/migration.sql', path: 'migrations/20240101_init/migration.sql' }];
  assert.deepEqual(sortMigrationFiles(prisma).map((f) => f.name), ['20240101_init/migration.sql', '20240202_add/migration.sql']);
});

test('reads a hand-written Supabase migration with policies, functions and triggers', () => {
  const sql = `
    create extension if not exists "uuid-ossp";
    create type public.role as enum ('admin', 'member');
    create table public.teams (
      id uuid primary key default uuid_generate_v4(),
      name text not null check (char_length(name) > 2),
      created_at timestamp with time zone default timezone('utc'::text, now()) not null
    );
    create table public.members (
      team_id uuid references public.teams on delete cascade,
      user_id uuid references auth.users (id) on delete cascade,
      role public.role not null default 'member'::public.role,
      primary key (team_id, user_id)
    );
    create index members_user_idx on public.members using btree (user_id);
    alter table public.members enable row level security;
    create policy "Members can read" on public.members for select using (auth.uid() = user_id);
    create function public.handle_new_user() returns trigger language plpgsql security definer as $$
      begin insert into public.members (user_id) values (new.id); return new; end; $$;
    comment on table public.teams is 'Workspaces';
  `;
  const { schema, skipped, notes } = parseSql(sql);
  const teams = schema.tables.find((t) => t.name === 'teams');
  const members = schema.tables.find((t) => t.name === 'members');
  const users = schema.tables.find((t) => t.name === 'users');
  assert.ok(users?.external, 'auth.users becomes an external table');
  assert.equal(teams.comment, 'Workspaces');
  assert.equal(teams.columns[2].type, 'timestamptz');
  assert.equal(teams.checks.length, 1);
  assert.deepEqual(members.columns.filter((c) => c.pk).map((c) => c.name), ['team_id', 'user_id']);
  assert.equal(members.columns[0].fk.tableId, teams.id, 'REFERENCES without a column points at the PK');
  assert.equal(members.columns[1].fk.onDelete, 'cascade');
  assert.equal(members.columns[2].type, 'role');
  assert.equal(members.columns[2].default, "'member'");
  assert.equal(members.rls, true);
  assert.equal(members.indexes[0].name, 'members_user_idx');
  assert.deepEqual(skipped.map((s) => s.kind).sort(), ['CREATE EXTENSION', 'CREATE FUNCTION', 'CREATE POLICY']);
  assert.ok(notes.some((n) => /auth\.users/.test(n)));
});

test('reads a MySQL dump', () => {
  const sql = "CREATE TABLE `users` (\n  `id` int(11) unsigned NOT NULL AUTO_INCREMENT,\n  `email` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,\n  `plan` enum('free','pro') NOT NULL DEFAULT 'free',\n  `is_admin` tinyint(1) NOT NULL DEFAULT '0',\n  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,\n  PRIMARY KEY (`id`),\n  UNIQUE KEY `users_email_unique` (`email`),\n  KEY `users_plan_idx` (`plan`)\n) ENGINE=InnoDB AUTO_INCREMENT=5 DEFAULT CHARSET=utf8mb4 COMMENT='People';\n"
    + 'CREATE TABLE `posts` (`id` bigint NOT NULL AUTO_INCREMENT PRIMARY KEY, `user_id` int unsigned NOT NULL, CONSTRAINT `posts_user_fk` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE);\n'
    + 'ALTER TABLE `posts` ADD COLUMN `title` varchar(200) NOT NULL AFTER `user_id`;\n'
    + 'ALTER TABLE `posts` MODIFY `title` text;';
  const { schema, skipped } = parseSql(sql);
  assert.deepEqual(skipped, []);
  const u = schema.tables.find((t) => t.name === 'users');
  const p = schema.tables.find((t) => t.name === 'posts');
  assert.equal(u.comment, 'People');
  assert.equal(u.columns[0].identity, 'by default');
  assert.equal(u.columns[0].type, 'integer');
  assert.equal(u.columns[2].type, 'users_plan');
  assert.deepEqual(schema.enums[0].values, ['free', 'pro']);
  assert.equal(u.columns[3].type, 'boolean');
  assert.equal(u.columns[4].type, 'timestamp');
  assert.equal(u.columns[1].uniqueName, 'users_email_unique');
  assert.equal(u.indexes[0].name, 'users_plan_idx');
  assert.equal(p.columns[1].fk.name, 'posts_user_fk');
  assert.equal(p.columns.find((c) => c.name === 'title').type, 'text');
  assert.equal(p.columns.find((c) => c.name === 'title').nullable, true);
});

test('reads SQLite DDL', () => {
  const { schema, skipped } = parseSql(`CREATE TABLE notes (id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL, tag_id INTEGER REFERENCES tags(id));
    CREATE TABLE IF NOT EXISTS tags (id INTEGER PRIMARY KEY, label TEXT UNIQUE);`);
  assert.deepEqual(skipped, []);
  const n = schema.tables.find((t) => t.name === 'notes');
  assert.equal(n.columns[0].identity, 'by default');
  assert.equal(n.columns[2].fk.tableId, schema.tables.find((t) => t.name === 'tags').id, 'forward reference resolves');
});

test('alter statements replay: rename, type, drop, constraint changes', () => {
  let s = parseSql('create table a (id int primary key, x text, y int);').schema;
  s = applySql(s, `alter table a rename column x to label;
    alter table a alter column y type bigint using y::bigint, alter column y set not null;
    alter table a add constraint a_label_key unique (label);
    alter table a rename to things;
    alter table things drop constraint a_label_key;
    alter table things drop column y;`).schema;
  const t = s.tables[0];
  assert.equal(t.name, 'things');
  assert.deepEqual(t.columns.map((c) => c.name), ['id', 'label']);
  assert.equal(t.columns[1].unique, false);
});

test('statements it cannot read are reported, not lost', () => {
  const r = parseSql('create table a (id int); create view v as select 1; alter table a frobnicate;');
  assert.deepEqual(r.skipped.map((s) => s.kind), ['CREATE VIEW']);
  assert.equal(r.schema.tables.length, 1);
});

test('a migrations folder is opened for the database it was written for', async () => {
  const { guessDialect } = await import('../src/core/import/replay.js');
  const { readFileSync, readdirSync } = await import('node:fs');
  const dir = new URL('./fixtures/guarded/', import.meta.url);
  const guarded = readdirSync(dir).map((name) => ({ name, text: readFileSync(new URL(name, dir), 'utf8') }));
  assert.equal(guessDialect(guarded), 'postgres', 'plain Postgres, even with DO blocks and uuid-ossp');
  assert.equal(guessDialect([{ name: 'a.sql', path: 'app/supabase/migrations/a.sql', text: 'create table t (id int);' }]), 'supabase');
  assert.equal(guessDialect([{ name: 'a.sql', text: 'create table p (id uuid references auth.users);' }]), 'supabase');
  assert.equal(guessDialect([{ name: 'a.sql', text: 'CREATE TABLE `t` (id int AUTO_INCREMENT) ENGINE=InnoDB;' }]), 'mysql');
  assert.equal(guessDialect([{ name: 'a.sql', text: 'create table t (id integer primary key autoincrement);' }]), 'sqlite');
  assert.equal(guessDialect([{ name: 'a.sql', text: '-- a route cannot live on `truck`, see `trip`' + String.fromCharCode(10) + '/* `x` */ create table trip (id serial primary key);' }]), 'postgres', 'backticks in comments are not MySQL');
});
