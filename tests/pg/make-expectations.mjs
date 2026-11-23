// For the browser import tests: what the diagram must show for each fixture, taken from the
// oracle (real Postgres for the Postgres fixtures; for SQLite/MySQL the importer, whose
// faithfulness is proven separately in tests/sqlite-mysql-import.test.mjs).
// Usage: node tests/pg/make-expectations.mjs <outDir>

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { parseSql } from '../../src/core/import/ddl.js';
import { CATALOG_QUERY, importCatalog } from '../../src/core/import/catalog.js';
import { expectedDrawing } from '../expect-drawing.mjs';

const out = process.argv[2] || 'tests/e2e/.fixture';
mkdirSync(out, { recursive: true });
const FX = new URL('../fixtures/', import.meta.url);

async function pgTruth(sql) {
  const db = new PGlite();
  await db.exec(`create schema auth; create table auth.users (id uuid primary key, email varchar(255));
    create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;`);
  await db.exec(sql);
  const r = await db.query(CATALOG_QUERY);
  return importCatalog(JSON.stringify(r.rows[0].datavisual_schema)).schema;
}

for (const [name, file, oracle] of [['tasks', 'tasks_app.sql', 'pg'], ['social', 'social_app.sql', 'pg'], ['library', 'library_sqlite.sql', 'parse'], ['shop', 'shop_mysql.sql', 'parse']]) {
  const sql = readFileSync(new URL(file, FX), 'utf8');
  const s = oracle === 'pg' ? await pgTruth(sql) : parseSql(sql).schema;
  writeFileSync(`${out}/expect-${name}.json`, JSON.stringify(expectedDrawing(s), null, 1));
  writeFileSync(`${out}/${file}`, sql);
}
console.log('expectations written to', out);
