"""Ergonomics: is the common work fast for an engineer? Each task has an action budget.
Plus layout sanity: no floating panel overlaps another at any common screen size.
Run with the app on :5173:  python -I -X utf8 tests/e2e/ergonomics_e2e.py
"""
import pathlib, sys
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2]
SHOTS = ROOT / 'tests/e2e/.shots'; SHOTS.mkdir(parents=True, exist_ok=True)
URL = 'http://127.0.0.1:5173/'
results, errors = [], []
def check(name, cond, info=''): results.append(('PASS' if cond else 'FAIL', name, '' if cond else str(info)[:500]))

NAMES = """() => [...document.querySelectorAll('.cards .card')].map((c) => ({ id: c.dataset.t,
  name: [...c.querySelector('.title').childNodes].filter((x) => x.nodeName !== 'title').map((x) => x.textContent).join('').trim(),
  cols: [...c.querySelectorAll('[data-c] .cname')].map((x) => x.textContent) }))"""
def tables(page): return {t['name']: t for t in page.evaluate(NAMES)}
def card(page, name): return page.locator(f'.cards .card[data-t="{tables(page)[name]["id"]}"]')
def row(page, table, col): return card(page, table).locator('[data-c]').filter(has=page.locator('.cname', has_text=col)).first

def new_table(page, name):
    page.mouse.click(40, 400); page.keyboard.press('n'); page.wait_for_selector('.inline-in'); page.wait_for_timeout(350)  # the editor is redrawn once after it opens
    page.fill('.inline-in', name); page.keyboard.press('Enter'); page.wait_for_timeout(200)

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1440, 'height': 900}, color_scheme='dark')
    page = ctx.new_page()
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
    page.goto(URL); page.wait_for_timeout(500)
    page.get_by_role('button', name='New project').first.click()
    page.fill('input[placeholder="e.g. Habit tracker"]', 'Ergonomics'); page.get_by_role('button', name='Create project').click(); page.wait_for_timeout(700)
    new_table(page, 'users'); new_table(page, 'posts'); new_table(page, 'profiles')
    page.get_by_role('button', name='Auto-layout').click(); page.wait_for_timeout(400)

    # E1: five columns = five clicks on ＋, no names needed, no dialog, no typing.
    plus = card(page, 'posts').locator('.add-col')
    check('E1 "Add column" is visible on every table without hovering', float(plus.evaluate("(e) => getComputedStyle(e).opacity")) > 0.95)
    card(page, 'posts').hover(); page.wait_for_timeout(200)
    check('E1 corner delete / new-table buttons show on hover', float(card(page, 'posts').locator('.corner.del').evaluate("(e) => getComputedStyle(e).opacity")) > 0.95)
    for _ in range(5): card(page, 'posts').locator('.add-col').click(); page.wait_for_timeout(120)
    cols = tables(page)['posts']['cols']
    check('E1 five clicks on ＋ add five auto-named columns', cols[-5:] == [f'column_{i}' for i in range(1, 6)], cols)
    check('E1 and never opened a dialog', page.locator('.dialog').count() == 0)
    page.keyboard.press('Escape'); page.wait_for_timeout(100)

    # E2: delete a column = one click on its row icon.
    r = row(page, 'posts', 'column_3'); r.hover()
    check('E2 row delete icon shows on hover', float(r.locator('.row-del').evaluate('(e) => getComputedStyle(e).opacity')) > 0.9)
    r.locator('.row-del').click(); page.wait_for_timeout(150)
    check('E2 one click deletes the column', 'column_3' not in tables(page)['posts']['cols'])

    # E3: delete a table = one click; Ctrl+Z restores.
    card(page, 'profiles').hover(); card(page, 'profiles').locator('.corner.del').click(); page.wait_for_timeout(150)
    check('E3 one click deletes the table', 'profiles' not in tables(page))
    page.mouse.click(40, 400); page.keyboard.press('Control+z'); page.wait_for_timeout(200)
    check('E3 Ctrl+Z brings it back', 'profiles' in tables(page))

    # E6: rename = double-click, type, Enter.
    row(page, 'posts', 'column_1').locator('.cname').dblclick(); page.wait_for_selector('.inline-in')
    page.fill('.inline-in', 'title text !'); page.keyboard.press('Enter'); page.wait_for_timeout(150)
    check('E6 double-click rename (with type and rules in one line)', 'title' in tables(page)['posts']['cols'])

    # E4: one drag connects; kind is inferred (users has many posts), no questions asked.
    def drag(src_t, src_c, dst_t, dst_c=None):
        card(page, src_t).hover()
        hb = row(page, src_t, src_c).locator('.handle').bounding_box()
        tgt = (row(page, dst_t, dst_c).locator('.cname') if dst_c else card(page, dst_t).locator('.title')).bounding_box()
        page.mouse.move(hb['x'] + 5, hb['y'] + 5); page.mouse.down(); page.mouse.move(tgt['x'] + 8, tgt['y'] + tgt['height'] / 2, steps=8); page.mouse.up(); page.wait_for_timeout(200)
    drag('users', 'id', 'posts')
    check('E4 one drag from users.id onto posts adds posts.user_id', 'user_id' in tables(page)['posts']['cols'], tables(page)['posts']['cols'])
    check('E4 with no dialog', page.locator('.dialog').count() == 0)
    labels = page.evaluate("() => [...document.querySelectorAll('.edge')].map((e) => [...e.querySelectorAll('.card-lbl')].map((t) => t.textContent).join('-'))")
    check('E4 drawn as one-to-many (N-1)', labels == ['N-1'], labels)

    # E5: one-to-one is inferred from a unique column: no type to choose.
    card(page, 'profiles').locator('.add-col').click(); page.wait_for_timeout(100)
    card(page, 'profiles').locator('[data-c]').last.locator('.cname').dblclick(); page.wait_for_selector('.inline-in')
    page.fill('.inline-in', 'user_id uuid unique !'); page.keyboard.press('Enter'); page.wait_for_timeout(150)
    drag('profiles', 'user_id', 'users', 'id')
    labels = sorted(page.evaluate("() => [...document.querySelectorAll('.edge')].map((e) => [...e.querySelectorAll('.card-lbl')].map((t) => t.textContent).join('-'))"))
    check('E5 unique column dragged onto users.id is drawn one-to-one (1-1)', labels == ['1-1', 'N-1'], labels)

    # E7: lost → one click back.
    for _ in range(10): page.mouse.move(700, 450); page.mouse.wheel(3000, 3000)
    page.wait_for_timeout(250)
    check('E7 "Back to your tables" shows when lost', page.locator('.btn.lost').is_visible())
    page.locator('.btn.lost').click(); page.wait_for_timeout(450)
    check('E7 one click brings them back', not page.locator('.btn.lost').is_visible())

    # E9: every icon on screen is explained by the legend.
    shown = set(page.evaluate("() => [...document.querySelectorAll('.cards .ico')].map((e) => [...e.classList].find((c) => c.startsWith('ico-') && c !== 'ico'))"))
    legend = set(page.evaluate("() => [...document.querySelectorAll('.legend .lg-ico')].map((e) => [...e.classList].find((c) => c.startsWith('lg-') && c !== 'lg-ico').slice(3))"))
    missing = {s[4:] for s in shown} - legend - {'plus', 'trash', 'ug'}
    check('E9 legend explains every icon shown', not missing, missing)
    page.screenshot(path=str(SHOTS / 'e-ergonomics.png'))
    ctx.close()

    # L1: no floating panel overlaps another, at common sizes; nothing spills off the canvas.
    for (w, hgt) in [(1920, 1080), (1600, 1000), (1440, 900), (1366, 768), (1280, 800), (1024, 768), (390, 844)]:
        ctx = b.new_context(viewport={'width': w, 'height': hgt}, color_scheme='dark'); page = ctx.new_page()
        page.goto(URL); page.wait_for_timeout(400)
        page.get_by_text('Open the sample shop').click(); page.wait_for_timeout(1000)
        boxes = page.evaluate("""() => {
          const wrap = document.querySelector('.canvas-wrap').getBoundingClientRect();
          const out = [];
          for (const sel of ['.float.bl', '.legend', '.mm-corner', '.schema-pick', '.btn.lost', '.legend-btn']) {
            for (const el of document.querySelectorAll(sel)) {
              const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
              if (!r.width || cs.display === 'none' || cs.visibility === 'hidden' || el.hidden) continue;
              if (sel === '.legend-btn') continue; // lives inside .float.bl
              out.push({ sel, x: r.left, y: r.top, r: r.right, b: r.bottom });
            }
          }
          const rail = document.querySelector('.rail').getBoundingClientRect();
          return { wrap: { x: wrap.left, y: wrap.top, r: wrap.right, b: wrap.bottom }, boxes: out, rail: { x: rail.left, y: rail.top, r: rail.right, b: rail.bottom },
                   topOverflow: document.querySelector('.topbar').scrollWidth > document.querySelector('.topbar').clientWidth };
        }""")
        bad = []
        bx = boxes['boxes']
        for i in range(len(bx)):
            a = bx[i]
            if a['x'] < boxes['wrap']['x'] - 1 or a['r'] > boxes['wrap']['r'] + 1 or a['b'] > boxes['wrap']['b'] + 1: bad.append(f"{a['sel']} spills off the canvas")
            for j in range(i + 1, len(bx)):
                c = bx[j]
                if a['x'] < c['r'] and c['x'] < a['r'] and a['y'] < c['b'] and c['y'] < a['b']: bad.append(f"{a['sel']} overlaps {c['sel']}")
        if boxes['topOverflow']: bad.append('top bar overflows')
        check(f'L1 {w}×{hgt}: floating panels never overlap or spill', not bad, bad)
        page.screenshot(path=str(SHOTS / f'l-{w}.png'))
        ctx.close()
    b.close()

for s, n, i in results: print(f'{s} {n}' + (f'\n     -> {i}' if i else ''))
print(f"\n{sum(r[0] == 'PASS' for r in results)} passed, {sum(r[0] == 'FAIL' for r in results)} failed")
print('ERRORS:', errors or 'none')
sys.exit(1 if any(r[0] == 'FAIL' for r in results) or errors else 0)
