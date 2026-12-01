// Edits shared by the canvas, inspector and doctor.

import { S, edit, select } from './state.js';
import { newColumn, newIndex, authUsersTable } from '../core/model.js';
import { normalizeType } from '../core/types.js';
import { refType } from '../core/relate.js';
import { makeRoom } from '../core/layout.js';

export { refType } from '../core/relate.js';

/** Copy a table with fresh ids (constraint names reset, relationships kept). */
export function duplicateTable(tableId) {
  let copyId;
  edit((d) => {
    const t = d.tables.find((x) => x.id === tableId);
    const c = JSON.parse(JSON.stringify(t));
    const map = new Map();
    const rid = (p) => `${p}_${Math.random().toString(36).slice(2, 12)}`;
    c.id = rid('t');
    copyId = c.id;
    let n = `${t.name}_copy`, i = 2;
    while (d.tables.some((o) => o.name === n && o.schema === t.schema)) n = `${t.name}_copy_${i++}`;
    c.name = n; c.x += 40; c.y += 40; c.pkName = null; c.external = false;
    for (const col of c.columns) { const id = rid('c'); map.set(col.id, id); col.id = id; col.uniqueName = null; if (col.fk) col.fk.name = null; }
    c.indexes = c.indexes.map((ix) => ({ ...ix, id: rid('i'), name: null, columnIds: ix.columnIds.map((x) => map.get(x)) }));
    c.checks = (c.checks || []).map((k) => ({ ...k, id: rid('k'), name: null }));
    d.tables.push(c);
  });
  select(copyId);
}

export const PRESETS = [
  { id: 'uuid-id', label: 'id · uuid', make: () => newColumn({ name: 'id', type: 'uuid', pk: true, nullable: false, default: 'gen_random_uuid()' }) },
  { id: 'bigint-id', label: 'id · bigint identity', make: () => newColumn({ name: 'id', type: 'bigint', pk: true, nullable: false, identity: 'by default' }) },
  { id: 'created', label: 'created_at', make: () => newColumn({ name: 'created_at', type: 'timestamptz', nullable: false, default: 'now()' }) },
  { id: 'updated', label: 'updated_at', make: () => newColumn({ name: 'updated_at', type: 'timestamptz', nullable: false, default: 'now()' }) },
  { id: 'user', label: 'user_id → auth.users', make: null },
];

/** Add a preset column to a table; "user_id" also adds auth.users if it isn't there. */
export function addPreset(tableId, presetId) {
  let newId;
  edit((s) => {
    const t = s.tables.find((x) => x.id === tableId);
    if (presetId === 'user') {
      let users = s.tables.find((x) => x.schema === 'auth' && x.name === 'users');
      if (!users) { users = authUsersTable({ x: t.x - 320, y: t.y }); s.tables.push(users); }
      const c = newColumn({ name: 'user_id', type: 'uuid', nullable: false });
      c.fk = { tableId: users.id, columnId: users.columns[0].id, onDelete: 'cascade', onUpdate: 'no action', name: null };
      t.columns.push(c);
      newId = c.id;
      return;
    }
    const c = PRESETS.find((p) => p.id === presetId).make();
    if (c.pk) for (const o of t.columns) o.pk = false;
    let name = c.name, i = 2;
    while (t.columns.some((o) => o.name === name)) name = `${c.name}_${i++}`;
    c.name = name;
    if (c.pk) t.columns.unshift(c); else t.columns.push(c);
    newId = c.id;
    makeRoom(s, tableId);
  });
  return newId;
}

/** One-click fixes offered by the doctor. */
export function applyFix(issue) {
  edit((s) => {
    const t = s.tables.find((x) => x.id === issue.tableId);
    const c = t?.columns.find((x) => x.id === issue.columnId);
    switch (issue.fix) {
      case 'enable-rls': t.rls = true; break;
      case 'add-pk': t.columns.unshift(newColumn({ name: t.columns.some((x) => x.name === 'id') ? 'row_id' : 'id', type: 'bigint', pk: true, nullable: false, identity: 'by default' })); break;
      case 'use-jsonb': c.type = c.type.replace(/^json\b/, 'jsonb'); break;
      case 'use-timestamptz': c.type = 'timestamptz'; break;
      case 'add-fk-index': t.indexes.push(newIndex({ columnIds: [c.id] })); break;
      case 'match-fk-type': {
        const rt = s.tables.find((x) => x.id === c.fk.tableId);
        c.type = refType(rt.columns.find((x) => x.id === c.fk.columnId));
        break;
      }
      case 'quote-default': c.default = `'${String(c.default).trim().replace(/'/g, "''")}'`; break;
      case 'no-set-null': c.fk.onDelete = 'cascade'; if (c.fk.onUpdate === 'set null') c.fk.onUpdate = 'no action'; break;
      case 'no-identity': c.identity = ''; break;
      case 'not-null': c.nullable = false; break;
      default:
    }
  });
}

export function fixAll(issues) {
  for (const i of issues) if (i.fix) applyFix(i);
}
