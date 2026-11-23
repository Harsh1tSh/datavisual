// Constraint and index names. Postgres never renames a constraint when its table or column
// is renamed, so names are frozen the first time a version is saved (see freezeNames) and
// later migrations drop by the recorded name. Unsaved objects get Postgres-style defaults.

import { clone } from './model.js';

const MAX_IDENT = 63; // Postgres silently truncates longer names, which breaks later DROPs.
const cut = (s) => (s.length > MAX_IDENT ? s.slice(0, MAX_IDENT) : s);

export const defaultPkName = (t) => cut(`${t.name}_pkey`);
export const defaultUniqueName = (t, c) => cut(`${t.name}_${c.name}_key`);
export const defaultFkName = (t, c) => cut(`${t.name}_${c.name}_fkey`);
export const defaultCheckName = (t, n) => cut(`${t.name}_check${n > 1 ? n : ''}`);

export function defaultIndexName(t, columnNames, unique) {
  return cut(`${t.name}_${columnNames.join('_')}_${unique ? 'key' : 'idx'}`);
}

/** A copy of the schema in which every constraint and index has a name. */
export function withNames(schema) {
  const s = clone(schema);
  const taken = new Set();
  const claim = (name) => {
    let n = name, i = 2;
    while (taken.has(n)) n = cut(`${name.slice(0, MAX_IDENT - 3)}${i++}`);
    taken.add(n);
    return n;
  };
  // Existing names are claimed first so new defaults never collide with them.
  for (const t of s.tables) {
    if (t.pkName) taken.add(t.pkName);
    for (const c of t.columns) {
      if (c.uniqueName) taken.add(c.uniqueName);
      if (c.fk?.name) taken.add(c.fk.name);
    }
    for (const i of t.indexes) if (i.name) taken.add(i.name);
    for (const k of t.checks || []) if (k.name) taken.add(k.name);
  }
  for (const t of s.tables) {
    if (!t.pkName && t.columns.some((c) => c.pk)) t.pkName = claim(defaultPkName(t));
    for (const c of t.columns) {
      if (c.unique && !c.uniqueName) c.uniqueName = claim(defaultUniqueName(t, c));
      if (c.fk && !c.fk.name) c.fk.name = claim(defaultFkName(t, c));
    }
    for (const i of t.indexes) {
      if (i.name) continue;
      const cols = i.columnIds.map((id) => t.columns.find((c) => c.id === id)?.name).filter(Boolean);
      i.name = claim(defaultIndexName(t, cols, i.unique));
    }
    let n = 0;
    for (const k of t.checks || []) {
      n++;
      if (!k.name) k.name = claim(defaultCheckName(t, n));
    }
  }
  return s;
}

/**
 * Copy the names a saved snapshot settled on back into the draft, so the draft's existing
 * objects keep their real database names from now on.
 */
export function freezeNames(draft, named) {
  for (const t of draft.tables) {
    const nt = named.tables.find((x) => x.id === t.id);
    if (!nt) continue;
    t.pkName = nt.pkName;
    for (const c of t.columns) {
      const nc = nt.columns.find((x) => x.id === c.id);
      if (!nc) continue;
      c.uniqueName = nc.uniqueName;
      if (c.fk && nc.fk) c.fk.name = nc.fk.name;
    }
    for (const i of t.indexes) i.name = nt.indexes.find((x) => x.id === i.id)?.name ?? i.name;
    for (const k of t.checks || []) k.name = (nt.checks || []).find((x) => x.id === k.id)?.name ?? k.name;
  }
  return draft;
}
