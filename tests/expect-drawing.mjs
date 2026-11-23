// What the canvas must draw for a schema that is known to be the truth (from Postgres or
// SQLite). Written independently of render-svg.js: it states the rules, not the code.
//   PK on primary-key columns · FK on references · UQ when unique alone ·
//   U1, U2… when unique only together (numbered by first column position, then name) ·
//   IX when only indexed · "?" when the column may be NULL (never on PK) ·
//   lines labelled childEnd-parentEnd: N-1 for one-to-many, 1-1 for one-to-one.

import { relations } from '../src/core/model.js';

export function expectedDrawing(s) {
  const cols = {};
  for (const t of s.tables.filter((x) => !x.external)) {
    const pos = (id) => t.columns.findIndex((c) => c.id === id);
    const groups = t.indexes.filter((i) => i.unique && i.columnIds.length > 1)
      .sort((a, b) => Math.min(...a.columnIds.map(pos)) - Math.min(...b.columnIds.map(pos)) || String(a.name).localeCompare(String(b.name)));
    for (const c of t.columns) {
      const b = [];
      if (c.pk) b.push('PK');
      if (c.fk) b.push('FK');
      const singleUnique = c.unique || t.indexes.some((i) => i.unique && i.columnIds.length === 1 && i.columnIds[0] === c.id);
      const g = groups.findIndex((i) => i.columnIds.includes(c.id));
      if (singleUnique) b.push('UQ');
      else if (g >= 0) b.push(`U${g + 1}`);
      else if (!c.pk && t.indexes.some((i) => i.columnIds.includes(c.id))) b.push('IX');
      cols[`${t.name}.${c.name}`] = { badges: b.sort().join(' '), nullable: c.nullable && !c.pk, type: c.type };
    }
  }
  const edges = {};
  for (const r of relations(s)) {
    const one = r.column.unique || (r.column.pk && r.from.columns.filter((c) => c.pk).length === 1)
      || r.from.indexes.some((i) => i.unique && i.columnIds.length === 1 && i.columnIds[0] === r.column.id);
    edges[`${r.from.name}.${r.column.name}`] = `${one ? '1' : 'N'}-1`;
  }
  return { tables: s.tables.filter((t) => !t.external).map((t) => t.name).sort(), cols, edges };
}
