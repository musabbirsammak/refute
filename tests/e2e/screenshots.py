"""Makes the README screenshots in docs/screenshots/ from realistic sample data.
Runs the real app against the same fake Supabase as the end-to-end test.

Usage (from the project folder):
    pip install playwright && python -m playwright install chromium
    python tests/e2e/screenshots.py
"""
import json, os, subprocess, sys, time, uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
OUT = Path(os.environ.get('SHOTS_DIR', ROOT / 'docs' / 'screenshots'))
OUT.mkdir(parents=True, exist_ok=True)
PORT = int(os.environ.get('E2E_PORT', '8766'))
MOCK_SB = (HERE / 'mock-supabase.js').read_text()
FUNCTION = (ROOT / 'supabase/functions/refute-ai/index.ts').read_text()
CONFIG = """export const CONFIG = { appName: 'Refute', sourceUrl: 'https://github.com/musabbirsammak/refute-personal',
  supabaseUrl: 'https://demo.supabase.co', supabaseKey: 'sb_publishable_demo' };"""
CORS = {'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*'}

# ── Sample data ──────────────────────────────────────────────────────
T0 = datetime(2026, 11, 26, 10, 0, tzinfo=timezone.utc)
iso = lambda minutes: (T0 + timedelta(minutes=minutes)).isoformat()
TEACHER = 'u-teacher'
COURSE = '5d0c2a7e-8f41-4b6a-9e3d-2c71f0a4b9e6'
TASK = 'b3f19c42-6d8e-4a07-8c15-9e2d47a6f031'
TASK2 = '7a4e2d91-c3b5-4f68-a0d2-1e9c58b7d4f2'
SITE = 'https://refute-personal.vercel.app/'

CRITERIA = [
    {'text': 'Explains that the data are district averages (ecological correlation): averages hide individual variation and exaggerate the correlation, so no conclusion can be drawn about individual students.', 'required': True, 'weight': 35},
    {'text': 'Explains that the share of variation explained is r², not r: (−0.85)² ≈ 0.72, so about 72%, and that "explained" does not mean "caused".', 'required': True, 'weight': 25},
    {'text': 'Explains that r is invariant to linear transformations (minutes = 60 × hours), so getting the same r is guaranteed by the formula and is not evidence that the relationship is real.', 'required': True, 'weight': 20},
    {'text': 'Points out that correlation is not causation: a confounding factor (for example district income, urban vs rural, or school quality) could affect both phone use and GPA.', 'required': False, 'weight': 20},
]
OPENING = ("I've just finished my biggest story yet! I took the average daily mobile phone hours and the average SSC GPA "
           "for all 64 districts, and the correlation is r = −0.85. That's a very strong relationship, so any student who "
           "uses their phone more will get a lower GPA. It also means phone use explains 85% of the differences in results. "
           "And here's the best part: I redid it with minutes instead of hours and got exactly the same r, which proves the "
           "effect is real and not a measurement accident. Parents need to take phones away now. Can you find anything wrong with that?")
TASK_ROW = {
    'id': TASK, 'course_id': COURSE, 'created_at': iso(-3000), 'updated_at': iso(-3000),
    'title': 'District phones and SSC results',
    'brief': 'Mitu has written a newspaper article using correlation. Her numbers are real, but her conclusions are not. Convince her that her reasoning is wrong, using what you learned about correlation.',
    'persona': 'Mitu, a confident data journalist at a Dhaka newspaper',
    'opening': OPENING,
    'claim': 'A correlation of r = −0.85 between district-average phone hours and district-average SSC GPA proves that, for individual students, more phone use causes lower GPA; that phone use explains 85% of the variation; and that the same r in minutes and hours confirms the relationship is real.',
    'defenses': '', 'explanation': '', 'criteria': CRITERIA, 'stubbornness': 'firm', 'language': 'match',
    'max_turns': 12, 'is_open': True, 'reveal_criteria': True, 'allow_retry': False,
}
TASK2_ROW = {**TASK_ROW, 'id': TASK2, 'title': 'The 12,000-person Facebook poll', 'created_at': iso(-6000),
             'persona': 'Tanvir, an enthusiastic political blogger', 'is_open': False}
SNAPSHOT = {'title': TASK_ROW['title'], 'course_title': 'Introduction to Statistics', 'persona': TASK_ROW['persona'],
            'criteria': CRITERIA, 'reveal_criteria': True, 'max_turns': 12, 'language': 'match', 'allow_retry': False}

def score(met):
    return round(sum(CRITERIA[i]['weight'] for i in met) / sum(c['weight'] for c in CRITERIA) * 100)

def conversation(pairs, start):
    msgs = [{'role': 'assistant', 'content': OPENING, 'at': iso(start)}]
    for k, (student, ai) in enumerate(pairs):
        msgs.append({'role': 'user', 'content': student, 'at': iso(start + 3 * k + 2)})
        msgs.append({'role': 'assistant', 'content': ai, 'at': iso(start + 3 * k + 3)})
    return msgs

FULL = [
    ("Your data are averages for 64 districts, not individual students. Averages smooth out the differences between students, so a district-level correlation is usually much stronger than the correlation between individual students. This is an ecological correlation, so you can't say anything about what happens to any one student.",
     "Hmm. But if districts with more phone use have lower GPAs, surely that pattern comes from the students inside them? The averages are made of real students."),
    ("They are made of real students, but averaging hides the spread. Inside one district you might have heavy phone users with a 5.00 and light users who fail. The district correlation can be −0.85 while the individual correlation is weak. Also, phone use doesn't 'explain 85%'. The share of variation explained is r², and (−0.85)² is about 0.72, so 72%, and only for district averages.",
     "Fine, 72% then. That's still most of the variation! And I tested it in minutes too. The r stayed exactly the same, so the relationship must be real."),
    ("r stays the same under any linear change of units. Minutes are just 60 × hours, and the correlation formula standardises both variables, so r can't change. You'd get the same r even for a completely meaningless relationship, so it proves nothing.",
     "So the units trick was guaranteed by the formula... and the averages exaggerate the pattern. All right, I can't defend my headline. I'll rewrite the article about districts, not about your phone."),
]
SHORT = [
    ("Correlation does not mean causation. Maybe richer districts have both less phone use and better schools.",
     "Interesting, but r = −0.85 is very strong. Even if income matters, phones must still matter for each student, surely?"),
    ("The data are district averages, so you cannot apply it to each student. That is the ecological fallacy.",
     "I suppose averages could hide some differences. But phone use still explains 85% of the results, doesn't it?"),
]
LIVE = [
    ("The 85% is wrong. You have to square r to get the share of variation explained, so (−0.85)² ≈ 0.72, about 72%.",
     "Okay, 72%. That's still a huge amount! If phones explain almost three quarters of the differences, isn't that proof enough that phones lower grades?"),
    ("Explained doesn't mean caused. It only means the two numbers move together across districts. Something else, like how rich or urban a district is, could push phone use up and results down at the same time.",
     "But I checked the result in minutes as well as hours and r didn't change at all. If the link were a fluke, wouldn't changing the units have changed it?"),
]
DEBRIEF = """### Why the claim was wrong
Mitu's r came from district averages, so it says nothing about individual students, and averaging makes the correlation look stronger than it is. The share of variation explained is r² ≈ 0.72, not 85%. Getting the same r in minutes is guaranteed by the formula.

### What you argued well
- You named the ecological correlation and explained *why* averaging exaggerates the pattern, with a clear example of students inside one district.
- You corrected 85% to r² ≈ 72% and limited it to district averages.
- You explained that r is unchanged by a linear change of units, so the minutes test proves nothing.

### What you missed
- You never raised confounding: district income or urban vs rural could drive both phone use and GPA.

### Try next time
After knocking down each number, ask what *else* could explain the pattern. That one question would have earned the last point."""

def attempt(code, email, status, met, pairs, start, model='llama-3.3-70b-versatile', debrief=None, turns=None):
    msgs = conversation(pairs, start)
    done = status != 'in_progress'
    return {
        'id': str(uuid.uuid4()), 'task_id': TASK, 'student_code': code, 'student_email': email,
        'token': uuid.uuid4().hex, 'is_preview': False, 'status': status, 'messages': msgs,
        'criteria_met': met, 'judge_log': [], 'score': score(met) if done else None, 'turns': turns or len(pairs),
        'model': model, 'debrief': debrief if done else None, 'task_snapshot': SNAPSHOT,
        'started_at': iso(start), 'finished_at': iso(start + 3 * len(pairs) + 4) if done else None,
        'updated_at': iso(start + 3 * len(pairs) + 3),
    }

FEATURED = attempt('241-35-012', 'nusrat241-35-012@diu.edu.bd', 'conceded', [0, 1, 2], FULL, 30, debrief=DEBRIEF)
LIVE_ATTEMPT = attempt('241-35-019', 'tanjim241-35-019@diu.edu.bd', 'in_progress', [1], LIVE, 50)
others = [
    # student ID, name, outcome, points made, messages used
    ('241-35-003', 'rahim', 'conceded', [0, 1, 2, 3], 5),
    ('241-35-004', 'farzana', 'max_turns', [0, 3], 12),
    ('241-35-007', 'arif', 'conceded', [0, 1, 2], 7),
    ('241-35-008', 'sadia', 'max_turns', [3], 12),
    ('241-35-010', 'mahin', 'gave_up', [0], 4),
    ('241-35-015', 'jannat', 'conceded', [0, 1, 2, 3], 6),
    ('241-35-016', 'tahsin', 'max_turns', [0, 1, 3], 12),
    ('241-35-021', 'riya', 'max_turns', [1, 3], 12),
    ('241-35-022', 'shuvo', 'conceded', [0, 1, 2], 9),
    ('241-35-024', 'lamia', 'max_turns', [0, 3], 12),
    ('241-35-027', 'imran', 'max_turns', [1], 12),
]
ATTEMPTS = [attempt(c, f'{n}{c}@diu.edu.bd', st, m, FULL if st == 'conceded' else SHORT, 4 * k, turns=t)
            for k, (c, n, st, m, t) in enumerate(others)] + [FEATURED, LIVE_ATTEMPT]

def seed(student_choice=False, signed_in=True):
    return {
        'users': [{'id': TEACHER, 'email': 'sammak@diu.edu.bd', 'password': 'secret123', 'user_metadata': {'full_name': 'Musabbir Hasan Sammak'}}],
        'session': {'user': {'id': TEACHER, 'email': 'sammak@diu.edu.bd', 'user_metadata': {'full_name': 'Musabbir Hasan Sammak'}}, 'access_token': f'token-{TEACHER}'} if signed_in else None,
        'app_settings': {'owner_id': TEACHER, 'teacher_name': 'Musabbir Hasan Sammak', 'institution': 'Daffodil International University'},
        'ai_settings': {'provider': 'groq', 'model': 'llama-3.3-70b-versatile', 'api_key': 'gsk_demo_key_7f3a', 'updated_at': iso(-2000),
                        'require_student_keys': False, 'student_choice': student_choice},
        'courses': [{'id': COURSE, 'created_at': iso(-9000), 'title': 'Introduction to Statistics', 'code': 'STA101',
                     'description': 'Introduction to statistics, Fall 2026', 'roster': []}],
        'tasks': [TASK_ROW, TASK2_ROW],
        'attempts': ATTEMPTS,
    }

def groq(route, request):
    if request.method == 'OPTIONS':
        return route.fulfill(status=204, headers=CORS)
    if request.url.endswith('/models'):
        return route.fulfill(status=200, headers={**CORS, 'content-type': 'application/json'}, body=json.dumps({'data': [
            {'id': 'llama-3.3-70b-versatile', 'active': True}, {'id': 'openai/gpt-oss-120b', 'active': True},
            {'id': 'openai/gpt-oss-20b', 'active': True}, {'id': 'llama-3.1-8b-instant', 'active': True}]}))
    return route.fulfill(status=200, headers={**CORS, 'content-type': 'application/json'}, body=json.dumps({'choices': [{'message': {'content': 'ready'}}]}))

# Fonts: fetched from Google Fonts as usual. Offline, set FONTS_DIR to a folder holding
# the @fontsource/atkinson-hyperlegible and @fontsource/hind-siliguri packages' files.
FONTS_DIR = os.environ.get('FONTS_DIR')
def font_css():
    faces = [('Atkinson Hyperlegible', 'atkinson-hyperlegible-latin-400-normal', 400, 'normal'),
             ('Atkinson Hyperlegible', 'atkinson-hyperlegible-latin-700-normal', 700, 'normal'),
             ('Atkinson Hyperlegible', 'atkinson-hyperlegible-latin-400-italic', 400, 'italic'),
             ('Hind Siliguri', 'hind-siliguri-bengali-400-normal', 400, 'normal'),
             ('Hind Siliguri', 'hind-siliguri-bengali-600-normal', 600, 'normal')]
    return '\n'.join(f"@font-face {{ font-family: '{f}'; font-style: {st}; font-weight: {w}; font-display: block; "
                     f"src: url(https://fonts.gstatic.com/local/{n}.woff2) format('woff2'); }}" for f, n, w, st in faces)
def local_font(route, request):
    name = request.url.rsplit('/', 1)[-1]
    hits = list(Path(FONTS_DIR).rglob(name))
    return route.fulfill(status=200, content_type='font/woff2', body=hits[0].read_bytes()) if hits else route.abort()

def context(browser, data, **kw):
    ctx = browser.new_context(viewport={'width': 1280, 'height': 860}, device_scale_factor=2, **kw)
    ctx.route('https://cdn.jsdelivr.net/**', lambda r: r.fulfill(status=200, content_type='application/javascript', body=MOCK_SB))
    ctx.route('**/__fn/refute-ai.js', lambda r: r.fulfill(status=200, content_type='application/javascript', body=FUNCTION))
    if FONTS_DIR:
        ctx.route('https://fonts.googleapis.com/**', lambda r: r.fulfill(status=200, content_type='text/css', body=font_css()))
        ctx.route('https://fonts.gstatic.com/**', local_font)
    ctx.route('**/js/config.js', lambda r: r.fulfill(status=200, content_type='application/javascript', body=CONFIG))
    ctx.route('https://api.groq.com/**', groq)
    ctx.add_init_script(f"if (!localStorage.getItem('mockdb.v2')) localStorage.setItem('mockdb.v2', {json.dumps(json.dumps(data))});")
    return ctx

def settle(page):
    page.wait_for_load_state('networkidle')
    page.evaluate('document.fonts.ready')
    page.wait_for_timeout(400)
    page.evaluate("document.querySelectorAll('.toast, #toasts > *').forEach((t) => t.remove())")

def shot(page, name, full=False):
    settle(page)
    page.screenshot(path=str(OUT / f'{name}.png'), full_page=full)
    print('  ', name)

srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT), '-d', str(ROOT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
BASE = f'http://localhost:{PORT}/'
try:
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=os.environ.get('CHROME_PATH') or None)

        # Teacher: dashboard and settings
        ctx = context(browser, seed())
        page = ctx.new_page()
        page.goto(f'{BASE}#/teach/t/{TASK}')
        expect(page.locator('.table')).to_contain_text('241-35-012')
        # Show the address the link would have on a real site, not this test server's.
        page.evaluate(f"document.querySelectorAll('input[readonly]').forEach((i) => {{ i.value = i.value.replace(location.origin + '/', '{SITE}'); }})")
        shot(page, 'teacher-dashboard', full=True)
        page.goto(f'{BASE}#/settings')
        expect(page.locator('.ai-status')).to_contain_text('Ready')
        shot(page, 'settings', full=True)
        ctx.close()

        # Students: entry page, a debate in progress, a result
        ctx = context(browser, seed(signed_in=False))
        page = ctx.new_page()
        page.goto(f'{BASE}#/t/{TASK}')
        expect(page.get_by_label('Student ID')).to_be_visible()
        page.get_by_label('Student ID').fill('241-35-019')
        page.get_by_label('Email').fill('tanjim241-35-019@diu.edu.bd')
        shot(page, 'student-entry')
        page.goto(f"{BASE}#/a/{LIVE_ATTEMPT['id']}?k={LIVE_ATTEMPT['token']}")
        expect(page.locator('#msg')).to_be_enabled()
        page.locator('#msg').fill("Changing hours to minutes is just multiplying by 60, a linear change, and r never changes under a linear change of units. So it can't prove anything")
        page.locator('#msg').evaluate('el => el.dispatchEvent(new Event("input"))')
        shot(page, 'debate')
        page.goto(f"{BASE}#/a/{FEATURED['id']}?k={FEATURED['token']}")
        expect(page.locator('.feedback')).to_be_visible()
        shot(page, 'result', full=True)
        ctx.close()

        # Students choose their own AI: the key panel
        ctx = context(browser, seed(student_choice=True, signed_in=False))
        page = ctx.new_page()
        page.goto(f"{BASE}#/a/{LIVE_ATTEMPT['id']}?k={LIVE_ATTEMPT['token']}")
        page.get_by_role('radio', name='Groq').check()
        page.get_by_label('Your Groq API key').fill('gsk_4mQx8vT2nR7wLp9Zc3Hd6Yb1')
        page.get_by_role('button', name='Check key').click()
        expect(page.get_by_label('Model')).to_have_value('llama-3.3-70b-versatile')
        page.evaluate('window.scrollTo(0, document.body.scrollHeight)')
        shot(page, 'student-key')
        ctx.close()

        # Phone: a result
        ctx = context(browser, seed(signed_in=False), is_mobile=True, has_touch=True)
        page = ctx.new_page()
        page.set_viewport_size({'width': 390, 'height': 844})
        page.goto(f"{BASE}#/a/{FEATURED['id']}?k={FEATURED['token']}")
        expect(page.locator('.feedback')).to_be_visible()
        shot(page, 'mobile-result')
        ctx.close()
        browser.close()
finally:
    srv.terminate()
print('Screenshots written to', OUT)
