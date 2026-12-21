"""End-to-end test: runs the real app in Chrome against a fake Supabase and a fake AI provider.
The fake Supabase runs the REAL server function (supabase/functions/refute-ai/index.ts) in the page.

Usage (from the project folder):
    pip install playwright && python -m playwright install chromium
    python tests/e2e/e2e.py
Set CHROME_PATH to use an installed Chrome instead of Playwright's Chromium.
Screenshots are written to tests/e2e/screenshots/.
"""
import json, re, subprocess, time, sys, os
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
SHOTS = Path(os.environ.get('SHOTS_DIR', HERE / 'screenshots'))
SHOTS.mkdir(parents=True, exist_ok=True)
PORT = int(os.environ.get('E2E_PORT', '8765'))
srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT), '-d', str(ROOT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
BASE = f'http://localhost:{PORT}/'
MOCK_SB = (HERE / 'mock-supabase.js').read_text()
FUNCTION = (ROOT / 'supabase/functions/refute-ai/index.ts').read_text()
CONFIG = """export const CONFIG = { appName: 'Refute', sourceUrl: 'https://github.com/example/refute',
  supabaseUrl: 'https://test.supabase.co', supabaseKey: 'sb_publishable_test' };"""
FAIL_NEXT = [0]
calls = []
KEYS_USED = []
CORS = {'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*'}


def groq(route, request):
    if request.method == 'OPTIONS':
        return route.fulfill(status=204, headers=CORS)
    assert request.headers.get('authorization') in ('Bearer gsk_test_key_1234', 'Bearer gsk_student_key_9999'), 'a known key is used'
    KEYS_USED.append(request.headers.get('authorization'))
    if request.url.endswith('/models'):
        return route.fulfill(status=200, headers={**CORS, 'content-type': 'application/json'}, body=json.dumps({'data': [
            {'id': 'whisper-large-v3', 'active': True}, {'id': 'openai/gpt-oss-20b', 'active': True}, {'id': 'llama-3.3-70b-versatile', 'active': True}]}))
    body = json.loads(request.post_data)
    calls.append(body)
    if FAIL_NEXT[0]:
        FAIL_NEXT[0] -= 1
        return route.fulfill(status=429, headers={**CORS, 'content-type': 'application/json'}, body=json.dumps({'error': {'message': 'Rate limit reached'}}))
    return route.fulfill(status=200, headers={**CORS, 'content-type': 'application/json'}, body=json.dumps({'choices': [{'message': {'content': answer(body)}}]}))


CUSTOM_CALLS = []
def custom_llm(route, request):
    # Another provider (OpenAI-compatible) with no model list and no JSON mode
    if request.method == 'OPTIONS':
        return route.fulfill(status=204, headers=CORS)
    assert request.headers.get('authorization') == 'Bearer sk-custom-key-42', 'the custom key is used'
    assert request.headers.get('x-title') == 'Refute class', 'the extra header is sent'
    if request.url.endswith('/models'):
        return route.fulfill(status=404, headers={**CORS, 'content-type': 'application/json'}, body=json.dumps({'error': 'not found'}))
    body = json.loads(request.post_data)
    CUSTOM_CALLS.append(body)
    if body.get('response_format'):
        return route.fulfill(status=400, headers={**CORS, 'content-type': 'application/json'}, body=json.dumps({'error': {'message': 'response_format is not supported'}}))
    return route.fulfill(status=200, headers={**CORS, 'content-type': 'application/json'}, body=json.dumps({'choices': [{'message': {'content': answer(body)}}]}))


def answer(body):
    sysmsg = body['messages'][0]['content']
    if 'impartial examiner' in sysmsg:
        user = body['messages'][-1]['content']
        lines = [l for l in user.split('\n') if l.startswith('STUDENT:')]
        def points(text):
            found = []
            if 'bias' in text: found.append(1)
            if 'internet' in text: found.append(2)
            if 'margin of error' in text and 'random' in text: found.append(3)
            return found
        met = points(' '.join(lines).lower())
        latest = lines[-1].lower() if lines else ''
        # A message that just lists a point ("Point: ...") ignores the AI's question.
        engaged = not latest.startswith('student: point')
        # The AI's reply just before the latest student message
        before = [l for l in user.split('\n') if l.startswith(('STUDENT:', 'TANVIR:'))]
        last_ai = next((l for l in reversed(before[:max(0, len(before) - 1)]) if l.startswith('TANVIR:')), '')
        ai_on_topic = 'cricket' not in last_ai.lower()
        content = json.dumps({'met': met, 'latest': points(latest), 'engaged': engaged, 'ai_on_topic': ai_on_topic, 'notes': f'Covered {len(met)} points so far.'})
    elif 'supportive university tutor' in sysmsg:
        content = "### Why the claim was wrong\nA big sample only shrinks **random** error.\n\n### What you argued well\n- You explained selection bias clearly.\n\n### What you missed\n- Self-selection.\n\n### Try next time\nName who chooses to answer."
    elif 'connection test' in sysmsg:
        content = 'ready'
    elif 'concede sincerely' in sysmsg:
        content = "You're right. I was wrong: a big sample can't fix who was left out, and the margin of error assumed a random sample. Thank you."
    elif 'restate your original claim' in sysmsg:
        content = "Never mind that. My point stands: 12,000 people tell us how the whole country will vote. Prove me wrong."
    elif 'drift' in body['messages'][-1]['content'].lower():
        content = "Speaking of numbers, do you follow cricket? Which team do you think will win the next World Cup?"
    else:
        content = "Hmm, I'm not convinced. With 12,000 people the estimate is very precise. Why would size not help?"
    return content


def wire_routes(context):
    context.route('https://cdn.jsdelivr.net/**', lambda r: r.fulfill(status=200, content_type='application/javascript', body=MOCK_SB))
    context.route('**/__fn/refute-ai.js', lambda r: r.fulfill(status=200, content_type='application/javascript', body=FUNCTION))
    context.route('https://fonts.googleapis.com/**', lambda r: r.fulfill(status=200, content_type='text/css', body=''))
    context.route('https://fonts.gstatic.com/**', lambda r: r.abort())
    context.route('**/js/config.js', lambda r: r.fulfill(status=200, content_type='application/javascript', body=CONFIG))
    context.route('https://api.groq.com/**', groq)
    context.route('https://llm.example.org/**', custom_llm)


errors = []
def wire(page):
    page.on('console', lambda m: errors.append(f"[{m.type}] {m.text} {(m.location or {}).get('url', '')}") if m.type == 'error' else None)
    page.on('pageerror', lambda e: errors.append(f'[pageerror] {e}'))

def shot(page, name, full=True):
    page.screenshot(path=str(SHOTS / f'{name}.png'), full_page=full)

def send(page, text):
    page.locator('#msg').fill(text)
    page.locator('#msg').press('Enter')

def paste_send(page, text):
    # A real paste event with the text on the clipboard, then the text in the box.
    page.locator('#msg').evaluate("""(el, t) => {
      el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true }));
      const dt = new DataTransfer(); dt.setData('text/plain', t);
      el.focus();
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      el.value = t; el.dispatchEvent(new Event('input', { bubbles: true }));
    }""", text)
    page.locator('#msg').press('Enter')

with sync_playwright() as p:
    chrome = os.environ.get('CHROME_PATH')
    browser = p.chromium.launch(executable_path=chrome, headless=True) if chrome else p.chromium.launch(headless=True)
    # ── Email confirmation: the link signs the teacher in on a fresh page ──
    # (Supabase signs the account in from the link; the site must then claim it.)
    cctx = browser.new_context(viewport={'width': 1280, 'height': 860})
    wire_routes(cctx)
    cctx.add_init_script("""if (!localStorage.getItem('mockdb.v2')) localStorage.setItem('mockdb.v2', JSON.stringify({
      users: [{ id: 'u-confirmed', email: 'new@diu.edu.bd', password: 'secret123', user_metadata: { full_name: 'Confirmed Teacher' } }],
      session: { user: { id: 'u-confirmed', email: 'new@diu.edu.bd', user_metadata: { full_name: 'Confirmed Teacher' } }, access_token: 'token-u-confirmed' },
      app_settings: { owner_id: null, teacher_name: '', institution: '' },
      ai_settings: null, courses: [], tasks: [], attempts: [] }));""")
    cpage = cctx.new_page(); wire(cpage)
    cpage.goto(BASE)
    expect(cpage.get_by_role('heading', name='Settings')).to_be_visible()
    expect(cpage.locator('[data-teacher]')).to_have_text('Confirmed Teacher')
    cctx.close()
    # Signing in from the sign-in page also claims an unclaimed site
    # (for when the email link was opened on another device).
    cctx = browser.new_context(viewport={'width': 1280, 'height': 860})
    wire_routes(cctx)
    cctx.add_init_script("""if (!localStorage.getItem('mockdb.v2')) localStorage.setItem('mockdb.v2', JSON.stringify({
      users: [{ id: 'u-confirmed', email: 'new@diu.edu.bd', password: 'secret123', user_metadata: { full_name: 'Confirmed Teacher' } }],
      session: null, app_settings: { owner_id: null, teacher_name: '', institution: '' },
      ai_settings: null, courses: [], tasks: [], attempts: [] }));""")
    cpage = cctx.new_page(); wire(cpage)
    cpage.goto(BASE + '#/setup')
    cpage.get_by_role('link', name='Sign in').last.click()
    # Wait for the sign-in page: the setup page has an Email field too.
    expect(cpage.get_by_role('heading', name='Teacher sign in')).to_be_visible()
    cpage.get_by_label('Email').fill('new@diu.edu.bd')
    cpage.get_by_label('Password').fill('secret123')
    cpage.get_by_role('button', name='Sign in').click()
    expect(cpage.get_by_role('heading', name=re.compile('courses|Settings', re.I))).to_be_visible()
    expect(cpage.locator('[data-teacher]')).to_have_text('Confirmed Teacher')
    cctx.close()

    ctx = browser.new_context(viewport={'width': 1280, 'height': 860})
    wire_routes(ctx)
    page = ctx.new_page(); wire(page)

    # ── First run: the teacher sets up the installation ───────────
    page.goto(BASE)
    expect(page.get_by_role('link', name='Set up Refute')).to_be_visible()
    shot(page, '01-first-run')
    page.get_by_role('link', name='Set up Refute').click()
    page.get_by_label('Your name').fill('Musabbir Hasan Sammak')
    page.get_by_label('Email').fill('teacher@diu.edu.bd')
    page.get_by_label('Password').fill('secret123')
    page.get_by_role('button', name='Create teacher account').click()
    expect(page.get_by_role('heading', name='Settings')).to_be_visible()
    expect(page.locator('[data-teacher]')).to_have_text('Musabbir Hasan Sammak')
    expect(page.locator('.ai-status')).to_contain_text('Not set up yet')

    # AI settings: key and model, kept on the server
    page.get_by_label('Groq API key').fill('gsk_test_key_1234')
    page.get_by_role('button', name='Load models').click()
    expect(page.locator('.status')).to_contain_text('models available')
    expect(page.locator('select[name=model]')).to_have_value('llama-3.3-70b-versatile')
    page.get_by_role('button', name='Save AI settings').click()
    expect(page.locator('.ai-status')).to_contain_text('ending in 1234')
    expect(page.get_by_label('Groq API key')).to_have_value('')
    assert 'gsk_test_key_1234' not in page.content(), 'the key is not left in the page'
    page.get_by_role('button', name='Test saved settings').click()
    expect(page.locator('.status')).to_contain_text('work')
    page.get_by_label('Institution').fill('Daffodil International University')
    page.get_by_role('button', name='Save details').click()
    expect(page.locator('#footer')).to_contain_text('Refute for Musabbir Hasan Sammak, Daffodil International University')
    shot(page, '02-settings')

    # ── Course with a class list, and a task ──────────────────────
    page.get_by_role('link', name='Courses').click()
    page.get_by_role('button', name='New course').click()
    page.get_by_label('Course title').fill('Statistics 101')
    page.get_by_label('Course code').fill('STA101')
    page.get_by_role('button', name='Create course').click()
    expect(page.get_by_role('heading', level=1)).to_contain_text('Statistics 101')
    page.locator('textarea[name=roster]').fill('221-35-1042\n221-35-1043, 221-35-1044 221-35-1042')
    page.get_by_role('button', name='Save class list').click()
    expect(page.locator('.roster')).to_contain_text('Only these 3 student IDs')
    shot(page, '03-course')
    page.get_by_role('link', name='Create the first task').click()
    expect(page.get_by_label('Task title')).to_have_value('The 12,000-person Facebook poll')
    page.get_by_role('radio', name="Probability: the gambler's fallacy").click()
    expect(page.get_by_label('Task title')).to_have_value('Is the captain "due" to win the toss?')
    page.get_by_role('radio', name='Sampling bias: the huge online poll').click()
    page.get_by_label('Messages each student may send').fill('8')
    page.get_by_role('button', name='Create task', exact=True).click()
    expect(page.get_by_role('heading', level=1)).to_contain_text('Facebook poll')
    link = page.locator('#share-link').input_value()
    expect(page.locator('.switch-label')).to_contain_text('Link is open')
    shot(page, '04-task')

    # ── Teacher preview ───────────────────────────────────────────
    page.get_by_role('link', name='Try it yourself').click()
    expect(page.locator('.preview-flag')).to_be_visible()
    send(page, 'A large sample does not remove selection bias.')
    expect(page.locator('.msg-ai')).to_have_count(2)
    expect(page.locator('.judge-panel .is-met')).to_have_count(1)
    shot(page, '05-preview')
    page.get_by_role('button', name='Give up and see feedback').click()
    page.get_by_role('button', name='Stop and see feedback').click()
    expect(page.get_by_role('heading', level=1)).to_contain_text('You stopped before convincing Tanvir')
    expect(page.locator('.mark-num')).to_have_text('35')

    # ── A student (no account) ────────────────────────────────────
    page.locator('#signout').click()
    expect(page.get_by_role('link', name='Teacher sign in')).to_be_visible()
    page.goto(link)
    expect(page.get_by_role('heading', level=1)).to_contain_text('Facebook poll')
    expect(page.locator('.intro')).to_contain_text('Musabbir Hasan Sammak')
    assert 'margin of error only describes' not in page.content(), 'the points never reach the student page'
    page.get_by_label('Student ID').fill('999-99-9999')
    page.get_by_label('Email').fill('outsider@example.com')
    page.get_by_role('button', name='Start the debate').click()
    expect(page.locator('.form-error')).to_contain_text("isn't on this course's class list")
    page.get_by_label('Student ID').fill('221-35-1042')
    page.get_by_label('Email').fill('ayesha@diu.edu.bd')
    shot(page, '06-student-entry')
    page.get_by_role('button', name='Start the debate').click()
    expect(page.locator('.msg-ai')).to_have_count(1)
    expect(page.locator('.case')).to_contain_text('221-35-1042')
    send(page, "You're wrong, that's obviously not true.")
    expect(page.locator('.msg-ai')).to_have_count(2)
    expect(page.locator('.meter-row')).to_contain_text('0 of 4')
    # the AI's limit is reached once: the message comes back for a retry
    FAIL_NEXT[0] = 1
    paste_send(page, 'More data cannot fix selection bias, the error is systematic.')
    expect(page.locator('.chat-status .notice-error')).to_contain_text('limit')
    expect(page.locator('#msg')).to_have_value('More data cannot fix selection bias, the error is systematic.')
    expect(page.locator('.msg-student')).to_have_count(1)
    shot(page, '07-error', full=False)
    page.get_by_role('button', name='Retry').click()
    expect(page.locator('.meter-row')).to_contain_text('1 of 4')
    expect(page.locator('#msg')).to_be_enabled()
    # closing the tab and coming back with the same ID
    page.goto(BASE)
    page.goto(link)
    expect(page.get_by_label('Student ID')).to_have_value('221-35-1042')
    page.get_by_role('button', name='Start the debate').click()
    expect(page.locator('.msg-student')).to_have_count(2)
    expect(page.locator('.meter-row')).to_contain_text('1 of 4')
    paste_send(page, 'Rural and older people without internet access are not on Facebook, so they are excluded.')
    expect(page.locator('.meter-row')).to_contain_text('2 of 4')
    shot(page, '08-debate', full=False)
    send(page, 'And the margin of error assumes a random sample, which this is not.')
    expect(page.get_by_role('heading', level=1)).to_contain_text('You convinced Tanvir', timeout=10000)
    expect(page.locator('.mark-num')).to_have_text('85')
    expect(page.locator('.checklist .is-met')).to_have_count(3)
    expect(page.get_by_role('link', name='Try again')).to_be_visible()
    expect(page.locator('.transcript .tag-warn')).to_have_count(0)  # students don't see the paste badge
    shot(page, '09-student-result')
    result_url = page.url
    # The student thinks the judge missed a point and flags it
    missed = page.locator('.checklist li.is-missed')
    expect(missed).to_have_count(1)
    missed.locator('summary', has_text='I made this point').click()
    missed.locator('textarea').fill('short')
    missed.get_by_role('button', name='Send to your teacher').click()
    expect(page.locator('.flag-status')).to_have_count(0)  # too short: the browser asks for 10 characters
    missed.locator('textarea').fill('My message about volunteers choosing to answer made this point.')
    missed.get_by_role('button', name='Send to your teacher').click()
    expect(page.locator('.checklist .flag-status')).to_contain_text('Waiting for your teacher')
    expect(page.locator('.checklist summary', has_text='I made this point')).to_have_count(0)
    shot(page, '09b-student-flag')
    page.reload()
    expect(page.get_by_role('heading', level=1)).to_contain_text('You convinced Tanvir')

    # Mobile view of the result
    m = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, storage_state=ctx.storage_state())
    wire_routes(m)
    mp = m.new_page(); wire(mp)
    mp.goto(result_url)
    expect(mp.get_by_role('heading', level=1)).to_contain_text('You convinced Tanvir')
    shot(mp, '10-mobile-result')
    m.close()

    # ── The teacher sees the result ───────────────────────────────
    page.goto(BASE + '#/login')
    expect(page.get_by_role('heading', name='Teacher sign in')).to_be_visible()
    page.get_by_label('Email').fill('teacher@diu.edu.bd')
    page.get_by_label('Password').fill('secret123')
    page.get_by_role('button', name='Sign in').click()
    expect(page.get_by_role('heading', name='Your courses')).to_be_visible()
    page.get_by_role('link', name=re.compile('Statistics 101')).click()
    expect(page.locator('.list-meta').first).to_contain_text('1 attempt')
    expect(page.locator('.list-meta').first).to_contain_text('1 open flag')
    page.locator('.list-row').first.click()
    expect(page.locator('.table tbody tr')).to_have_count(1)
    expect(page.locator('.table')).to_contain_text('221-35-1042')
    expect(page.locator('.table')).to_contain_text('ayesha@diu.edu.bd')
    expect(page.locator('.figures')).to_contain_text('100%')
    expect(page.locator('.table tbody td').nth(5)).to_have_text(re.compile(r'^\d+%$'))  # share of text pasted
    expect(page.locator('.figures')).to_contain_text('Open flags1')
    expect(page.locator('.table tbody tr').first).to_contain_text('1 open')
    shot(page, '11-dashboard')
    with page.expect_download() as dl:
        page.get_by_role('button', name='Download CSV').click()
    csv = open(dl.value.path(), encoding='utf-8-sig').read()
    assert '221-35-1042' in csv and 'ayesha@diu.edu.bd' in csv and 'llama-3.3-70b-versatile' in csv, csv
    assert 'Open flags,Flags' in csv.splitlines()[0], csv.splitlines()[0]
    page.get_by_role('link', name='View').click()
    expect(page.get_by_role('heading', level=1)).to_contain_text('221-35-1042 convinced Tanvir')
    expect(page.locator('.judge-note')).to_have_count(4)
    # the pasted message that failed once and was retried is counted once, not lost or doubled
    expect(page.locator('.transcript .tag-warn', has_text='Pasted')).to_have_count(2)
    expect(page.locator('.transcript .tag-warn', has_text='Pasted').first).to_have_text('Pasted 100%')
    # The teacher agrees with the flag: the point is added and the score recalculated
    expect(page.locator('.notice-warn')).to_contain_text('flagged 1 AI decision')
    review = page.locator('.flag-review')
    expect(review).to_contain_text('My message about volunteers')
    shot(page, '12a-teacher-flag')
    review.locator('textarea').fill('Yes, you explained self-selection. Point added.')
    review.get_by_role('button', name='Agree and add the point').click()
    expect(page.locator('.mark-num')).to_have_text('100')
    expect(page.locator('.score-changed')).to_have_text('Score changed by teacher (was 85)')
    expect(page.locator('.checklist .is-met')).to_have_count(4)
    expect(page.locator('.flag-review')).to_contain_text('You agreed')
    page.locator('.transcript-wrap summary').click()
    shot(page, '12-teacher-result')

    page.get_by_role('link', name='All results for this task').click()
    dash = page.url
    expect(page.locator('.figures')).to_contain_text('Open flags0')
    # ... and the student's own result link shows the new score and the decision
    page.goto(result_url)
    expect(page.locator('.mark-num')).to_have_text('100')
    expect(page.locator('.score-changed')).to_have_text('Score changed by your teacher (was 85)')
    expect(page.locator('.flag-status')).to_contain_text('Your teacher agreed')
    expect(page.locator('.flag-status')).to_contain_text('Point added')
    page.goto(dash)

    # Students must use their own keys
    page.get_by_role('link', name='Settings').click()
    page.get_by_label(re.compile('Students must use their own')).check()
    expect(page.locator('.ai-status')).to_contain_text('their own keys')
    page.locator('#signout').click()
    expect(page.get_by_role('link', name='Teacher sign in')).to_be_visible()
    page.goto(link)
    expect(page.locator('.rules')).to_contain_text('your own free')
    page.get_by_label('Student ID').fill('221-35-1043')
    page.get_by_label('Email').fill('rafi@diu.edu.bd')
    page.get_by_role('button', name='Start the debate').click()
    expect(page.locator('.own-key summary')).to_contain_text('Add your own Groq key')
    expect(page.locator('#msg')).to_be_disabled()
    page.get_by_label('Your Groq API key').fill('gsk_student_key_9999')
    page.get_by_role('button', name='Save key').click()
    expect(page.locator('.own-key')).to_contain_text('ending in 9999')
    KEYS_USED.clear()
    send(page, 'A large sample does not remove selection bias.')
    expect(page.locator('.msg-ai')).to_have_count(2)
    assert KEYS_USED and all(k == 'Bearer gsk_student_key_9999' for k in KEYS_USED), KEYS_USED
    shot(page, '13-own-key', full=False)
    def teacher_sign_in():
        page.goto(BASE + '#/login')
        expect(page.get_by_role('heading', name='Teacher sign in')).to_be_visible()
        page.get_by_label('Email').fill('teacher@diu.edu.bd')
        page.get_by_label('Password').fill('secret123')
        page.get_by_role('button', name='Sign in').click()
        expect(page.get_by_role('heading', name=re.compile('courses', re.I))).to_be_visible()
    teacher_sign_in()

    # Students choose their own provider and model
    page.get_by_role('link', name='Settings').click()
    page.get_by_role('radio', name=re.compile('Students choose')).check()
    expect(page.locator('.ai-status')).to_contain_text('their own keys and models')
    page.locator('#signout').click()
    expect(page.get_by_role('link', name='Teacher sign in')).to_be_visible()
    page.evaluate("localStorage.removeItem('refute.ownkey.v1')")
    page.goto(link)
    expect(page.locator('.rules')).to_contain_text('Groq or Gemini')
    page.get_by_label('Student ID').fill('221-35-1044')
    page.get_by_label('Email').fill('nadia@diu.edu.bd')
    page.get_by_role('button', name='Start the debate').click()
    expect(page.locator('.own-key summary')).to_contain_text('Add your own AI key')
    expect(page.locator('#msg')).to_be_disabled()
    page.get_by_role('radio', name='Groq').check()
    page.get_by_label('Your Groq API key').fill('gsk_student_key_9999')
    page.get_by_role('button', name='Check key').click()
    expect(page.get_by_label('Model')).to_have_value('llama-3.3-70b-versatile')
    page.get_by_label('Model').select_option('openai/gpt-oss-20b')
    page.get_by_role('button', name='Use this key').click()
    expect(page.locator('.own-key')).to_contain_text('openai/gpt-oss-20b')
    calls.clear(); KEYS_USED.clear()
    send(page, 'A big sample cannot fix who was left out.')
    expect(page.locator('.msg-ai')).to_have_count(2)
    assert calls and all(c['model'] == 'openai/gpt-oss-20b' for c in calls), [c['model'] for c in calls]
    assert all(k == 'Bearer gsk_student_key_9999' for k in KEYS_USED), KEYS_USED
    shot(page, '13b-student-choice', full=False)
    teacher_sign_in()
    page.goto(dash)
    expect(page.locator('.table')).to_contain_text('221-35-1044')

    # Listing points without answering the AI (the five-paste case), with half credit
    page.goto(dash)
    page.get_by_role('link', name='Edit task').click()
    page.get_by_label("If a student ignores the AI's question").select_option('half')
    page.get_by_role('button', name='Save and try it').click()
    expect(page.locator('.preview-flag')).to_be_visible()
    listing = [
        'Point: a large sample does not remove selection bias.',
        'Point: people without internet access are excluded.',
        'Point: the margin of error assumes a random sample.',
        'Point: volunteers who choose to answer differ from those who do not.',
        'Point: a big sample can be precisely wrong.',
    ]
    for i, text in enumerate(listing):
        paste_send(page, text)
        expect(page.locator('.msg-ai')).to_have_count(i + 2)
        expect(page.locator('.msg-notice')).to_have_count(i + 1)
    expect(page.locator('.msg-notice').first).to_contain_text("didn't respond to what Tanvir asked")
    expect(page.locator('.msg-notice').first).to_contain_text('count for less')
    expect(page.locator('.judge-panel')).to_contain_text("Didn't respond to the AI")
    expect(page.locator('.meter-row')).to_contain_text('3 of 4')  # every required point is met, but the AI hasn't given in
    shot(page, '15-ignoring', full=False)
    send(page, 'You asked why size would not help: the bias is systematic, so more of the same people repeats it.')
    expect(page.get_by_role('heading', level=1)).to_contain_text('You convinced Tanvir', timeout=10000)
    expect(page.locator('.mark-num')).to_have_text('43')  # (35 + 30 + 20) / 2, rounded
    expect(page.locator('.credit-note', has_text='half credit')).to_have_count(3)
    expect(page.locator('.transcript .tag-warn', has_text="Didn't respond to the AI")).to_have_count(5)

    # The AI drifts to a side topic: the student isn't penalised and the AI comes back to the claim
    page.locator('#again').click()
    expect(page.locator('.preview-flag')).to_be_visible()
    send(page, 'Let me drift a little: do you like sports?')
    expect(page.locator('.msg-ai').last).to_contain_text('cricket')
    paste_send(page, 'Point: Bangladesh will win, their spinners are strong.')
    expect(page.locator('.msg-ai')).to_have_count(3)
    expect(page.locator('.msg-ai').last).to_contain_text('Never mind that. My point stands')
    expect(page.locator('.msg-notice')).to_have_count(0)  # answering the AI's side question counts as engaged
    expect(page.locator('.msg-ai .tag-warn', has_text='Went off topic')).to_have_count(1)
    expect(page.locator('.judge-panel')).to_contain_text('went off topic')
    shot(page, '16-drift', full=False)
    page.get_by_role('button', name='Give up and see feedback').click()
    page.get_by_role('button', name='Stop and see feedback').click()
    expect(page.locator('.transcript .tag-warn', has_text='Went off topic')).to_have_count(1)
    page.goto(dash)

    # Another provider: any OpenAI-compatible API, with no model list and no JSON mode
    page.get_by_role('link', name='Settings').click()
    page.get_by_role('radio', name=re.compile('Another provider')).check()
    page.locator('input[name=provider_label]').fill('OpenRouter')
    page.get_by_label('Base URL').fill('http://llm.example.org/api/v1')
    page.get_by_label('API key').fill('sk-custom-key-42')
    page.get_by_label('Extra headers').fill('X-Title: Refute class')
    page.get_by_role('button', name='Load models').click()
    expect(page.locator('.status-error')).to_contain_text('must start with https://')
    page.get_by_label('Base URL').fill('https://llm.example.org/api/v1')
    page.get_by_role('button', name='Load models').click()
    expect(page.locator('.status-error')).to_contain_text('OpenRouter has no model list')
    page.locator('input[name=model_text]').fill('my-model')
    page.get_by_role('button', name='Save AI settings').click()
    expect(page.locator('.ai-status')).to_contain_text('OpenRouter')
    expect(page.locator('.ai-status')).to_contain_text('https://llm.example.org/api/v1')
    expect(page.locator('.ai-status')).to_contain_text('ending in y-42')
    assert 'sk-custom-key-42' not in page.content(), 'the key is not left in the page'
    page.get_by_label(re.compile('Allow students to use OpenRouter')).check()
    expect(page.locator('#toast')).to_contain_text('Students may now use OpenRouter')
    shot(page, '17-custom-provider')
    # A debate turn and the feedback run through it; the judge works without JSON mode
    page.goto(dash)
    page.get_by_role('link', name='Try it yourself').click()
    CUSTOM_CALLS.clear()
    send(page, 'A large sample does not remove selection bias.')
    expect(page.locator('.msg-ai')).to_have_count(2)
    expect(page.locator('.judge-panel .is-met')).to_have_count(1)
    assert CUSTOM_CALLS[0].get('response_format') and not CUSTOM_CALLS[1].get('response_format'), 'the judge is retried without JSON mode'
    page.get_by_role('button', name='Give up and see feedback').click()
    page.get_by_role('button', name='Stop and see feedback').click()
    expect(page.locator('.result-meta')).to_contain_text('OpenRouter · my-model')
    expect(page.locator('.feedback')).to_contain_text('What you missed')
    # Students see the provider's name, never its address
    page.locator('#signout').click()
    expect(page.get_by_role('link', name='Teacher sign in')).to_be_visible()
    page.goto(link)
    expect(page.locator('.rules')).to_contain_text('or OpenRouter')
    assert 'llm.example.org' not in page.content()
    teacher_sign_in()
    page.goto(dash)

    # Deleting a task after visiting the course page asks once, about the task only
    page.locator('.crumbs a').nth(1).click()
    expect(page.get_by_role('heading', level=1)).to_contain_text('Statistics 101')
    page.get_by_role('link', name=re.compile('Facebook poll')).first.click()
    page.locator('summary', has_text='More').click()
    page.get_by_role('button', name='Duplicate task').click()
    page.get_by_role('button', name='Save changes').click()
    expect(page.get_by_role('heading', level=1)).to_contain_text('(copy)')
    page.locator('summary', has_text='More').click()
    page.get_by_role('button', name='Delete task').click()
    expect(page.locator('dialog[open]')).to_have_count(1)
    expect(page.locator('dialog[open]')).to_contain_text('(copy)')
    page.locator('dialog[open]').get_by_role('button', name='Delete task').click()
    expect(page.get_by_role('heading', level=1)).to_contain_text('Statistics 101')
    expect(page.locator('dialog[open]')).to_have_count(0)
    page.goto(dash)

    # Switching the link off stops students
    page.locator('.switch').click()
    expect(page.locator('.switch-label')).to_contain_text('Link is off')
    page.wait_for_timeout(200)
    page.locator('#signout').click()
    expect(page.get_by_role('link', name='Teacher sign in')).to_be_visible()
    page.goto(link)
    expect(page.locator('.intro-start')).to_contain_text('switched this link off')
    shot(page, '14-link-off')
    browser.close()

srv.terminate()
# Expected: the simulated rate limit (429), and the custom provider's missing
# model list (404) and refusal of JSON mode (400).
unexpected = [e for e in errors if '429' not in e and 'llm.example.org' not in e]
if unexpected:
    print('Unexpected browser errors:', *unexpected, sep='\n  ')
    sys.exit(1)
print(f'End-to-end test passed ({len(calls)} AI requests). Screenshots in {SHOTS}')