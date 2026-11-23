"""End-to-end in the real UI: open a migrations folder, edit, save, check the new file is
only the delta; drag-to-link; keyboard; phone layout. Prints PASS/FAIL lines and errors."""
import sys, pathlib, glob
from playwright.sync_api import sync_playwright

SP = pathlib.Path(__file__).parent / '.fixture'
OUT = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else pathlib.Path(__file__).parent / '.shots')
OUT.mkdir(parents=True, exist_ok=True)
URL = 'http://127.0.0.1:5173/'
errors, results = [], []

def check(name, cond, info=''):
    results.append(f"{'PASS' if cond else 'FAIL'} {name}{' :: ' + str(info) if info and not cond else ''}")

def attach(page):
    page.on('console', lambda m: errors.append(f'{m.type}: {m.text}') if m.type == 'error' else None)
    page.on('pageerror', lambda e: errors.append(f'pageerror: {e}'))

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1440, 'height': 900}, color_scheme='dark', accept_downloads=True)
    page = ctx.new_page(); attach(page)
    page.goto(URL); page.wait_for_timeout(700)

    # 1. Open existing migrations (the folder input is hidden; set files directly).
    page.get_by_role('button', name='Open migrations').click(); page.wait_for_timeout(300)
    files = sorted(glob.glob(str(SP / 'myshop/supabase/migrations/*.sql')))
    page.locator('input[type=file][accept=".sql"]').set_input_files(files)
    page.wait_for_timeout(500)
    page.screenshot(path=str(OUT / '11-open-migrations.png'))
    page.get_by_role('button', name='Open 3 migrations').click(); page.wait_for_timeout(1500)
    check('migrations open as a project', '#/p/' in page.url, page.url)
    page.get_by_role('tab', name='Versions').click(); page.wait_for_timeout(300)
    vt = page.locator('.vtitle').all_inner_texts()
    check('three versions marked applied', len(vt) == 3 and all('applied' in t for t in vt), vt)
    check('original filename kept', page.locator('.vmeta').first.inner_text().startswith('20261120090000_tidy.sql'), page.locator('.vmeta').first.inner_text())
    page.screenshot(path=str(OUT / '12-imported-versions.png'))
    check('no pending changes after import', page.locator('.changes-chip').inner_text().strip() == '0', page.locator('.changes-chip').inner_text())

    # 2. Edit: add a table with N, rename it, add a column.
    page.locator('.canvas').click(position={'x': 300, 'y': 700})
    page.keyboard.press('n'); page.wait_for_timeout(300)
    name_in = page.locator('.insp-head input')
    name_in.fill('coupons'); page.wait_for_timeout(200)
    page.get_by_role('button', name='Column', exact=True).click(); page.wait_for_timeout(200)
    col = page.locator('.col').last.locator('input').first
    col.fill('code'); page.wait_for_timeout(500)
    chip = page.locator('.changes-chip').inner_text().strip()
    check('edits show as pending changes', chip != '0', chip)

    # 3. Drag-to-link: from coupons.code handle onto profiles.
    edges_before = page.locator('.edge').count()
    card = page.locator('.card', has=page.locator('text=coupons')).first
    handle = card.locator('[data-handle]').last
    target = page.locator('.card', has=page.locator('text=profiles')).first
    hb, tb = handle.bounding_box(), target.bounding_box()
    page.mouse.move(hb['x'] + hb['width'] / 2, hb['y'] + hb['height'] / 2)
    card.hover()
    page.mouse.move(hb['x'] + hb['width'] / 2, hb['y'] + hb['height'] / 2)
    page.mouse.down(); page.mouse.move(tb['x'] + 40, tb['y'] + 15, steps=8); page.mouse.up()
    page.wait_for_timeout(500)
    check('drag-to-link creates a relationship', page.locator('.edge').count() == edges_before + 1, (edges_before, page.locator('.edge').count()))

    page.get_by_role('tab', name='Changes').click(); page.wait_for_timeout(400)
    ops = page.locator('.op').all_inner_texts()
    check('changes list the new table', any('Create table coupons' in o for o in ops), ops)
    page.screenshot(path=str(OUT / '13-changes-after-edit.png'))
    page.locator('.save-box input.input').fill('add_coupons')
    if page.locator('.review input').count(): page.locator('.review input').check()
    page.locator('.save-box .btn.primary').click(); page.wait_for_timeout(800)
    with page.expect_download() as dl:
        page.locator('.vbody [aria-label="Download"]').click()
    path = dl.value.path()
    text = open(path, encoding='utf-8').read()
    check('new migration file name', dl.value.suggested_filename.endswith('_add_coupons.sql'), dl.value.suggested_filename)
    check('new file creates only coupons', 'create table public.coupons' in text and 'create table public.profiles' not in text, text[:400])
    page.screenshot(path=str(OUT / '14-after-save.png'))

    # 4. Inspector + import dialog + export menu screenshots.
    page.locator('.card', has=page.locator('text=orders')).first.click(position={'x': 60, 'y': 18}); page.wait_for_timeout(300)
    page.locator('.col').nth(2).locator('[aria-label="More column options"]').click(); page.wait_for_timeout(300)
    page.screenshot(path=str(OUT / '15-inspector-open-column.png'))
    page.get_by_role('button', name='Import').click(); page.wait_for_timeout(300)
    page.get_by_role('tab', name='From Supabase').click(); page.wait_for_timeout(200)
    page.screenshot(path=str(OUT / '16-import-supabase.png'))
    page.keyboard.press('Escape')
    page.keyboard.press('Control+k'); page.keyboard.type('stat'); page.wait_for_timeout(300)
    page.screenshot(path=str(OUT / '17-search.png'))
    page.keyboard.press('Enter'); page.wait_for_timeout(500)

    # 5. Reload: everything persisted.
    page.reload(); page.wait_for_timeout(1200)
    check('persists across reload', page.locator('.card', has=page.locator('text=coupons')).count() == 1)
    ctx.close()

    # 6. Phone.
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, color_scheme='dark', is_mobile=True, has_touch=True)
    page = ctx.new_page(); attach(page)
    page.goto(URL); page.wait_for_timeout(700)
    page.screenshot(path=str(OUT / '18-phone-home.png'), full_page=False)
    page.get_by_text('Open the sample shop').click(); page.wait_for_timeout(1400)
    page.screenshot(path=str(OUT / '19-phone-editor.png'))
    page.get_by_role('tab', name='Changes').click(); page.wait_for_timeout(500)
    page.screenshot(path=str(OUT / '20-phone-sheet.png'))
    sw = page.evaluate('document.documentElement.scrollWidth')
    check('no horizontal scroll on phone', sw <= 390, sw)
    ctx.close()
    b.close()

print('\n'.join(results))
print('ERRORS:', errors or 'none')
