// DO $$ … $$ blocks. Migrations often wrap DDL in a guard so a file can run twice:
//   DO $$ BEGIN IF NOT EXISTS (…) THEN CREATE TYPE … ; END IF; END $$;
// The guard only asks "is this already there?", so the DDL on the normal path (the THEN of an
// IF, outside loops and ELSE branches) is applied, and anything already present is left
// alone. DDL in ELSE branches or loops, and dynamic EXECUTE, can't be followed statically;
// they are counted so the report can say so.

import { Cursor, statements } from './lexer.js';

const DDL = new Set(['create', 'alter', 'drop', 'comment']);

/** Index of the first unquoted `word` at bracket depth 0, from `from`; -1 if none. */
function findWord(toks, from, word) {
  let depth = 0;
  for (let k = from; k < toks.length; k++) {
    const t = toks[k];
    if (t.t === '(') depth++;
    else if (t.t === ')') depth--;
    else if (!depth && t.t === 'id' && !t.q && t.v.toLowerCase() === word) return k;
  }
  return -1;
}

/**
 * Apply a DO block. `apply(cursor)` handles one ordinary statement and returns whether it
 * changed the design. Returns { handled, applied, conditional, dynamic: [text] }.
 */
export function doBlock(cur, ctx, apply) {
  let body = null;
  let lang = 'plpgsql';
  while (!cur.done()) {
    const t = cur.next();
    if (t.t === 'str') body = t.v;
    else if (cur.isWord(t, 'language')) lang = cur.ident();
  }
  const out = { handled: false, applied: 0, conditional: 0, dynamic: [] };
  if (body == null || lang !== 'plpgsql') return out;
  out.handled = true;
  const stack = []; // per open IF / loop / handler: 'then' | 'else' | 'loop'
  for (const st of statements(body)) {
    const T = st.toks;
    const w = (k) => (T[k] && T[k].t === 'id' && !T[k].q ? T[k].v.toLowerCase() : null);
    let i = 0;
    let closed = false;
    for (;;) {
      const x = w(i);
      if (x === 'begin' || x === 'declare') { i++; continue; }
      if (x === 'if' || x === 'elsif') {
        const k = findWord(T, i + 1, 'then');
        if (k < 0) break;
        if (x === 'if') stack.push('then'); else stack[stack.length - 1] = 'else';
        i = k + 1; continue;
      }
      if (x === 'else') { if (stack.length) stack[stack.length - 1] = 'else'; i++; continue; }
      if (x === 'end') { if (w(i + 1) === 'if' || w(i + 1) === 'loop') stack.pop(); closed = true; break; }
      if (x === 'loop') { stack.push('loop'); i++; continue; }
      if (x === 'for' || x === 'foreach' || x === 'while') {
        const k = findWord(T, i + 1, 'loop');
        if (k < 0) break;
        stack.push('loop'); i = k + 1; continue;
      }
      if (x === 'exception') { stack.push('else'); i++; continue; } // handlers are not the normal path
      if (x === 'when' && stack[stack.length - 1] === 'else') { const k = findWord(T, i + 1, 'then'); i = k < 0 ? T.length : k + 1; continue; }
      break;
    }
    if (closed || i >= T.length) continue;
    const first = w(i);
    const text = body.slice(T[i].s, T[T.length - 1].e);
    if (first === 'execute') { out.dynamic.push(text); continue; }
    if (!DDL.has(first)) continue; // RAISE, PERFORM, SELECT … INTO, assignments, data changes
    if (stack.some((s) => s !== 'then')) { out.conditional++; ctx.notes.push(`DO block: "${text.slice(0, 80)}" runs only in an ELSE branch or loop, so it isn't applied.`); continue; }
    try {
      if (apply(new Cursor(T.slice(i), body))) out.applied++;
    } catch (err) {
      // The guard most likely skips this statement on a fresh database (e.g. a rename of a
      // column that only older databases have), so it is a note, not a failure.
      ctx.notes.push(`DO block: "${text.slice(0, 80)}" not applied (${err.message}).`);
    }
  }
  return out;
}
