// The label that follows the cursor while connecting two tables: what the connection will
// do (green), or exactly why it can't be made (red). Text comes from core/relate.js planLink.

export function createLinkHint(svg) {
  let el = null;
  function show(e, plan) {
    const host = svg.parentElement;
    if (!host) return;
    if (!el) { el = document.createElement('div'); el.setAttribute('role', 'status'); host.append(el); }
    const r = host.getBoundingClientRect();
    el.className = `link-hint ${plan.ok === true ? 'ok' : plan.ok === false ? 'bad' : ''}`;
    el.textContent = plan.ok ? plan.text : plan.reason;
    el.style.left = `${Math.max(8, Math.min(e.clientX - r.left + 16, r.width - 340))}px`;
    el.style.top = `${e.clientY - r.top + 18}px`;
  }
  function hide() { el?.remove(); el = null; }
  return { show, hide };
}
