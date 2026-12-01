// Schema data model: factories, lookups and small pure helpers.
// Every table, column, enum, index and check has a stable id so the diff can tell a
// rename from a drop + add. Positions and colours are ignored by the diff.

export function uid(prefix = 'x') {
  const rand = globalThis.crypto?.randomUUID
    ? globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 12)
    : Math.random().toString(36).slice(2, 14);
  return `${prefix}_${rand}`;
}

export const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

export const emptySchema = () => ({ tables: [], enums: [] });

export function newColumn(p = {}) {
  return {
    id: p.id || uid('c'),
    name: p.name ?? 'column',
    type: p.type ?? 'text',
    nullable: p.nullable ?? true,
    pk: p.pk ?? false,
    unique: p.unique ?? false,
    uniqueName: p.uniqueName ?? null,
    identity: p.identity ?? '', // '' | 'by default' | 'always'
    default: p.default ?? '',
    comment: p.comment ?? '',
    fk: p.fk ? { onDelete: 'no action', onUpdate: 'no action', name: null, ...p.fk } : null,
  };
}

export function newTable(p = {}) {
  const columns = p.columns ?? [
    newColumn({ name: 'id', type: 'bigint', pk: true, nullable: false, identity: 'by default' }),
    newColumn({ name: 'created_at', type: 'timestamptz', nullable: false, default: 'now()' }),
  ];
  return {
    id: p.id || uid('t'),
    name: p.name ?? 'new_table',
    schema: p.schema ?? 'public',
    comment: p.comment ?? '',
    color: p.color ?? '',
    x: p.x ?? 0,
    y: p.y ?? 0,
    rls: p.rls ?? false,
    external: p.external ?? false,
    pkName: p.pkName ?? null,
    columns: columns.map((c) => newColumn(c)),
    indexes: (p.indexes ?? []).map(newIndex),
    checks: (p.checks ?? []).map(newCheck),
    notes: p.notes ?? '',
  };
}

export function newIndex(p = {}) {
  return {
    id: p.id || uid('i'),
    name: p.name ?? null,
    columnIds: p.columnIds ?? [],
    unique: p.unique ?? false,
    constraint: p.constraint ?? false, // true when it came from a UNIQUE constraint
    where: p.where ?? '', // partial index condition, e.g. "is_latest = true"
    using: p.using ?? '', // index method other than btree: gin, gist, hash, brin…
  };
}

export function newCheck(p = {}) {
  return { id: p.id || uid('k'), name: p.name ?? null, expr: p.expr ?? '' };
}

export function newEnum(p = {}) {
  return { id: p.id || uid('e'), name: p.name ?? 'new_enum', schema: p.schema ?? 'public', values: p.values ?? [] };
}

export function newProject(name = 'Untitled project') {
  const now = new Date().toISOString();
  return {
    id: uid('p'),
    name,
    createdAt: now,
    updatedAt: now,
    settings: { dialect: 'supabase', fileNaming: 'supabase', wrapInTransaction: false },
    draft: emptySchema(),
    versions: [],
  };
}

/** The table Supabase keeps in its auth schema, as an external reference target. */
export function authUsersTable(p = {}) {
  return newTable({
    name: 'users', schema: 'auth', external: true, x: p.x ?? 0, y: p.y ?? 0,
    columns: [
      { name: 'id', type: 'uuid', pk: true, nullable: false },
      { name: 'email', type: 'varchar(255)' },
    ],
  });
}

// ---- lookups -------------------------------------------------------------------

export const tableById = (s, id) => s.tables.find((t) => t.id === id) || null;
export const enumById = (s, id) => s.enums.find((e) => e.id === id) || null;

export function columnById(s, tableId, columnId) {
  const t = tableById(s, tableId);
  return (t && t.columns.find((c) => c.id === columnId)) || null;
}

export const qualified = (schema, name) => (schema && schema !== 'public' ? `${schema}.${name}` : name);
export const tableLabel = (t) => qualified(t.schema, t.name);
export const enumLabel = (e) => qualified(e.schema, e.name);

export const pkColumns = (t) => t.columns.filter((c) => c.pk);

/** Every FK in the schema as { from: table, column, to: table, toColumn }. */
export function relations(s) {
  const out = [];
  for (const t of s.tables) {
    for (const c of t.columns) {
      if (!c.fk) continue;
      const to = tableById(s, c.fk.tableId);
      const toColumn = to && to.columns.find((x) => x.id === c.fk.columnId);
      if (to && toColumn) out.push({ from: t, column: c, to, toColumn });
    }
  }
  return out;
}

/** Remove a table and every FK pointing at it. Mutates s. */
export function removeTable(s, tableId) {
  s.tables = s.tables.filter((t) => t.id !== tableId);
  for (const t of s.tables) for (const c of t.columns) if (c.fk?.tableId === tableId) c.fk = null;
}

/**
 * Remove a column, its FKs in and out, and everything the database drops along with it:
 * every index that includes it (a composite unique is never silently narrowed to the other
 * columns), and checks or partial-index conditions that name it. Mutates s.
 * Returns what else went, so the caller can say so.
 */
export function removeColumn(s, tableId, columnId) {
  const t = tableById(s, tableId);
  if (!t) return { indexes: [], checks: [] };
  const c0 = t.columns.find((c) => c.id === columnId);
  t.columns = t.columns.filter((c) => c.id !== columnId);
  const goneIx = t.indexes.filter((i) => i.columnIds.includes(columnId) || (c0 && i.where && exprUses(i.where, c0.name)));
  t.indexes = t.indexes.filter((i) => !goneIx.includes(i));
  const goneK = (t.checks || []).filter((k) => c0 && exprUses(k.expr, c0.name));
  t.checks = (t.checks || []).filter((k) => !goneK.includes(k));
  for (const o of s.tables) for (const c of o.columns) if (c.fk?.columnId === columnId) c.fk = null;
  return { indexes: goneIx, checks: goneK };
}

// ---- expressions (CHECK conditions, partial-index filters) -------------------------

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const identRe = (name) => new RegExp(`(^|[^\\w."$])(${esc(name)}|"${esc(name).replace(/"/g, '""')}")(?![\\w"$])`, 'g');
/** Apply fn to the parts of an SQL expression outside string literals. */
const outsideStrings = (expr, fn) => String(expr ?? '').split(/('(?:[^']|'')*')/).map((part, i) => (i % 2 ? part : fn(part))).join('');

/** Does the SQL expression name this column? String literals don't count. */
export function exprUses(expr, name) {
  if (!name) return false;
  let hit = false;
  outsideStrings(expr, (part) => { if (identRe(name).test(part)) hit = true; return part; });
  return hit;
}

/** The expression with one column name replaced (quoted when it needs to be). */
export function renameInExpr(expr, from, to) {
  const repl = /^[a-z_][a-z0-9_]*$/.test(to) ? to : `"${to.replace(/"/g, '""')}"`;
  return outsideStrings(expr, (part) => part.replace(identRe(from), (_, pre) => `${pre}${repl}`));
}

/** tableId → (columnId → name), taken before an edit so renames can be found after it. */
export function columnNames(s) {
  return new Map(s.tables.map((t) => [t.id, new Map(t.columns.map((c) => [c.id, c.name]))]));
}

/**
 * After an edit: every renamed column is renamed inside its table's checks and partial-index
 * conditions too, as the database itself does. Mutates s.
 */
export function followRenames(s, before) {
  for (const t of s.tables) {
    const was = before.get(t.id);
    if (!was) continue;
    for (const c of t.columns) {
      const old = was.get(c.id);
      if (old === undefined || old === c.name || !c.name) continue;
      for (const k of t.checks || []) k.expr = renameInExpr(k.expr, old, c.name);
      for (const i of t.indexes) if (i.where) i.where = renameInExpr(i.where, old, c.name);
    }
  }
}

// ---- enum values ----------------------------------------------------------------------

/**
 * A stable key per enum value, so renaming a value is a rename and not remove + add.
 * Enums without keys (older projects) use the value itself.
 */
export function enumValueIds(e) {
  return Array.isArray(e.valueKeys) && e.valueKeys.length === e.values.length && e.valueKeys.every((k) => typeof k === 'string')
    ? e.valueKeys : e.values.map((v) => `v:${v}`);
}

/** Give an enum value keys before editing it. Mutates e. */
export function ensureValueKeys(e) {
  e.valueKeys = enumValueIds(e).slice();
  return e;
}

// ---- merging an imported schema into a design ---------------------------------------

/**
 * Add the tables and enums of `incoming` that the design doesn't have yet. A table the design
 * already has (same schema and name) is kept as it is, and links in the new tables that
 * pointed at the imported copy are pointed at the design's table instead (matched by column
 * name). A link whose column can't be found is removed and reported. Mutates draft.
 */
export function mergeSchema(draft, incoming) {
  const key = (t) => `${t.schema || 'public'}.${t.name}`;
  const known = new Map(draft.tables.map((t) => [key(t), t]));
  const tableMap = new Map(); // imported table id → design table
  const fresh = [];
  for (const t of incoming.tables) {
    const have = known.get(key(t));
    if (have) tableMap.set(t.id, have);
    else { fresh.push(t); known.set(key(t), t); tableMap.set(t.id, t); }
  }
  const unlinked = [];
  for (const t of fresh) {
    for (const c of t.columns) {
      if (!c.fk) continue;
      const srcT = incoming.tables.find((x) => x.id === c.fk.tableId);
      const target = tableMap.get(c.fk.tableId);
      if (!srcT || !target) { unlinked.push(`${t.name}.${c.name}`); c.fk = null; continue; }
      if (target === srcT) continue; // pointing at another new table: ids are already right
      const srcC = srcT.columns.find((x) => x.id === c.fk.columnId);
      const tc = srcC && target.columns.find((x) => x.name === srcC.name);
      if (!tc) { unlinked.push(`${t.name}.${c.name}`); c.fk = null; continue; }
      c.fk = { ...c.fk, tableId: target.id, columnId: tc.id };
    }
  }
  // Ids must stay unique across the design.
  const ids = new Set(draft.tables.flatMap((t) => [t.id, ...t.columns.map((c) => c.id), ...t.indexes.map((i) => i.id), ...(t.checks || []).map((k) => k.id)]));
  for (const t of fresh) {
    const clash = [t.id, ...t.columns.map((c) => c.id)].some((id) => ids.has(id));
    if (clash) throw new Error('These tables are already in the design under the same ids.');
  }
  draft.tables.push(...fresh);
  const enums = [];
  for (const e of incoming.enums) if (!draft.enums.some((x) => x.name === e.name && (x.schema || 'public') === (e.schema || 'public'))) { draft.enums.push(e); enums.push(e); }
  return { tables: fresh, enums, kept: incoming.tables.length - fresh.length, unlinked };
}

/** Rename an enum and every column type that names it. Mutates s. */
export function renameEnum(s, enumId, newName) {
  const e = enumById(s, enumId);
  if (!e) return;
  const before = enumLabel(e);
  e.name = newName;
  const after = enumLabel(e);
  for (const t of s.tables) {
    for (const c of t.columns) {
      if (c.type === before) c.type = after;
      else if (c.type === `${before}[]`) c.type = `${after}[]`;
    }
  }
}

/** In words: what else went with a column (from removeColumn's result), or ''. */
export function alsoRemoved(gone, t) {
  const bits = [];
  for (const i of gone.indexes) bits.push(`${i.unique ? 'unique ' : ''}${i.columnIds.length > 1 ? `${i.columnIds.length}-column ` : ''}index ${i.name || ''}`.replace(/ $/, ''));
  for (const k of gone.checks) bits.push(`check ${k.name || `(${k.expr})`}`);
  return bits.length ? ` It also removed ${bits.join(', ')}${t ? ` from ${t.name}` : ''}, which used it.` : '';
}

/** A name not already used by another table in the same schema. */
export function uniqueTableName(s, base, schema = 'public') {
  const taken = new Set(s.tables.filter((t) => t.schema === schema).map((t) => t.name));
  if (!taken.has(base)) return base;
  let i = 2;
  while (taken.has(`${base}_${i}`)) i++;
  return `${base}_${i}`;
}
