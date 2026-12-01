// Keyboard movement on the diagram: arrow keys go to the nearest table in that direction;
// Up and Down step through the selected table's columns first. Each move is announced.

import { S, select, emit } from './state.js';
import { cardSize } from '../core/geometry.js';
import { tableLabel } from '../core/model.js';

const centre = (t) => { const { w, h } = cardSize(t); return { x: t.x + w / 2, y: t.y + h / 2 }; };

/** The nearest table from `from` in a direction, favouring ones straight ahead. */
function nearest(tables, from, dir) {
  const a = centre(from);
  let best = null, score = Infinity;
  for (const t of tables) {
    if (t.id === from.id) continue;
    const b = centre(t);
    const dx = b.x - a.x, dy = b.y - a.y;
    const ahead = { ArrowRight: dx, ArrowLeft: -dx, ArrowDown: dy, ArrowUp: -dy }[dir];
    if (ahead <= 0) continue;
    const side = dir === 'ArrowLeft' || dir === 'ArrowRight' ? Math.abs(dy) : Math.abs(dx);
    const s = ahead + side * 2;
    if (s < score) { score = s; best = t; }
  }
  return best;
}

/** Handle an arrow key. Returns true when it moved the selection. */
export function arrowNav(e, tables, announce) {
  if (!tables.length) return false;
  const cur = tables.find((t) => t.id === S.selection.tableId);
  if (!cur) { const t = [...tables].sort((p, q) => p.y - q.y || p.x - q.x)[0]; go(t, null, announce); return true; }
  // Up / Down walk the columns of the selected table, then leave it at either end.
  if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !e.shiftKey && cur.columns.length) {
    const i = cur.columns.findIndex((c) => c.id === S.selection.columnId);
    const j = e.key === 'ArrowDown' ? i + 1 : (i < 0 ? -1 : i - 1);
    if (j >= 0 && j < cur.columns.length) { go(cur, cur.columns[j], announce); return true; }
    if (j === -1 && i >= 0) { go(cur, null, announce); return true; }
  }
  const t = nearest(tables, cur, e.key);
  if (!t) { announce(`No table ${{ ArrowRight: 'to the right', ArrowLeft: 'to the left', ArrowDown: 'below', ArrowUp: 'above' }[e.key]}.`); return true; }
  go(t, null, announce);
  return true;
}

function go(t, c, announce) {
  select(t.id, c?.id || null);
  emit('reveal', { tableId: t.id, columnId: c?.id || null });
  if (c) {
    const bits = [c.type, c.pk && 'primary key', c.fk && 'links to another table', c.unique && 'unique', c.nullable ? 'can be empty' : 'required'].filter(Boolean);
    announce(`${c.name}: ${bits.join(', ')}.`);
  } else {
    announce(`Table ${tableLabel(t)}, ${t.columns.length} column${t.columns.length === 1 ? '' : 's'}. Down for its columns.`);
  }
}
