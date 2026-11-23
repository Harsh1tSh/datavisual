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
