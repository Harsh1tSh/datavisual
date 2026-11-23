// Run .sql files, in order, in a fresh real Postgres (PGlite, with Supabase's auth schema).
// Prints JSON: { ok, tables, error? }. Used by the browser tests to prove downloaded files run.
// Usage: node tests/pg/run-migrations.mjs a.sql b.sql …

import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
await db.exec(`create schema auth; create table auth.users (id uuid primary key, email varchar(255));
  create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;`);
try {
  for (const f of process.argv.slice(2)) await db.exec(readFileSync(f, 'utf8'));
  const r = await db.query("select table_name from information_schema.tables where table_schema = 'public' order by 1");
  const fk = await db.query("select count(*)::int n from information_schema.table_constraints where table_schema = 'public' and constraint_type = 'FOREIGN KEY'");
  console.log(JSON.stringify({ ok: true, tables: r.rows.map((x) => x.table_name), foreignKeys: fk.rows[0].n }));
} catch (err) {
  console.log(JSON.stringify({ ok: false, error: err.message }));
}
