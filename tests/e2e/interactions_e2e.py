"""Interaction tests, measured, not eyeballed:
corner buttons outside the card, ＋ creates a table, Add column row, nothing moves on row
hover, type picker, and connection hints that say why a link can't be made.
Run with the app on :5173:  python -I -X utf8 tests/e2e/interactions_e2e.py
"""
import pathlib, sys
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2]
SHOTS = ROOT / 'tests/e2e/.shots'; SHOTS.mkdir(parents=True, exist_ok=True)
URL = 'http://127.0.0.1:5173/'
results, errors = [], []
def check(name, cond, info=''): results.append(('PASS' if cond else 'FAIL', name, '' if cond else str(info)[:500]))

SQL = """create table users (id uuid primary key, email text unique not null, nickname text);
create table posts (id bigint primary key, title text not null, body text);
create table logs (line text);
create table pairs (a int, b int, primary key (a, b));"""

NAMES = """() => Object.fromEntries([...document.querySelectorAll('.cards .card')].map((c) => [
  [...c.querySelector('.title').childNodes].filter((x) => x.nodeName !== 'title').map((x) => x.textContent).join('').trim(),
  { id: c.dataset.t, cols: [...c.querySelectorAll('[data-c]')].map((r) => ({ id: r.dataset.c, name: r.querySelector('.cname').textContent,
     type: [...r.querySelector('.ctype').childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('') })) }]))"""
def T(page): return page.evaluate(NAMES)
def card(page, n): return page.locator(f'.cards .card[data-t="{T(page)[n]["id"]}"]')
def row(page, t, c): return page.locator(f'.cards [data-c="{next(x["id"] for x in T(page)[t]["cols"] if x["name"] == c)}"]')
def box(loc): return loc.bounding_box()
def center(b): return (b['x'] + b['width'] / 2, b['y'] + b['height'] / 2)
def near(a, b, tol=2.5): return abs(a[0] - b[0]) <= tol and abs(a[1] - b[1]) <= tol
def fit(page): page.get_by_role('button', name='Fit to screen').click(); page.wait_for_timeout(350)

with sync_playwright() as p:
    br = p.chromium.launch()
    ctx = br.new_context(viewport={'width': 1440, 'height': 900}, color_scheme='dark')
    page = ctx.new_page()
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
    page.goto(URL); page.wait_for_timeout(500)
    page.get_by_role('button', name='Open migrations').first.click()
    page.get_by_role('tab', name='SQL or dump').click()
    page.fill('.dialog textarea', SQL); page.get_by_role('button', name='Create project').click(); page.wait_for_timeout(1000)
    fit(page)

    # I1 corner buttons sit on the corners, half outside the card.
    c = card(page, 'posts'); c.hover(); page.wait_for_timeout(200)
    body = box(c.locator('.body'))
    dl, ad = box(c.locator('.corner.del')), box(c.locator('.corner.add'))
    check('I1 delete button is centred on the top-right corner', near(center(dl), (body['x'] + body['width'], body['y'])), (center(dl), body))
    check('I1 ＋ button is centred on the bottom-right corner', near(center(ad), (body['x'] + body['width'], body['y'] + body['height'])), (center(ad), body))
    check('I1 both stick out of the card', dl['x'] + dl['width'] > body['x'] + body['width'] + 5 and ad['y'] + ad['height'] > body['y'] + body['height'] + 5)
    check('I1 visible on hover', float(c.locator('.corner.del').evaluate('(e) => getComputedStyle(e).opacity')) > 0.95)
    page.screenshot(path=str(SHOTS / 'i1-corners.png'), clip={'x': body['x'] - 40, 'y': body['y'] - 40, 'width': body['width'] + 80, 'height': body['height'] + 80})

    # I2 ＋ on the corner makes a new table beside this one.
    before = set(T(page))
    c.locator('.corner.add').click(); page.wait_for_selector('.inline-in')
    page.fill('.inline-in', 'comments'); page.keyboard.press('Enter'); page.wait_for_timeout(250)
    after = T(page)
    check('I2 corner ＋ creates a new table', set(after) - before == {'comments'}, set(after) - before)
    nb, pb = box(card(page, 'comments').locator('.body')), box(card(page, 'posts').locator('.body'))
    check('I2 placed to the right of its table', nb['x'] > pb['x'] + pb['width'], (nb, pb))
    rects = [box(card(page, n).locator('.body')) for n in after]
    overl = [(i, j) for i in range(len(rects)) for j in range(i + 1, len(rects)) if rects[i]['x'] < rects[j]['x'] + rects[j]['width'] and rects[j]['x'] < rects[i]['x'] + rects[i]['width'] and rects[i]['y'] < rects[j]['y'] + rects[j]['height'] and rects[j]['y'] < rects[i]['y'] + rects[i]['height']]
    check('I2 and it overlaps nothing', not overl, overl)

    # I4 "Add column" row: visible without hover, adds named columns one per click.
    fit(page)
    add = card(page, 'posts').locator('.add-col')
    check('I4 Add column row is visible without hovering', float(add.evaluate('(e) => getComputedStyle(e).opacity')) > 0.95 and add.is_visible())
    add.click(); page.wait_for_timeout(450)
    check('I4 first click adds column_1 and opens its name for typing', page.locator('.inline-in').count() == 1 and page.input_value('.inline-in') == 'column_1')
    card(page, 'posts').locator('.add-col').click(); page.wait_for_timeout(450)
    names = [x['name'] for x in T(page)['posts']['cols']]
    check('I4 second click adds column_2 without naming column_1 first', names[-2:] == ['column_1', 'column_2'], names)
    page.keyboard.press('Escape'); page.wait_for_timeout(150)

    # I5 hovering a row must not move its type (so the type stays easy to click).
    fit(page)
    r = row(page, 'posts', 'title')
    page.mouse.move(5, 5); page.wait_for_timeout(200)
    t0 = box(r.locator('.ctype'))
    r.hover(); page.wait_for_timeout(250)
    t1 = box(r.locator('.ctype'))
    check('I5 type text stays exactly where it is on hover', abs(t0['x'] - t1['x']) < 0.5 and abs(t0['y'] - t1['y']) < 0.5, (t0, t1))
    rd = box(r.locator('.row-del'))
    check('I5 delete icon does not cover the type', rd['x'] >= t1['x'] + t1['width'] - 0.5, (rd, t1))
    check('I6 delete icon shows on hover', float(r.locator('.row-del').evaluate('(e) => getComputedStyle(e).opacity')) > 0.95)
    page.screenshot(path=str(SHOTS / 'i5-row-hover.png'), clip={'x': t1['x'] - 260, 'y': t1['y'] - 60, 'width': 420, 'height': 140})
    row(page, 'posts', 'column_2').hover(); row(page, 'posts', 'column_2').locator('.row-del').click(); page.wait_for_timeout(200)
    check('I6 one click deletes the column', 'column_2' not in [x['name'] for x in T(page)['posts']['cols']])

    # I7 type picker from the canvas.
    def picker_for(t, cname):
        fit(page); row(page, t, cname).locator('.ctype').dblclick(); page.wait_for_selector('.type-pop')
    picker_for('posts', 'body')
    page.screenshot(path=str(SHOTS / 'i7-type-picker.png'))
    groups = page.locator('.tp-group').all_inner_texts()
    check('I7 picker lists every group of types', all(g.upper() in [x.upper() for x in groups] for g in ['Numbers', 'Text', 'Date & time', 'JSON & structured', 'Network', 'Ranges', 'Geometry', 'AI & embeddings']), groups)
    page.fill('.tp-search', 'timest'); page.wait_for_timeout(100)
    first = page.locator('.tp-item b').first.inner_text()
    check('I7 search "timest" puts timestamptz/timestamp first', first in ('timestamptz', 'timestamp'), first)
    page.fill('.tp-search', 'embedding'); page.wait_for_timeout(100)
    check('I7 search by meaning: "embedding" finds vector(1536), marked as an extension', page.locator('.tp-item.on b').inner_text() == 'vector(1536)' and page.locator('.tp-item.on em').inner_text() == 'vector')
    page.fill('.tp-search', 'uuid'); page.keyboard.press('Enter'); page.wait_for_timeout(200)
    check('I7 Enter sets the type (uuid)', next(x['type'] for x in T(page)['posts']['cols'] if x['name'] == 'body') == 'uuid')
    picker_for('posts', 'body'); page.fill('.tp-search', 'varchar(50)'); page.keyboard.press('Enter'); page.wait_for_timeout(200)
    check('I7 sizes typed directly: varchar(50)', next(x['type'] for x in T(page)['posts']['cols'] if x['name'] == 'body') == 'varchar(50)')
    picker_for('posts', 'body'); page.fill('.tp-search', 'text'); page.locator('.tp-arr').click(); page.keyboard.press('Enter'); page.wait_for_timeout(200)
    check('I7 Array toggle makes text[]', next(x['type'] for x in T(page)['posts']['cols'] if x['name'] == 'body') == 'text[]')
    picker_for('posts', 'body'); page.fill('.tp-search', 'jsonb'); page.keyboard.press('Escape'); page.wait_for_timeout(150)
    check('I7 Esc changes nothing', next(x['type'] for x in T(page)['posts']['cols'] if x['name'] == 'body') == 'text[]' and page.locator('.type-pop').count() == 0)
    picker_for('posts', 'body'); page.fill('.tp-search', 'money')
    opts = page.locator('.tp-item b').all_inner_texts()[:3]
    check('I7 "money" offers numeric (exact) and money', 'money' in opts and 'numeric(12,2)' in opts, opts)
    page.keyboard.press('Escape')

    # I8 inspector uses the same picker.
    fit(page); card(page, 'posts').locator('.title').click(); page.wait_for_timeout(200)
    idx = [x['name'] for x in T(page)['posts']['cols']].index('body')
    page.locator('.rail .col').nth(idx).locator('.type-btn').click(); page.wait_for_selector('.type-pop')
    check('I8 picker shows the column is an array (text[]) with the toggle on', 'on' in (page.locator('.tp-arr').get_attribute('class') or ''))
    page.fill('.tp-search', 'jsonb'); page.locator('.tp-arr').click(); page.keyboard.press('Enter'); page.wait_for_timeout(250)
    got = next(x['type'] for x in T(page)['posts']['cols'] if x['name'] == 'body')
    check('I8 inspector type button uses the picker', got == 'jsonb', (got, idx, page.locator('.rail .col').nth(idx).locator('.type-btn').inner_text(), page.locator('.rail .col').nth(idx).locator('input').first.input_value()))

    # I9 connecting: live hint says what will happen, or why not, and the drop explains itself.
    def drag_hint(src_t, src_c, target, drop=True, shot=None):
        fit(page); card(page, src_t).hover()
        hb = box(row(page, src_t, src_c).locator('.handle'))
        page.mouse.move(*center(hb)); page.mouse.down()
        tb = box(target)
        page.mouse.move(*center(tb), steps=8); page.wait_for_timeout(120)
        hint = page.locator('.link-hint')
        info = (hint.get_attribute('class') or '', hint.inner_text() if hint.count() else '')
        if shot: page.screenshot(path=str(SHOTS / shot))
        page.mouse.up() if drop else None
        page.wait_for_timeout(250)
        return info
    cls, txt = drag_hint('posts', 'title', card(page, 'logs').locator('.title'), shot='i9-hint-bad.png')
    check('I9 red hint over a table with no key, saying why', 'bad' in cls and 'logs has no primary key' in txt, (cls, txt))
    toast = page.locator('.toast').last.inner_text()
    check('I9 dropping anyway explains "Not connected: …"', 'Not connected' in toast and 'no primary key' in toast, toast)
    cls, txt = drag_hint('posts', 'title', card(page, 'pairs').locator('.title'))
    check('I9 composite key explained', 'bad' in cls and 'made of 2 columns' in txt, txt)
    cls, txt = drag_hint('users', 'nickname', row(page, 'posts', 'body').locator('.cname'))
    check('I9 neither side unique explained, with the fix', 'bad' in cls and 'Neither users.nickname nor posts.body is unique' in txt, txt)
    cls, txt = drag_hint('users', 'id', page.locator('.canvas .bg'))
    check('I9 over empty space: tells you where to drop', 'Drop on a table' in txt, txt)
    check('I9 dropping on empty space explains', 'Not connected' in page.locator('.toast').last.inner_text())
    cls, txt = drag_hint('users', 'id', card(page, 'posts').locator('.title'), shot='i9-hint-ok.png')
    check('I9 green hint describes the result before you let go', 'ok' in cls and 'Adds posts.user_id → users.id: one user has many posts' in txt, (cls, txt))
    check('I9 and the drop does exactly that', 'user_id' in [x['name'] for x in T(page)['posts']['cols']])

    # I10 extension types bring their extension into the migration.
    picker_for('posts', 'body'); page.fill('.tp-search', 'vector'); page.keyboard.press('Enter'); page.wait_for_timeout(200)
    page.get_by_role('tab', name='Changes').click(); page.wait_for_timeout(300)
    sql = page.locator('.rail .code').inner_text()
    check('I10 vector column → "create extension if not exists vector" in the SQL', 'create extension if not exists vector' in sql)

    # Light theme look at the same states.
    page.evaluate("document.documentElement.dataset.theme = 'light'"); fit(page)
    card(page, 'posts').hover(); page.wait_for_timeout(200)
    page.screenshot(path=str(SHOTS / 'i-light.png'))
    br.close()

for s, n, i in results: print(f'{s} {n}' + (f'\n     -> {i}' if i else ''))
print(f"\n{sum(r[0] == 'PASS' for r in results)} passed, {sum(r[0] == 'FAIL' for r in results)} failed")
print('ERRORS:', errors or 'none')
sys.exit(1 if any(r[0] == 'FAIL' for r in results) or errors else 0)
