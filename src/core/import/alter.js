// One ALTER TABLE action (Postgres, MySQL and SQLite spellings).

const TYPE_STOP = ['using', 'collate', 'not', 'null', 'default', 'set', 'drop'];

function findConstraint(t, name) {
  if (t.pkName === name) return { kind: 'pk' };
  for (const c of t.columns) {
    if (c.uniqueName === name || (c.unique && `${t.name}_${c.name}_key` === name)) return { kind: 'unique', column: c };
    if (c.fk && (c.fk.name === name || `${t.name}_${c.name}_fkey` === name)) return { kind: 'fk', column: c };
  }
  const i = t.indexes.find((x) => x.name === name);
  if (i) return { kind: 'index', index: i };
  const k = (t.checks || []).find((x) => x.name === name);
  if (k) return { kind: 'check', check: k };
  if (`${t.name}_pkey` === name && t.columns.some((c) => c.pk)) return { kind: 'pk' };
  return null;
}

function dropConstraint(t, name, ctx, ifExists = false) {
  const k = findConstraint(t, name);
  if (!k) { if (!ifExists) ctx.notes.push(`${t.name}: constraint ${name} not found; nothing dropped.`); return; }
  // Remember what was dropped: re-adding the same definition later in the file is no change.
  if (k.kind === 'check') ctx.dropped?.set(`check:${t.id}:${name}`, k.check);
  if (k.kind === 'index') ctx.dropped?.set(`index:${name}`, { ...k.index, columnNames: k.index.columnIds.map((id) => t.columns.find((c) => c.id === id)?.name) });
  if (k.kind === 'pk') { for (const c of t.columns) c.pk = false; t.pkName = null; }
  if (k.kind === 'unique') { k.column.unique = false; k.column.uniqueName = null; }
  if (k.kind === 'fk') k.column.fk = null;
  if (k.kind === 'index') t.indexes = t.indexes.filter((i) => i !== k.index);
  if (k.kind === 'check') t.checks = t.checks.filter((x) => x !== k.check);
}

function renameConstraint(t, from, to) {
  if (t.pkName === from) t.pkName = to;
  for (const c of t.columns) {
    if (c.uniqueName === from) c.uniqueName = to;
    if (c.fk?.name === from) c.fk.name = to;
  }
  for (const i of t.indexes) if (i.name === from) i.name = to;
  for (const k of t.checks || []) if (k.name === from) k.name = to;
}

function alterColumn(cur, ctx, t, h) {
  const c = h.needColumn(t, cur.ident());
  if (cur.accept('type') || cur.accept('set', 'data', 'type')) {
    c.type = h.importType(cur.captureUntil(TYPE_STOP));
    if (cur.accept('collate')) cur.next();
    if (cur.accept('using')) cur.captureUntil([]);
  } else if (cur.accept('set', 'not', 'null')) c.nullable = false;
  else if (cur.accept('drop', 'not', 'null')) c.nullable = true;
  else if (cur.accept('set', 'default')) {
    c.default = h.cleanDefault(cur.captureUntil([]));
    if (/^nextval\(/i.test(c.default)) {
      const serial = { integer: 'serial', bigint: 'bigserial', smallint: 'smallserial' }[c.type];
      if (serial) { c.type = serial; c.default = ''; }
    }
  } else if (cur.accept('drop', 'default')) c.default = '';
  else if (cur.accept('add', 'generated')) {
    c.identity = cur.accept('always') ? 'always' : (cur.accept('by', 'default'), 'by default');
    cur.expect('as', 'identity');
    if (cur.peek()?.t === '(') cur.skipBalanced();
  } else if (cur.accept('drop', 'identity')) { cur.accept('if', 'exists'); c.identity = ''; }
  else if (cur.accept('set', 'generated')) c.identity = cur.accept('always') ? 'always' : (cur.accept('by', 'default'), 'by default');
  else cur.captureUntil([]); // SET STATISTICS, SET STORAGE…: not part of the design
}

/** Replace a column's definition in place (MySQL MODIFY / CHANGE), keeping its id and FK. */
function replaceColumn(t, old, r, ctx) {
  const next = r.column;
  next.id = old.id;
  if (!r.pendingRef) next.fk = old.fk;
  // MODIFY/CHANGE restate the column but not its keys, which stay as they were.
  next.pk = next.pk || old.pk;
  if (!next.unique && old.unique) { next.unique = true; next.uniqueName = old.uniqueName; }
  t.columns[t.columns.indexOf(old)] = next;
  if (r.enum) ctx.schema.enums.push(r.enum);
}

export function alterTableAction(cur, ctx, t, h) {
  const local = { ...ctx, table: t.name };
  if (cur.accept('add')) {
    let name = null;
    if (cur.accept('constraint')) name = cur.ident();
    // Postgres refuses a second constraint with the same name; a guarded DO block skips it.
    // A foreign key or check may share its name with a plain index (MySQL dumps do this):
    // neither creates an index, so nothing clashes.
    const clash = name && findConstraint(t, name);
    const sharesIndexName = clash?.kind === 'index' && !clash.index.constraint && (cur.at('foreign') || cur.at('check'));
    if (clash && !sharesIndexName) {
      if (!ctx.guarded) ctx.notes.push(`${t.name}: constraint ${name} already exists; not added again.`);
      cur.captureUntil([]); return;
    }
    const k = h.readTableConstraint(cur, name);
    if (k) { h.applyConstraint(t, k, ctx); cur.accept('not', 'valid'); return; }
    cur.accept('column');
    const ifNot = cur.accept('if', 'not', 'exists');
    const nameTok = cur.peek();
    const colName = nameTok && (nameTok.q ? nameTok.v : nameTok.v.toLowerCase());
    if (t.columns.some((c) => c.name === colName)) {
      if (!ifNot && !ctx.guarded) ctx.notes.push(`${t.name}.${colName} already exists; not added again.`);
      cur.captureUntil([]); return;
    }
    const r = h.readColumn(cur, local);
    t.columns.push(r.column);
    if (r.enum) ctx.schema.enums.push(r.enum);
    t.checks.push(...r.checks);
    if (r.pendingRef) ctx.refs.push({ table: t, column: r.column, ref: r.pendingRef });
    if (cur.accept('first') || cur.accept('after')) { if (!cur.done() && cur.peek().t === 'id') cur.next(); }
    return;
  }
  if (cur.accept('drop')) {
    if (cur.accept('constraint')) { const ifx = cur.accept('if', 'exists'); dropConstraint(t, cur.ident(), ctx, ifx); cur.accept('cascade') || cur.accept('restrict'); return; }
    if (cur.accept('primary', 'key')) { for (const c of t.columns) c.pk = false; t.pkName = null; return; }
    if (cur.accept('foreign', 'key')) { dropConstraint(t, cur.ident(), ctx); return; }
    if (cur.accept('index') || cur.accept('key')) { dropConstraint(t, cur.ident(), ctx); return; }
    if (cur.accept('check')) { dropConstraint(t, cur.ident(), ctx); return; }
    cur.accept('column');
    cur.accept('if', 'exists');
    const name = cur.ident();
    const c = t.columns.find((x) => x.name === name);
    if (c) h.removeColumn(ctx.schema, t.id, c.id);
    cur.accept('cascade') || cur.accept('restrict');
    return;
  }
  if (cur.accept('rename')) {
    // Postgres named the keys and indexes after the old names, and keeps those names after a
    // rename: settle them now, so later drops use the names the database really has.
    if (!cur.at('constraint') && !cur.at('index') && !cur.at('key')) h.settleNames(ctx.schema);
    if (cur.accept('to') || cur.accept('as')) { t.name = cur.qname().name; return; }
    if (cur.accept('constraint')) { const a = cur.ident(); cur.expect('to'); renameConstraint(t, a, cur.ident()); return; }
    if (cur.accept('index') || cur.accept('key')) { const a = cur.ident(); cur.expect('to'); renameConstraint(t, a, cur.ident()); return; }
    cur.accept('column');
    const c = h.needColumn(t, cur.ident());
    cur.expect('to');
    c.name = cur.ident();
    return;
  }
  if (cur.accept('alter')) { cur.accept('column'); alterColumn(cur, ctx, t, h); return; }
  if (cur.accept('modify')) {
    cur.accept('column');
    const old = h.needColumn(t, cur.peek().q ? cur.peek().v : cur.peek().v.toLowerCase());
    replaceColumn(t, old, h.readColumn(cur, local), ctx);
    return;
  }
  if (cur.accept('change')) {
    cur.accept('column');
    const old = h.needColumn(t, cur.ident());
    replaceColumn(t, old, h.readColumn(cur, local), ctx);
    return;
  }
  if (cur.accept('enable', 'row', 'level', 'security')) { t.rls = true; return; }
  if (cur.accept('disable', 'row', 'level', 'security')) { t.rls = false; return; }
  if (cur.accept('set', 'schema')) { t.schema = cur.ident(); return; }
  if (cur.accept('comment')) { if (cur.peek()?.v === '=') cur.next(); t.comment = cur.next().v; return; }
  // OWNER TO, FORCE RLS, SET (storage), REPLICA IDENTITY, ENGINE=…: not part of the design.
  cur.captureUntil([]);
}
