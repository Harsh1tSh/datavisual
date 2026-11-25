// "Open existing migrations": sort a folder of .sql files and replay them in order.
// Each file yields a snapshot, so the files become the project's saved versions.

import { applySql } from './ddl.js';
import { clone, emptySchema } from '../model.js';

const key = (f) => (f.path || f.name || '').replace(/\\/g, '/');

/** Natural order on the path: 0002 < 0010 < 20240101…; down/rollback files are dropped. */
export function sortMigrationFiles(files) {
  return files
    .filter((f) => !/(^|[._/-])(down|rollback|undo)\.sql$/i.test(key(f)))
    .slice()
    .sort((a, b) => key(a).localeCompare(key(b), 'en', { numeric: true }));
}

/**
 * Which database a folder of migrations is for, from what's in it. Supabase only when there is
 * something Supabase-specific (its folder, auth schema, policies or RLS); otherwise plain
 * PostgreSQL, whose projects aren't warned about row level security.
 */
export function guessDialect(files) {
  // Comments often quote names in backticks (Markdown habit), so look at code only.
  const all = files.map((f) => f.text).join('\n').replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  if (files.some((f) => /(^|\/)supabase\//i.test(key(f))) || /\bauth\.(users|uid|jwt|role)\b|\bcreate policy\b|\benable row level security\b|\bstorage\.buckets\b/i.test(all)) return 'supabase';
  if (/\bengine\s*=\s*\w+|\bauto_increment\b|`\w+`/i.test(all)) return 'mysql';
  if (/\bautoincrement\b|\bpragma\b|\bwithout rowid\b/i.test(all)) return 'sqlite';
  return 'postgres';
}

/** files: [{ name, path?, text }] → { steps: [{ name, text, schema, skipped, notes, applied }], schema } */
export function replayMigrations(files, start = emptySchema()) {
  let schema = clone(start);
  const steps = [];
  for (const f of sortMigrationFiles(files)) {
    const r = applySql(schema, f.text);
    schema = r.schema;
    steps.push({ name: f.name, text: f.text, schema: clone(schema), skipped: r.skipped, notes: r.notes, applied: r.applied });
  }
  return { steps, schema };
}
