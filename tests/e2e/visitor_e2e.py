"""What can go wrong for a visitor of the hosted app, and what they see. Needs the app on :5173.
  1. The same project open in two tabs: the other tab is warned, and Reload shows the newer
     version without writing its own stale copy over it.
  2. A browser that blocks storage (some private windows): the app still works and says
     projects won't be kept.
  3. The app's code can't load (an old browser, an extension blocking scripts): a message,
     not a blank page.
Run: python -I -X utf8 tests/e2e/visitor_e2e.py
"""
import sys
from playwright.sync_api import sync_playwright

URL = 'http://127.0.0.1:5173/'
results, errors = [], []

def check(name, cond, info=''):
    results.append(('PASS' if cond else 'FAIL', name, '' if cond else str(info)[:600]))

with sync_playwright() as pw:
    b = pw.chromium.launch()

    # ---- 1. Two tabs ------------------------------------------------------------------
    ctx = b.new_context(viewport={'width': 1280, 'height': 800})
    a = ctx.new_page(); a.on('pageerror', lambda e: errors.append(str(e)))
    a.goto(URL); a.wait_for_timeout(500)
    a.get_by_role('button', name='New project').first.click(); a.wait_for_timeout(300)
    a.fill('.dialog input.input', 'two-tabs'); a.keyboard.press('Enter'); a.wait_for_timeout(800)
    url = a.url
    tb = ctx.new_page(); tb.on('pageerror', lambda e: errors.append(str(e)))
    tb.goto(url); tb.wait_for_timeout(800)
    a.bring_to_front(); a.locator('.topbar button', has_text='Table').first.click(); a.wait_for_timeout(400)
    a.keyboard.press('Escape'); a.wait_for_timeout(600)  # saved after 350 ms
    tables_a = a.locator('.cards .card').count()
    toast_b = ' '.join(tb.locator('.toast').all_inner_texts())
    check('the other tab is told the project changed elsewhere', 'another tab' in toast_b, toast_b)
    tb.bring_to_front(); tb.wait_for_timeout(400)
    check('an untouched tab shows the newer version by itself', tb.locator('.cards .card').count() == tables_a and tables_a >= 1, (tb.locator('.cards .card').count(), tables_a))

    # Edit in A; the untouched B clicks Projects; A's edits must survive.
    a.bring_to_front(); a.locator('.topbar button', has_text='Table').first.click(); a.wait_for_timeout(300)
    a.keyboard.press('Escape'); a.wait_for_timeout(700)
    tables_a = a.locator('.cards .card').count()
    tb.bring_to_front(); tb.locator('.crumb a').first.click(); tb.wait_for_timeout(800)
    a.bring_to_front(); a.reload(); a.wait_for_timeout(900)
    check('a stale tab leaving the project never overwrites newer work', a.locator('.cards .card').count() == tables_a and tables_a >= 2, (a.locator('.cards .card').count(), tables_a))

    # Both tabs edit: the second save is refused, and its edits can be kept as a copy.
    tb.goto(url); tb.wait_for_timeout(800)
    tb.bring_to_front()
    # Both edit inside the 350 ms before either saves, so neither has seen the other's save.
    a.locator('.topbar button', has_text='Table').first.click()
    tb.locator('.topbar button', has_text='Table').first.click()
    a.keyboard.press('Escape'); tb.keyboard.press('Escape'); tb.wait_for_timeout(1200)
    toast_b = ' '.join(tb.locator('.toast').all_inner_texts())
    check('when both tabs edit, the older tab is told its edits were not saved over the newer ones', 'Keep mine as a copy' in toast_b, toast_b)
    a.bring_to_front(); a.reload(); a.wait_for_timeout(900)
    check('…and the newer tab’s work is intact', a.locator('.cards .card').count() == tables_a + 1, (a.locator('.cards .card').count(), tables_a + 1))
    ctx.close()

    # ---- 2. Storage blocked -------------------------------------------------------------
    ctx = b.new_context(viewport={'width': 1280, 'height': 800})
    ctx.add_init_script("Object.defineProperty(window, 'indexedDB', { get() { throw new Error('blocked'); } });")
    p = ctx.new_page(); p.on('pageerror', lambda e: errors.append(str(e)))
    p.goto(URL); p.wait_for_timeout(800)
    text = p.inner_text('body')
    check('storage blocked: the home page says projects only last until the tab closes', 'until this tab closes' in text, text[-300:])
    p.get_by_role('button', name='New project').first.click(); p.wait_for_timeout(300)
    p.fill('.dialog input.input', 'scratch'); p.keyboard.press('Enter'); p.wait_for_timeout(800)
    p.locator('.topbar button', has_text='Table').first.click(); p.wait_for_timeout(500)
    check('storage blocked: the editor still works', p.locator('.cards .card').count() >= 1, p.locator('.cards .card').count())
    ctx.close()

    # ---- 3. The code can't load -----------------------------------------------------------
    ctx = b.new_context()
    p = ctx.new_page()
    p.route('**/src/ui/app.js', lambda r: r.abort())
    p.goto(URL); p.wait_for_timeout(5500)
    text = p.inner_text('body')
    check('code blocked: a clear message instead of a blank page', 'couldn’t start in this browser' in text, text[:300])
    ctx.close()
    b.close()

check('no page errors in normal use', not errors, errors)
for s, n, i in results: print(f'{s}  {n}' + (f'\n      {i}' if i else ''))
print(f"\n{sum(r[0] == 'PASS' for r in results)}/{len(results)} passed")
sys.exit(0 if all(r[0] == 'PASS' for r in results) else 1)
