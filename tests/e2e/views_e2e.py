"""Large-schema reading and editing, in the real UI (needs the app served on :5173).
  * a guarded migrations folder (tests/fixtures/guarded: enums, FKs and columns inside DO blocks)
    opens with everything read, an honest report, and no false warnings
  * the canvas shows every column, keys only, or table names only, each with its own layout
  * a selected table shows only what it links to, and "Fit these" frames them
  * the details panel closes and stays closed until asked for
  * edits since the last version are marked on the canvas (NEW / EDITED, tinted rows)
  * typing straight after "add column" names it (no lost keys, no shortcuts fired)
Run: python -I -X utf8 tests/e2e/views_e2e.py
"""
import pathlib, sys
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2]
SHOTS = ROOT / 'tests/e2e/.shots'
SHOTS.mkdir(parents=True, exist_ok=True)
URL = 'http://127.0.0.1:5173/'
results, errors = [], []

def check(name, cond, info=''):
    results.append(('PASS' if cond else 'FAIL', name, '' if cond else str(info)[:600]))

OVERLAPS = """() => {
  const r = [...document.querySelectorAll('.cards .card .body')].map((b) => b.getBoundingClientRect());
  let n = 0;
  for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++)
    if (r[i].left < r[j].right - 1 && r[j].left < r[i].right - 1 && r[i].top < r[j].bottom - 1 && r[j].top < r[i].bottom - 1) n++;
  return n;
}"""
CARD_ID = """(n) => { for (const c of document.querySelectorAll('.cards .card')) {
  const t = [...c.querySelector('.title').childNodes].filter((x) => x.nodeName !== 'title').map((x) => x.textContent).join('').trim();
  if (t === n) return c.dataset.t; } return null; }"""

def card(page, name):
    return page.locator(f'.cards .card[data-t="{page.evaluate(CARD_ID, name)}"]')

def go_to(page, name):
    page.mouse.click(30, 400); page.keyboard.press('Escape')
    page.keyboard.press('Control+k'); page.keyboard.type(name); page.wait_for_timeout(120)
    page.locator('.palette li').filter(has_text=name).first.click(); page.wait_for_timeout(450)

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1440, 'height': 900}, color_scheme='dark')
    page = ctx.new_page()
    page.on('console', lambda m: errors.append(f'{m.type}: {m.text}') if m.type == 'error' else None)
    page.on('pageerror', lambda e: errors.append(f'pageerror: {e}'))
    page.goto(URL); page.wait_for_timeout(600)

    # 1. A guarded migrations folder.
    files = sorted(str(f) for f in (ROOT / 'tests/fixtures/guarded').glob('*.sql'))
    page.get_by_role('button', name='Open migrations').click(); page.wait_for_timeout(300)
    page.locator('input[type=file][accept=".sql"]').set_input_files(files); page.wait_for_timeout(300)
    page.get_by_role('button', name='Open 3 migrations').click(); page.wait_for_timeout(1500)
    toast = page.locator('#toasts').inner_text()
    check('G1 toast: enums and links inside DO blocks were read', '4 tables, 1 enums, 3 links' in toast and 'Every table, column, key and enum was read' in toast, toast)
    check('G1 toast: nothing reported lost or unread', 'not modelled' not in toast and '⚠' not in toast, toast)
    page.get_by_role('tab', name='Versions').click(); page.wait_for_timeout(300)
    titles = page.locator('.vtitle').all_inner_texts()
    check('G2 no version carries a warning chip', not [t for t in titles if '⚠' in t], titles)
    page.locator('.vbtn', has_text='columns_in_guards').click(); page.wait_for_timeout(300)
    report = page.locator('.read-report').inner_text()
    check('G3 the report says why statements were kept as written', '1 dynamic statement' in report and '1 data change' in report and '1 note' in report, report)
    loan = card(page, 'loan')
    check('G4 the enum column has its enum type', 'loan_status' in loan.text_content(), loan.text_content())

    # 2. A bigger schema: levels of detail.
    page.goto(URL); page.wait_for_timeout(500)
    page.get_by_role('button', name='Open migrations').click(); page.wait_for_timeout(300)
    page.get_by_role('tab', name='SQL or dump').click(); page.wait_for_timeout(200)
    page.locator('.dialog textarea').fill((ROOT / 'samples/showcase.sql').read_text(encoding='utf8')); page.wait_for_timeout(300)
    page.get_by_role('button', name='Create project').click(); page.wait_for_timeout(1500)
    rows_all = page.locator('.cards .row').count()
    edges_all = page.locator('.edges .edge').count()
    page.get_by_role('button', name='Keys', exact=True).click(); page.wait_for_timeout(600)
    rows_keys = page.locator('.cards .row').count()
    check('V1 Keys shows fewer rows, every link still drawn', 0 < rows_keys < rows_all and page.locator('.edges .edge').count() == edges_all, (rows_all, rows_keys, edges_all))
    check('V1 Keys cards say how many columns are hidden', page.locator('.cards .more').count() > 0)
    check('V1 Keys layout has no overlapping cards', page.evaluate(OVERLAPS) == 0, page.evaluate(OVERLAPS))
    page.get_by_role('button', name='Tables', exact=True).click(); page.wait_for_timeout(600)
    check('V2 Tables shows no column rows', page.locator('.cards .row').count() == 0)
    check('V2 Tables layout has no overlapping cards', page.evaluate(OVERLAPS) == 0, page.evaluate(OVERLAPS))
    check('V2 Tables still draws the links (pairs merged)', 0 < page.locator('.edges .edge').count() <= edges_all, page.locator('.edges .edge').count())
    page.screenshot(path=str(SHOTS / 'v-tables.png'))
    # Dragging in a compact view moves only that view's layout.
    box = card(page, 'orders').locator('.title').bounding_box()
    page.mouse.move(box['x'] + 5, box['y'] + 5); page.mouse.down(); page.mouse.move(box['x'] + 125, box['y'] + 65, steps=6); page.mouse.up(); page.wait_for_timeout(300)
    moved = card(page, 'orders').locator('.title').bounding_box()
    check('V3 a card can be moved in the Tables view', abs(moved['x'] - box['x']) > 60, (box, moved))
    page.get_by_role('button', name='Columns', exact=True).click(); page.wait_for_timeout(600)
    check('V3 back in Columns, nothing was edited by that move', page.locator('.changes-chip').inner_text().strip() == '0', page.locator('.changes-chip').inner_text())
    page.get_by_role('button', name='Tables', exact=True).click(); page.wait_for_timeout(400)
    page.reload(); page.wait_for_timeout(1200)
    check('V4 the level of detail survives a reload', page.locator('.seg button.on').inner_text() == 'Tables' and page.locator('.cards .row').count() == 0)

    # 3. Focus on one table.
    go_to(page, 'orders')
    bar = page.locator('.focus-bar')
    check('F1 the focus bar names the table and its links', bar.is_visible() and 'orders' in bar.inner_text() and 'linked to' in bar.inner_text(), bar.inner_text())
    dim = page.locator('.cards .card.dim').count()
    total = page.locator('.cards .card').count()
    n_linked = int(bar.inner_text().split('linked to ')[1].split(' ')[0])
    check('F2 every table not linked to it is faded', dim == total - 1 - n_linked, (dim, total, n_linked))
    check('F2 lines that do not touch it are faded too', page.locator('.edges .edge.hot').count() >= n_linked and page.locator('.edges .edge.dim').count() > 0)
    page.get_by_role('button', name='Fit these').click(); page.wait_for_timeout(500)
    wrap = page.locator('.canvas-wrap').bounding_box()
    lit = page.evaluate("() => [...document.querySelectorAll('.cards .card:not(.dim) .body')].map((e) => e.getBoundingClientRect()).map((r) => [r.left, r.top, r.right, r.bottom])")
    inside = all(r[0] >= wrap['x'] - 1 and r[2] <= wrap['x'] + wrap['width'] + 1 and r[1] >= wrap['y'] - 1 and r[3] <= wrap['y'] + wrap['height'] + 1 for r in lit)
    check('F3 "Fit these" puts the table and everything it links to on screen', inside and len(lit) == n_linked + 1, (len(lit), n_linked))
    page.get_by_role('button', name='Only linked ✓').click(); page.wait_for_timeout(300)
    check('F4 "Only linked" can be switched off', page.locator('.cards .card.dim').count() == 0)
    page.get_by_role('button', name='Only linked').click(); page.wait_for_timeout(300)
    page.keyboard.press('Escape'); page.wait_for_timeout(300)
    check('F5 Esc clears the focus', not bar.is_visible() and page.locator('.cards .card.dim').count() == 0)
    page.screenshot(path=str(SHOTS / 'v-focus.png'))

    # 4. The details panel.
    page.get_by_role('button', name='Columns', exact=True).click(); page.wait_for_timeout(500)
    page.get_by_role('button', name='Hide panel').click(); page.wait_for_timeout(300)
    rail_w = page.locator('.rail').bounding_box()
    check('P1 the close button hides the panel', rail_w is None or rail_w['width'] < 2, rail_w)
    card(page, 'courses').locator('.title').click(); page.wait_for_timeout(400)
    go_to(page, 'lessons')
    check('P2 picking tables (click or search) does not reopen it', 'rail-closed' in page.locator('.editor').get_attribute('class'))
    page.get_by_role('button', name='Details').click(); page.wait_for_timeout(300)
    check('P3 the Details button brings it back', 'rail-closed' not in page.locator('.editor').get_attribute('class'))
    page.keyboard.press(']'); page.wait_for_timeout(200)
    check('P4 ] toggles it', 'rail-closed' in page.locator('.editor').get_attribute('class'))
    page.keyboard.press(']'); page.wait_for_timeout(200)
    scroll_x = page.evaluate("document.querySelector('.rail-body').scrollWidth - document.querySelector('.rail-body').clientWidth")
    check('P5 the panel never scrolls sideways', page.evaluate("getComputedStyle(document.querySelector('.rail-body')).overflowX") == 'hidden', scroll_x)

    # 5. Changes are marked on the canvas; typing right after "add column" names it.
    go_to(page, 'lessons')
    n_tables = page.locator('.cards .card').count()
    page.keyboard.press('c'); page.keyboard.type('nickname'); page.keyboard.press('Enter'); page.wait_for_timeout(700)
    check('K1 typing straight away names the new column (no lost keys)', 'nickname' in card(page, 'lessons').text_content(), card(page, 'lessons').text_content())
    check('K1 and a name starting with "n" does not create a table', page.locator('.cards .card').count() == n_tables)
    prod = card(page, 'lessons')
    check('C1 the edited table is tagged EDITED with a count', prod.locator('.mark-tag').text_content().startswith('EDITED · 1'), prod.locator('.mark-tag').text_content() if prod.locator('.mark-tag').count() else 'none')
    check('C1 the new column row is tinted and dotted', prod.locator('.row.mark-added .mark-dot').count() == 1)
    page.keyboard.press('Escape'); page.keyboard.press('n'); page.wait_for_timeout(700); page.keyboard.press('Enter'); page.wait_for_timeout(300)
    check('C2 a new table is tagged NEW', page.locator('.cards .card.mark-added .mark-tag', has_text='NEW').count() == 1)
    page.screenshot(path=str(SHOTS / 'v-changes.png'))
    ctx.close()

    # 6. No floating control overlaps another, at common sizes, with a table selected.
    for (w, hgt) in [(1920, 1080), (1440, 900), (1280, 800), (1024, 768), (390, 844)]:
        ctx = b.new_context(viewport={'width': w, 'height': hgt}, color_scheme='dark'); page = ctx.new_page()
        page.goto(URL); page.wait_for_timeout(400)
        page.get_by_text('Open the sample shop').click(); page.wait_for_timeout(1000)
        # A phone opens on one table rather than a tiny overview: pick a card that is on screen.
        i = page.evaluate("""() => [...document.querySelectorAll('.cards .card .title')].findIndex((t) => {
          const r = t.getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })""")
        page.locator('.cards .card .title').nth(max(i, 0)).click(); page.wait_for_timeout(400)
        bad = page.evaluate("""() => {
          const out = [], bad = [];
          for (const sel of ['.float.bl', '.legend', '.mm-corner', '.view-ctl', '.focus-bar', '.rail-open']) {
            for (const el of document.querySelectorAll(sel)) {
              const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
              if (!r.width || cs.display === 'none' || cs.visibility === 'hidden' || el.hidden) continue;
              out.push({ sel, x: r.left, y: r.top, r: r.right, b: r.bottom });
            }
          }
          for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) {
            const a = out[i], c = out[j];
            if (a.x < c.r && c.x < a.r && a.y < c.b && c.y < a.b) bad.push(`${a.sel} overlaps ${c.sel}`);
          }
          return bad;
        }""")
        check(f'L {w}×{hgt}: detail switch, focus bar and other controls never overlap', not bad, bad)
        widths = page.evaluate("() => [...document.querySelectorAll('.seg button')].map((e) => e.getBoundingClientRect().width)")
        check(f'L {w}×{hgt}: all three detail buttons are visible', len(widths) == 3 and min(widths) > 30, widths)
        ctx.close()
    b.close()

for s, n, i in results: print(f'{s} {n}' + (f'\n     -> {i}' if i else ''))
print(f"\n{sum(r[0] == 'PASS' for r in results)} passed, {sum(r[0] == 'FAIL' for r in results)} failed")
print('ERRORS:', errors or 'none')
sys.exit(1 if any(r[0] == 'FAIL' for r in results) or errors else 0)
