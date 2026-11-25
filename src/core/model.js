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

/** Remove a column, its FKs in and out, and its index memberships. Mutates s. */
export function removeColumn(s, tableId, columnId) {
  const t = tableById(s, tableId);
  if (!t) return;
  t.columns = t.columns.filter((c) => c.id !== columnId);
  t.indexes = t.indexes
    .map((i) => ({ ...i, columnIds: i.columnIds.filter((id) => id !== columnId) }))
    .filter((i) => i.columnIds.length);
  for (const o of s.tables) for (const c of o.columns) if (c.fk?.columnId === columnId) c.fk = null;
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

/** A name not already used by another table in the same schema. */
export function uniqueTableName(s, base, schema = 'public') {
  const taken = new Set(s.tables.filter((t) => t.schema === schema).map((t) => t.name));
  if (!taken.has(base)) return base;
  let i = 2;
  while (taken.has(`${base}_${i}`)) i++;
  return `${base}_${i}`;
}
