// What an import did with each statement, in words a developer can act on. Only "couldn't
// read" and "not modelled" can mean the design is missing something; everything else never
// changes a table's shape and is kept as written in the original file.

export const CATEGORIES = {
  error: { one: "statement couldn't be read", many: "statements couldn't be read", problem: true,
    why: 'DataVisual could not understand these, so the design may be missing what they do. Check them below.' },
  other: { one: 'statement not modelled', many: 'statements not modelled', problem: true,
    why: 'Views, sequences and similar objects are not drawn on the canvas yet. Tables are unaffected.' },
  code: { one: 'function or trigger', many: 'functions and triggers',
    why: 'Functions, triggers and procedures are behaviour, not table shape. They stay in your original file.' },
  data: { one: 'data change', many: 'data changes',
    why: 'INSERT / UPDATE / DELETE change rows, not structure.' },
  dynamic: { one: 'dynamic statement', many: 'dynamic statements',
    why: 'EXECUTE builds SQL while it runs, so it can’t be read ahead of time. In guarded migrations it usually only tidies up older databases.' },
  security: { one: 'policy or grant', many: 'policies and grants',
    why: 'Access rules are not part of the drawn design.' },
  extension: { one: 'extension', many: 'extensions',
    why: 'Generated files add back the extensions their column types and defaults need.' },
};

const ORDER = Object.keys(CATEGORIES);

/** skipped: [{ category, kind, text, error? }] → { problems, groups: [{ category, count, label, why, items, problem }] } */
export function summarize(skipped = []) {
  const by = new Map();
  for (const s of skipped) {
    const c = CATEGORIES[s.category] ? s.category : 'other';
    (by.get(c) || by.set(c, []).get(c)).push(s);
  }
  const groups = ORDER.filter((c) => by.has(c)).map((c) => {
    const items = by.get(c);
    const def = CATEGORIES[c];
    return { category: c, count: items.length, label: `${items.length} ${items.length === 1 ? def.one : def.many}`, why: def.why, items, problem: !!def.problem };
  });
  return { problems: groups.filter((g) => g.problem).reduce((n, g) => n + g.count, 0), groups };
}

/** One sentence for a toast or dialog. */
export function summaryLine(skipped) {
  const { problems, groups } = summarize(skipped);
  const fine = groups.filter((g) => !g.problem);
  const bad = groups.filter((g) => g.problem);
  const parts = [];
  if (bad.length) parts.push(`⚠ ${bad.map((g) => g.label).join(', ')}`);
  if (fine.length) parts.push(`${problems ? 'Also kept as written' : 'Every table, column, key and enum was read. Kept as written'}: ${fine.map((g) => g.label).join(', ')}`);
  return parts.join('. ');
}
