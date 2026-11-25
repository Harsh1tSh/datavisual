"""Upload samples/showcase.sql exactly as a user would (file picker), check the drawing, then
stop the server and check the app still opens with the project (service worker + IndexedDB).
Starts its own server on :5181 so it can stop it. The app skips the service worker on
localhost (so development never shows stale code), so the browser is told that
datavisual.test is this machine and is a secure origin: the same as a hosted URL. Run: python -I -X utf8 tests/e2e/showcase_e2e.py
"""
import pathlib, subprocess, sys, tempfile, time, urllib.request
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2]
SHOTS = ROOT / 'tests/e2e/.shots'
SHOTS.mkdir(parents=True, exist_ok=True)
HOST = 'http://datavisual.test:5181'
URL = HOST + '/'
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

server = subprocess.Popen([sys.executable, '-m', 'http.server', '5181', '--bind', '127.0.0.1'], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1.2)
try:
    with sync_playwright() as pw:
        # Full Chromium (not the headless shell) with a profile: needed for the secure-origin flag.
        ctx = pw.chromium.launch_persistent_context(tempfile.mkdtemp(), channel='chromium', viewport={'width': 1440, 'height': 900},
            args=['--host-resolver-rules=MAP datavisual.test 127.0.0.1', f'--unsafely-treat-insecure-origin-as-secure={HOST}'])
        page = ctx.new_page()
        page.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        page.on('pageerror', lambda e: errors.append(str(e)))

        page.goto(URL); page.wait_for_timeout(600)
        page.get_by_role('button', name='Open migrations').first.click()
        page.get_by_role('tab', name='SQL or dump').click()
        page.locator('input[type=file][accept=".sql,.txt"]').set_input_files(str(ROOT / 'samples/showcase.sql'))
        page.wait_for_timeout(400)
        check('the file picker loads the sample into the import box', 'course marketplace' in page.locator('.dialog textarea').input_value())
        note = page.locator('.dialog .faint').last.inner_text()
        check('the preview says everything was read and the extension is kept, not lost', 'Every table, column, key and enum was read' in note and '2 extensions' in note and 'not modelled' not in note and '⚠' not in note, note)
        page.get_by_role('button', name='Create project').click(); page.wait_for_timeout(1500)
        toast = ' '.join(page.locator('.toast').all_inner_texts())
        check('the project is named after the file and nothing is reported lost', page.locator('.crumb input').input_value() == 'showcase' and 'skipped' not in toast, (page.locator('.crumb input').input_value(), toast))

        cards = page.locator('.cards .card').count()
        external = page.locator('.cards .card.external').count()
        edges = page.locator('.edges .edge').count()
        check('15 tables plus Supabase auth.users are drawn', cards == 16 and external == 1, (cards, external))
        check('all 22 relationships are drawn as lines', edges == 22, edges)
        check('no tables overlap after import', page.evaluate(OVERLAPS) == 0, page.evaluate(OVERLAPS))
        optional = page.locator('.edges .edge.optional').count()
        check('the 4 nullable links are dashed (categories.parent_id, courses.category_id, lessons.preview_video_id, comments.reply_to_id)', optional == 4, optional)
        page.get_by_role('button', name='Fit to screen').click(); page.wait_for_timeout(500)
        page.screenshot(path=str(SHOTS / 'showcase-dark.png'))
        page.evaluate("document.documentElement.dataset.theme = 'light'"); page.wait_for_timeout(200)
        page.screenshot(path=str(SHOTS / 'showcase-light.png'))
        page.evaluate("document.documentElement.dataset.theme = 'dark'")

        # ---- No server: the service worker serves the app, IndexedDB still has the project.
        page.wait_for_function("navigator.serviceWorker && navigator.serviceWorker.controller", timeout=15000)
        page.wait_for_timeout(1500)  # let the install finish caching every file
        controlled = page.evaluate("!!navigator.serviceWorker.controller")
        server.terminate(); server.wait(); time.sleep(0.5)
        try: urllib.request.urlopen('http://127.0.0.1:5181/', timeout=2); down = False
        except Exception: down = True
        check('the server is really stopped (nothing answers on :5181)', down)
        try:
            page.goto(URL); page.wait_for_timeout(1200)
            ok = True
        except Exception as e:
            ok = False; errors.append(f'offline load: {e}')
        check('with the server stopped, the app still opens (service worker)', ok and controlled and page.locator('.pcard').count() >= 2, (ok, controlled))
        if ok:
            page.locator('.pcard', has_text='showcase').first.click(); page.wait_for_timeout(1200)
            check('…and the uploaded project is still there with all its tables (IndexedDB)', page.locator('.cards .card').count() == 16, page.locator('.cards .card').count())
            page.screenshot(path=str(SHOTS / 'showcase-offline.png'))
        ctx.close()
finally:
    if server.poll() is None: server.terminate()

offline_noise = [e for e in errors if 'ERR_CONNECTION_REFUSED' in e or 'Failed to fetch' in e or 'Failed to load resource' in e]
check('no console errors (except expected fetch failures while offline)', not [e for e in errors if e not in offline_noise], errors)
for s, n, i in results: print(f'{s}  {n}' + (f'\n      {i}' if i else ''))
print(f"\n{sum(r[0] == 'PASS' for r in results)}/{len(results)} passed")
sys.exit(0 if all(r[0] == 'PASS' for r in results) else 1)
