// Schema as context: Markdown for people and LLMs (CLAUDE.md / AGENTS.md can point at it),
// with an optional Mermaid ER diagram that GitHub renders.

import { tableLabel, enumLabel, relations } from './model.js';

const esc = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');

function relKind(r) {
  return r.column.unique || (r.column.pk && r.from.columns.filter((c) => c.pk).length === 1) ? 'one-to-one' : 'many-to-one';
}

export function schemaMarkdown(schema, { project = 'Schema', dialect = 'Supabase', mermaid = true, date = new Date() } = {}) {
  const tables = schema.tables.filter((t) => !t.external).sort((a, b) => tableLabel(a).localeCompare(tableLabel(b)));
  const rels = relations(schema);
  const L = [];
  L.push(`# ${project}: database schema`, '');
  L.push(`> ${dialect} · ${tables.length} table${tables.length === 1 ? '' : 's'} · ${rels.length} relationship${rels.length === 1 ? '' : 's'} · ${schema.enums.length} enum${schema.enums.length === 1 ? '' : 's'} · exported ${date.toISOString().slice(0, 10)} from DataVisual`, '');
  L.push('Every table, column, type, key and relationship in this project. Regenerate this file when the schema changes.', '');

  if (schema.enums.length) {
    L.push('## Enums', '');
    for (const e of schema.enums) L.push(`- \`${enumLabel(e)}\`: ${e.values.map((v) => `\`${v}\``).join(' · ')}`);
    L.push('');
  }

  L.push('## Tables', '');
  for (const t of tables) {
    L.push(`### ${tableLabel(t)}`, '');
    const meta = [];
    if (t.comment) meta.push(t.comment);
    if (t.rls) meta.push('Row level security: on');
    if (meta.length) L.push(meta.join(' · '), '');
    L.push('| Column | Type | Null | Default | Keys and notes |', '| --- | --- | --- | --- | --- |');
    for (const c of t.columns) {
      const notes = [];
      if (c.pk) notes.push('PK');
      if (c.unique) notes.push('unique');
      if (c.identity) notes.push(`identity (${c.identity})`);
      if (c.fk) {
        const rt = schema.tables.find((x) => x.id === c.fk.tableId);
        const rc = rt?.columns.find((x) => x.id === c.fk.columnId);
        if (rt && rc) notes.push(`→ \`${tableLabel(rt)}.${rc.name}\`${c.fk.onDelete !== 'no action' ? ` (on delete ${c.fk.onDelete})` : ''}`);
      }
      if (c.comment) notes.push(esc(c.comment));
      L.push(`| \`${c.name}\` | \`${esc(c.type)}\` | ${c.nullable ? 'yes' : 'no'} | ${c.default ? `\`${esc(c.default)}\`` : ''} | ${notes.join(', ')} |`);
    }
    const idx = t.indexes.map((i) => `${i.unique ? 'unique ' : ''}(${i.columnIds.map((id) => t.columns.find((c) => c.id === id)?.name).join(', ')})`);
    if (idx.length) L.push('', `Indexes: ${idx.join(', ')}`);
    if ((t.checks || []).length) L.push('', `Checks: ${t.checks.map((k) => `\`${esc(k.expr)}\``).join(', ')}`);
    if (t.notes) L.push('', `Notes: ${esc(t.notes)}`);
    L.push('');
  }

  if (rels.length) {
    L.push('## Relationships', '');
    for (const r of rels) L.push(`- \`${tableLabel(r.from)}.${r.column.name}\` → \`${tableLabel(r.to)}.${r.toColumn.name}\` (${relKind(r)}${r.column.fk.onDelete !== 'no action' ? `, on delete ${r.column.fk.onDelete}` : ''})`);
    L.push('');
  }

  const external = schema.tables.filter((t) => t.external);
  if (external.length) L.push('## External tables', '', 'Referenced here but owned elsewhere (not created by these migrations):', '', ...external.map((t) => `- \`${tableLabel(t)}\``), '');

  if (mermaid) L.push('## Diagram', '', '```mermaid', mermaidEr(schema), '```', '');
  return L.join('\n');
}

const mid = (s) => s.replace(/[^A-Za-z0-9_]/g, '_');

export function mermaidEr(schema) {
  const L = ['erDiagram'];
  for (const t of schema.tables) {
    L.push(`  ${mid(tableLabel(t))} {`);
    for (const c of t.columns) {
      const keys = [c.pk && 'PK', c.fk && 'FK', c.unique && 'UK'].filter(Boolean).join(',');
      L.push(`    ${mid(c.type.replace(/\(.*\)/, ''))} ${mid(c.name)}${keys ? ` ${keys}` : ''}`);
    }
    L.push('  }');
  }
  for (const r of relations(schema)) {
    const card = relKind(r) === 'one-to-one' ? '||--o|' : '||--o{';
    L.push(`  ${mid(tableLabel(r.to))} ${card} ${mid(tableLabel(r.from))} : "${r.column.name}"`);
  }
  return L.join('\n');
}
