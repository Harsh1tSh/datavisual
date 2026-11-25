// The bar shown while a table is selected: which table, how many tables it links to, a way
// to fit just those on screen, and whether everything else is faded out ("Only linked").

import { S, on, select } from './state.js';
import { h, icon } from './dom.js';
import { neighbours } from './render-svg.js';

try { S.isolate = localStorage.getItem('dv-isolate') !== '0'; } catch { /* optional */ }

export function createFocusBar(canvas) {
  const el = h('div', { class: 'focus-bar', hidden: true, role: 'toolbar', 'aria-label': 'Selected table' });
  function draw() {
    const t = S.project.draft.tables.find((x) => x.id === S.selection.tableId);
    el.hidden = !t;
    if (!t) return;
    const ids = neighbours(S.project.draft, t.id);
    const n = ids.size - 1;
    el.replaceChildren(
      h('b', { class: 'fb-name', title: t.name }, t.name),
      h('span', { class: 'faint' }, n ? `linked to ${n} table${n > 1 ? 's' : ''}` : 'no links'),
      h('button', { class: 'btn sm ghost', title: 'Zoom to this table and the tables it links to', html: `${icon('fit')}Fit these`, onClick: () => canvas.fit(true, ids) }),
      h('button', { class: `btn sm ghost${S.isolate ? ' on' : ''}`, 'aria-pressed': String(!!S.isolate),
        title: S.isolate ? 'Other tables are faded out. Click to show everything equally.' : 'Fade out every table this one is not linked to',
        onClick: () => { S.isolate = !S.isolate; try { localStorage.setItem('dv-isolate', S.isolate ? '1' : '0'); } catch { /* optional */ } canvas.render(); draw(); } },
      S.isolate ? 'Only linked ✓' : 'Only linked'),
      h('button', { class: 'btn sm ghost icon', 'aria-label': 'Clear selection', title: 'Clear selection (Esc)', html: icon('x'), onClick: () => select(null) }));
  }
  const offs = [on('select', draw), on('change', draw)];
  return { el, draw, destroy: () => offs.forEach((f) => f()) };
}
