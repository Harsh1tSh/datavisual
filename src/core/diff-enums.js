// Enum part of the diff: creates, renames (also of single values), added and removed values.

import { normalizeType } from './types.js';
import { enumLabel, enumValueIds } from './model.js';

const byId = (arr) => new Map(arr.map((x) => [x.id, x]));

export /** Type identity that survives an enum rename: enum names resolve to enum ids. */
function typeKeyer(schema) {
  const enums = new Map(schema.enums.map((e) => [enumLabel(e), e.id]));
  const lower = new Map(schema.enums.map((e) => [enumLabel(e).toLowerCase(), e.id]));
  return (type) => {
    const raw = String(type || '').trim().replace(/^public\./, '');
    const rawArr = (raw.match(/(\s*\[\])+$/) || [''])[0];
    const rawBase = raw.slice(0, raw.length - rawArr.length).trim();
    const t = normalizeType(type);
    const arr = (t.match(/(\[\])+$/) || [''])[0];
    if (enums.has(rawBase)) return `enum#${enums.get(rawBase)}${arr}`;
    const base = t.slice(0, t.length - arr.length);
    if (enums.has(base)) return `enum#${enums.get(base)}${arr}`;
    if (lower.has(base)) return `enum#${lower.get(base)}${arr}`;
    return t;
  };
}

export function diffEnums(prev, next, add) {
  const P = byId(prev.enums);
  const N = byId(next.enums);
  const droppedLabels = new Map();
  for (const [id, pe] of P) if (!N.has(id)) droppedLabels.set(enumLabel(pe), pe);
  const tmpFor = new Map();
  for (const [id, ne] of N) {
    const pe = P.get(id);
    if (!pe) {
      // A deleted enum whose name is reused: move the old one out of the way first.
      const old = droppedLabels.get(enumLabel(ne));
      if (old) {
        const tmp = { ...old, name: `${old.name}__dv_old`.slice(0, 63) };
        tmpFor.set(old.id, tmp);
        add({ op: 'enum.rename', stage: 'enum.rename.tmp', from: old, to: tmp, text: `Rename enum ${enumLabel(old)} → ${tmp.name} (its name is reused)` });
      }
      add({ op: 'enum.create', enum: ne, text: `Create enum ${enumLabel(ne)} (${ne.values.join(', ')})` });
      continue;
    }
    if (enumLabel(pe) !== enumLabel(ne)) add({ op: 'enum.rename', from: pe, to: ne, text: `Rename enum ${enumLabel(pe)} → ${enumLabel(ne)}` });

    // Values are matched by their stable id when both sides have one, else by text.
    const pIds = enumValueIds(pe);
    const nIds = enumValueIds(ne);
    const prevById = new Map(pIds.map((vid, i) => [vid, pe.values[i]]));
    const renamed = new Map(); // old value → new value
    ne.values.forEach((v, i) => {
      const old = prevById.get(nIds[i]);
      if (old !== undefined && old !== v && !pe.values.includes(v)) renamed.set(old, v);
    });
    for (const [from, to] of renamed) add({ op: 'enum.renameValue', enum: ne, from, to, text: `Rename value '${from}' → '${to}' in enum ${enumLabel(ne)}` });
    const existing = new Set(pe.values.map((v) => renamed.get(v) ?? v));
    const firstExisting = ne.values.find((v) => existing.has(v)) ?? null;
    let sawExisting = false;
    ne.values.forEach((v, i) => {
      if (existing.has(v)) { sawExisting = true; return; }
      // Values are added in order, so the one before is always there by now. A value
      // before every existing one is placed before the first existing value.
      const after = i > 0 ? ne.values[i - 1] : null;
      const before = !sawExisting && i === 0 ? firstExisting : null;
      add({ op: 'enum.addValue', enum: ne, value: v, after: before ? null : after, before, text: `Add value '${v}' to enum ${enumLabel(ne)}` });
    });
    let removed = 0;
    for (const v of pe.values) {
      if (renamed.has(v)) continue;
      if (!ne.values.includes(v)) { removed++; add({ op: 'enum.removeValue', enum: ne, value: v, severity: 'danger', text: `Remove value '${v}' from enum ${enumLabel(ne)} (rows using it must be changed first)` }); }
    }
    // Same values in a new order: only a rebuild of the type changes the order.
    const was = pe.values.map((v) => renamed.get(v) ?? v).filter((v) => ne.values.includes(v));
    const now = ne.values.filter((v) => existing.has(v));
    if (!removed && was.join('\u0000') !== now.join('\u0000')) add({ op: 'enum.reorder', enum: ne, text: `Reorder the values of enum ${enumLabel(ne)} (${ne.values.join(', ')})` });
  }
  for (const [id, pe] of P) {
    if (!N.has(id)) add({ op: 'enum.drop', enum: tmpFor.get(id) || pe, severity: 'danger', text: `Drop enum ${enumLabel(pe)}` });
  }
}
