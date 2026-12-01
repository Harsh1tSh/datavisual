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

// Table features DataVisual reads past but can't keep. Each one found is reported, so nothing
// is lost without a word.
const LOST = [
  [/\bdeferrable\b/i, 'DEFERRABLE (keys are checked at once)'],
  [/\bmatch\s+(full|partial)\b/i, 'MATCH FULL / PARTIAL on a foreign key'],
  [/\bnulls\s+not\s+distinct\b/i, 'NULLS NOT DISTINCT'],
  [/\bnulls\s+(first|last)\b/i, 'NULLS FIRST / LAST in an index'],
  // Postgres reads a one-column index in either direction, so DESC only matters with several.
  [/\bcreate\s+(unique\s+)?index\b[^(]*\bon\b[^(]*\(([^()]*,[^()]*)\)/i, 'ASC / DESC column order in an index', (m) => /\b(asc|desc)\b/i.test(m[2])],
  [/\b\w+_ops\b/i, 'an index operator class'],
  [/\bcollate\b/i, 'COLLATE'],
  [/\binherits\s*\(/i, 'INHERITS (inherited columns)'],
  [/\bpartition\s+by\b/i, 'PARTITION BY'],
  [/\bunsigned\b/i, 'UNSIGNED'],
  [/\bon\s+update\s+current_timestamp\b/i, 'ON UPDATE CURRENT_TIMESTAMP'],
  [/\bfulltext\b/i, 'FULLTEXT index type'],
  [/\bwithout\s+rowid\b/i, 'WITHOUT ROWID'],
  [/\)\s*strict\b/i, 'STRICT tables'],
];

/** The table features a statement uses that the design leaves out, as notes. */
export function lostFeatures(text) {
  const code = String(text).replace(/'(?:[^']|'')*'/g, "''").replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  if (!/^\s*(create|alter)\s+(table|unique\s+index|index)\b/i.test(code)) return [];
  const head = code.trim().split(/\s+/).slice(0, 3).join(' ');
  return LOST.filter(([re, , more]) => { const m = code.match(re); return !!m && (!more || more(m)); })
    .map(([, what]) => `${head}…: ${what} is not kept in the design or its migrations.`);
}
