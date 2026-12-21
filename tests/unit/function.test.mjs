// Tests for the server function (supabase/functions/refute-ai/index.ts).
// The file is plain JavaScript, so it is copied to a .mjs file and imported.
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { TEMPLATES } from '../../js/templates.js';

const root = new URL('../../', import.meta.url).pathname;
const tmp = join(mkdtempSync(join(tmpdir(), 'refute-fn-')), 'refute-ai.mjs');
copyFileSync(join(root, 'supabase/functions/refute-ai/index.ts'), tmp);
const F = await import(pathToFileURL(tmp).href);

// ── Pure logic ───────────────────────────────────────────────────────
assert.deepEqual(F.parseJudge('{"met":[1,3],"notes":"ok"}', 4).met, [0, 2]);
assert.deepEqual(F.parseJudge('Sure!\n```json\n{"met": ["2", 9, 0]}\n```', 4).met, [1]);
assert.deepEqual(F.parseJudge('x {"criteria_met":[{"number":4}]} y', 4).met, [3]);
assert.equal(F.parseJudge('not json', 4).ok, false);
const crit = F.cleanCriteria(TEMPLATES[0].task.criteria);
assert.equal(F.computeScore(crit, [0, 1, 2, 3]), 100);
assert.equal(F.computeScore(crit, [0]), 35);
assert.equal(F.shouldConcede(crit, [0, 1]), false);
assert.equal(F.shouldConcede(crit, [0, 1, 2]), true);
assert.equal(F.characterName('Tanvir, a market analyst'), 'Tanvir');
assert.equal(F.stripThink('<think>hm</think> Hi'), 'Hi');
assert.deepEqual(F.normalizeTurns([{ role: 'assistant', content: 'a' }, { role: 'user', content: 'b' }]).map((m) => m.role), ['user', 'assistant', 'user']);
assert.equal(F.pickDefaultModel('groq', ['gemma2-9b-it', 'llama-3.3-70b-versatile']), 'llama-3.3-70b-versatile');
const task0 = { ...TEMPLATES[0].task, course_title: 'Statistics 101' };
assert.ok(F.defenderSystem(task0).includes(task0.claim));
assert.ok(!F.defenderSystem(task0).includes(crit[0].text), 'the defender does not see unmet points');
assert.ok(F.defenderSystem(task0, { met: [0, 1, 2], concede: true }).includes('concede sincerely'));
assert.ok(F.judgePrompt(task0, [{ role: 'assistant', content: 'hi' }]).system.includes('1. Explains'));

// ── Handler with a fake database and a scripted AI ───────────────────
const ATTEMPT_ID = '30000000-0000-0000-0000-000000000001';
function setup({ ai = { provider: 'groq', model: 'llama-3.3-70b-versatile', api_key: 'gsk_secret_1234' }, task = {}, attempt = {}, realProviders = null } = {}) {
  const store = {
    owner: 'owner-1',
    users: { 'teacher-jwt': { id: 'owner-1' }, 'other-jwt': { id: 'user-2' } },
    ai,
    task: { id: 'task-1', is_open: true, ...task0, ...task },
    attempt: {
      id: ATTEMPT_ID, task_id: 'task-1', token: 'tok', status: 'in_progress', is_preview: false, turns: 0,
      messages: [{ role: 'assistant', content: task0.opening }], criteria_met: [], judge_log: [],
      task_snapshot: { criteria: task0.criteria, persona: task0.persona, max_turns: 4, language: 'en', course_title: 'Statistics 101' },
      ...attempt,
    },
    saves: 0,
    flags: [],
  };
  const db = {
    async getUser(jwt) { return store.users[jwt] || null; },
    async ownerId() { return store.owner; },
    async getAttempt(id) { return id === store.attempt.id ? structuredClone(store.attempt) : null; },
    async getTask(id) { return id === store.task.id ? structuredClone(store.task) : null; },
    async getAi() { return store.ai ? { ...store.ai } : null; },
    async saveAi(row) { store.ai = { ...row }; },
    async setStudentKeys(required, choice, custom) { store.ai.require_student_keys = required; store.ai.student_choice = choice; store.ai.student_custom = custom; },
    async updateAttempt(id, expected, patch) {
      if (store.attempt.status !== expected.status || store.attempt.turns !== expected.turns) return null;
      Object.assign(store.attempt, patch); store.saves += 1; return { ...store.attempt };
    },
    async getFlag(id) { const f = store.flags.find((x) => x.id === id); return f ? { ...f } : null; },
    async updateFlag(id, patch) { const f = store.flags.find((x) => x.id === id && x.status === 'open'); if (!f) return null; Object.assign(f, patch); return { ...f }; },
    async publicAttempt(id, token) {
      const a = store.attempt;
      return token === a.token ? { id, status: a.status, turns: a.turns, score: a.status === 'in_progress' ? null : a.score, messages: a.messages, met_count: a.criteria_met.length } : null;
    },
  };
  const script = { judge: [], fail: null, calls: [], listed: [] };
  const providers = {
    async chat(conf, opts) {
      script.calls.push({ conf, opts });
      if (script.fail) { const e = script.fail; script.fail = null; throw e; }
      if (opts.json) return script.judge.shift() || '{"met":[]}';
      if (opts.system.includes('connection test')) return 'ready';
      if (opts.system.includes('supportive university tutor')) return '### Why the claim was wrong\nBecause.';
      return opts.system.includes('concede sincerely') ? 'You are right.' : 'Not convinced.';
    },
    async listModels(ai) { script.listed.push(ai); if (ai.api_key !== 'gsk_secret_1234' && ai.api_key !== 'gsk_new_5678') throw new F.AiError('Groq didn\'t accept the API key.', 'auth'); return ['whisper', 'llama-3.3-70b-versatile']; },
  };
  const handle = F.createHandler({ db, providers: realProviders || providers });
  const call = async (body, jwt) => {
    const res = await handle(new Request('http://x/refute-ai', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(jwt ? { Authorization: `Bearer ${jwt}` } : {}) }, body: JSON.stringify(body) }));
    return { status: res.status, body: await res.json() };
  };
  return { store, script, call };
}

{
  const { call } = setup();
  assert.equal((await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'wrong', message: 'x' })).status, 404, 'a wrong token is refused');
  assert.equal((await call({ action: 'turn', attempt_id: 'not-a-uuid', token: 'tok', message: 'x' })).status, 404);
  assert.equal((await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: '   ' })).status, 400, 'an empty message is refused');
  assert.equal((await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: 'x'.repeat(2001) })).status, 400, 'a very long message is refused');
  assert.equal((await call({ action: 'nope' })).status, 400);
}
{
  const { call } = setup({ ai: null });
  const r = await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: 'hi' });
  assert.equal(r.status, 409); assert.equal(r.body.kind, 'config');
}
{
  const { call } = setup({ task: { is_open: false } });
  assert.equal((await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: 'hi' })).body.kind, 'closed', 'a closed task stops the debate');
}
{
  const { call } = setup({ task: { is_open: false }, attempt: { is_preview: true } });
  assert.equal((await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: 'hi' })).status, 200, 'the teacher can preview a closed task');
}
{
  // A full debate that ends with the AI conceding
  const { store, script, call } = setup();
  script.judge.push('{"met":[],"notes":"no"}', '{"met":[1]}', '{"met":[1,2,3]}');
  let r = await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: 'You are wrong' });
  assert.equal(r.status, 200); assert.equal(r.body.attempt.turns, 1); assert.equal(r.body.attempt.status, 'in_progress');
  assert.equal(store.attempt.model, 'llama-3.3-70b-versatile');
  assert.equal(script.calls[0].conf.api_key, 'gsk_secret_1234', 'the saved key is used');
  // the AI is unavailable: nothing is saved, the student can retry
  script.fail = new F.AiError("The AI's limit was reached for now.", 'quota', 429);
  r = await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: 'Selection bias' });
  assert.equal(r.status, 429); assert.equal(r.body.kind, 'quota'); assert.equal(store.attempt.turns, 1);
  r = await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: 'Selection bias' });
  assert.equal(r.body.attempt.met_count, 1);
  r = await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: 'Missing people and margin of error' });
  assert.equal(r.body.attempt.status, 'conceded'); assert.equal(r.body.attempt.score, 85);
  assert.ok(store.attempt.debrief.startsWith('### Why'));
  assert.equal(store.attempt.messages.at(-1).content, 'You are right.');
  assert.equal(store.attempt.judge_log.length, 3);
  r = await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: 'more' });
  assert.equal(r.status, 409, 'a finished debate takes no more messages');
}
{
  // Running out of messages (snapshot max_turns = 4)
  const { store, call } = setup();
  for (let i = 0; i < 4; i++) await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: `m${i}` });
  assert.equal(store.attempt.status, 'max_turns'); assert.equal(store.attempt.score, 0);
}
{
  // Giving up with no messages uses built-in feedback without calling the AI
  const { store, script, call } = setup();
  const r = await call({ action: 'give_up', attempt_id: ATTEMPT_ID, token: 'tok' });
  assert.equal(r.body.attempt.status, 'gave_up'); assert.equal(script.calls.length, 0);
  assert.ok(store.attempt.debrief.includes('What you missed'));
}
{
  // Two tabs sending at once: the second is refused instead of overwriting
  const { store, call } = setup();
  const realUpdate = store.attempt;
  const [a, b] = await Promise.all([
    call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: 'one' }),
    call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: 'two' }),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  assert.equal(realUpdate.turns, 1);
}
{
  // Teacher settings
  const { store, call } = setup({ ai: null });
  assert.equal((await call({ action: 'ai_status' })).status, 401, 'teacher actions need the teacher');
  assert.equal((await call({ action: 'ai_status' }, 'other-jwt')).status, 401, 'other accounts are refused');
  assert.equal((await call({ action: 'ai_status' }, 'sb_publishable_x')).status, 401);
  assert.equal((await call({ action: 'ai_status' }, 'teacher-jwt')).body.configured, false);
  assert.equal((await call({ action: 'list_models', provider: 'groq' }, 'teacher-jwt')).status, 400, 'a key is needed first');
  const lm = await call({ action: 'list_models', provider: 'groq', api_key: 'gsk_secret_1234' }, 'teacher-jwt');
  assert.equal(lm.body.suggested, 'llama-3.3-70b-versatile');
  assert.equal((await call({ action: 'list_models', provider: 'groq', api_key: 'bad-key-0000' }, 'teacher-jwt')).body.kind, 'auth');
  const saved = await call({ action: 'save_ai', provider: 'groq', model: 'llama-3.3-70b-versatile', api_key: 'gsk_secret_1234' }, 'teacher-jwt');
  assert.equal(saved.body.key_hint, '1234'); assert.equal(store.ai.api_key, 'gsk_secret_1234');
  assert.ok(!JSON.stringify(saved.body).includes('gsk_secret'), 'the key is never sent back');
  // change only the model: the saved key is kept
  await call({ action: 'save_ai', provider: 'groq', model: 'openai/gpt-oss-20b' }, 'teacher-jwt');
  assert.equal(store.ai.api_key, 'gsk_secret_1234'); assert.equal(store.ai.model, 'openai/gpt-oss-20b');
  // switching provider needs that provider's key
  assert.equal((await call({ action: 'save_ai', provider: 'gemini', model: 'gemini-2.5-flash' }, 'teacher-jwt')).status, 400);
  assert.equal((await call({ action: 'test_ai' }, 'teacher-jwt')).body.ok, true);
  assert.ok(!JSON.stringify((await call({ action: 'ai_status' }, 'teacher-jwt')).body).includes('gsk_secret'));
}
{
  const { call } = setup();
  const res = await F.createHandler({ db: {}, providers: {} })(new Request('http://x', { method: 'OPTIONS' }));
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal((await call({ action: 'turn' })).status, 404);
}
// An AI call that hangs ends with a clear error instead of running forever.
{
  const hanging = (url, init) => new Promise((_, reject) => {
    init.signal.addEventListener('abort', () => reject(new Error('aborted')));
  });
  const providers = F.makeProviders(hanging, { timeoutMs: 50 });
  await assert.rejects(
    providers.chat({ provider: 'gemini', model: 'gemini-2.5-flash', api_key: 'k' }, { system: 's', messages: [{ role: 'user', content: 'hi' }] }),
    (e) => e instanceof F.AiError && e.status === 504 && /took too long/.test(e.message),
  );
}
// Students' own keys: optional, or required by the teacher; never stored.
{
  const { store, script, call } = setup();
  const r1 = await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: 'Selection bias.', api_key: 'gsk_student_9999' });
  assert.equal(r1.status, 200);
  assert.ok(script.calls.length && script.calls.every((c) => c.conf.api_key === 'gsk_student_9999' && c.conf.model === 'llama-3.3-70b-versatile'), 'the student key is used with the teacher model');
  assert.equal(store.ai.api_key, 'gsk_secret_1234', 'the student key is not saved');
  assert.ok(!JSON.stringify(store.attempt).includes('gsk_student_9999'), 'the student key is not stored in the attempt');

  assert.equal((await call({ action: 'student_keys', required: true })).status, 401, 'only the teacher can require student keys');
  const r2 = await call({ action: 'student_keys', required: true }, 'teacher-jwt');
  assert.equal(r2.body.require_student_keys, true);
  const r3 = await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: 'More.' });
  assert.equal(r3.status, 409); assert.equal(r3.body.kind, 'need_key');

  script.fail = new F.AiError("Groq didn't accept the API key.", 'auth');
  const r4 = await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: 'More.', api_key: 'gsk_bad_key_0000' });
  assert.equal(r4.body.kind, 'own_key'); assert.match(r4.body.error, /your key/);
  assert.match(F.keyProblem('API key not valid. Please pass a valid API key.'), /starts with AIza/);
  assert.match(F.keyProblem('Permission denied: the caller does not have permission'), /personal Gmail/);

  store.attempt.is_preview = true;
  script.calls.length = 0;
  assert.equal((await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: 'Preview.' })).status, 200, 'the teacher preview uses the teacher key');
  assert.ok(script.calls.every((c) => c.conf.api_key === 'gsk_secret_1234'));
}
// Students choose their own provider and model.
{
  const { store, script, call } = setup();
  const r0 = await call({ action: 'student_keys', choice: true }, 'teacher-jwt');
  assert.equal(r0.body.student_choice, true);
  const r1 = await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: 'Bias.', api_key: 'AIza_student' });
  assert.equal(r1.body.kind, 'need_key', 'a provider and model are needed too');
  const r2 = await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: 'Bias.', api_key: 'AIza_student', provider: 'gemini', model: 'gemini-3.5-flash' });
  assert.equal(r2.status, 200);
  assert.ok(script.calls.every((c) => c.conf.provider === 'gemini' && c.conf.model === 'gemini-3.5-flash' && c.conf.api_key === 'AIza_student'));
  assert.equal(store.attempt.model, 'gemini-3.5-flash', 'the model used is recorded');
  assert.equal(store.ai.provider, 'groq', "the teacher's settings are unchanged");
  const r3 = await call({ action: 'student_models', attempt_id: ATTEMPT_ID, token: 'nope', provider: 'groq', api_key: 'gsk_x' });
  assert.equal(r3.status, 404, 'checking a key needs a real debate link');
}
// How a message was entered (pasted or typed) is checked, stored and never sent to the AI.
{
  assert.deepEqual(F.cleanInput({ pastes: 1, pasted_chars: 412, typed_chars: 18 }, 430), { pastes: 1, pasted_chars: 412, typed_chars: 18 });
  assert.deepEqual(F.cleanInput({ pastes: 0, pasted_chars: 0, typed_chars: 5 }, 5), { pastes: 0, pasted_chars: 0, typed_chars: 5 });
  assert.equal(F.cleanInput(null, 5), null);
  assert.equal(F.cleanInput('x', 5), null);
  assert.equal(F.cleanInput({ pastes: 1, pasted_chars: 9, typed_chars: 0 }, 5), null, 'more pasted characters than the message has');
  assert.equal(F.cleanInput({ pastes: 1, pasted_chars: 3, typed_chars: 3 }, 5), null, 'pasted and typed add up to more than the message');
  assert.equal(F.cleanInput({ pastes: -1, pasted_chars: 0, typed_chars: 5 }, 5), null, 'negative counts');
  assert.equal(F.cleanInput({ pastes: 1.5, pasted_chars: 2, typed_chars: 3 }, 5), null, 'counts must be whole numbers');
  assert.equal(F.cleanInput({ pastes: '1', pasted_chars: 2, typed_chars: 3 }, 5), null, 'counts must be numbers');
  assert.equal(F.cleanInput({ pastes: 0, pasted_chars: 2, typed_chars: 3 }, 5), null, 'pasted text needs a paste');

  const { store, script, call } = setup();
  const msg = 'A huge sample cannot fix selection bias.';
  let r = await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: msg, input: { pastes: 1, pasted_chars: 30, typed_chars: msg.length - 30 } });
  assert.equal(r.status, 200);
  assert.deepEqual(store.attempt.messages[1].input, { pastes: 1, pasted_chars: 30, typed_chars: msg.length - 30 }, 'the counts are stored on the message');
  for (const c of script.calls) {
    assert.ok(!JSON.stringify(c.opts).includes('pasted_chars'), 'the AI and the judge never see the counts');
  }
  r = await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: 'Typed.', input: { pastes: 'lots' } });
  assert.equal(r.status, 200, 'bad counts never block a turn');
  assert.equal(store.attempt.messages[3].input, undefined, 'bad counts are dropped');
  r = await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: 'No counts.' });
  assert.equal(r.status, 200);
  assert.equal(store.attempt.messages[5].input, undefined);
}
// ── Students who ignore the AI's question (#3) ───────────────────────
const FIXTURES = JSON.parse(readFileSync(join(root, 'tests/fixtures/judge-fixtures.json'), 'utf8')).fixtures;
{
  // The judge's reply: engaged, latest, and safe defaults
  assert.equal(F.parseJudge('{"met":[1],"engaged":false}', 4).engaged, false);
  assert.equal(F.parseJudge('{"met":[1],"engaged":"false"}', 4).engaged, false);
  assert.equal(F.parseJudge('{"met":[1],"engaged":true}', 4).engaged, true);
  assert.equal(F.parseJudge('{"met":[1]}', 4).engaged, true, 'a missing value counts as engaged');
  assert.equal(F.parseJudge('{"met":[1],"engaged":"maybe"}', 4).engaged, true, 'an unreadable value counts as engaged');
  assert.equal(F.parseJudge('not json', 4).engaged, true, 'a judge error never penalises the student');
  assert.deepEqual(F.parseJudge('{"met":[1,2],"latest":[2]}', 4).latest, [1]);
  assert.equal(F.parseJudge('{"met":[1,2]}', 4).latest, null);
  assert.ok(F.judgePrompt(task0, [{ role: 'assistant', content: 'hi' }]).system.includes('"engaged"'));

  // Scoring under each rule. Points 1 and 2 (35 + 30) were first made in a turn that ignored the AI.
  const log = [
    { turn: 1, met: [0, 1], latest: [0, 1], newly: [0, 1], engaged: false },
    { turn: 2, met: [0, 1, 2], latest: [2], newly: [2], engaged: true },
  ];
  assert.deepEqual(F.creditedPoints(log, 'off'), [0, 1, 2]);
  assert.deepEqual(F.creditedPoints(log, 'none'), [2], 'no credit until the point is made again in a turn that responds');
  assert.deepEqual(F.creditedPoints([...log, { turn: 3, met: [0, 1, 2], latest: [0], newly: [], engaged: true }], 'none'), [0, 2]);
  assert.deepEqual(F.creditedPoints([{ turn: 1, met: [0], latest: null, newly: [0], engaged: true }], 'none'), [0], 'lenient when the judge gives no "latest"');
  assert.equal(F.computeScore(crit, [0, 1, 2], log, 'off'), 85);
  assert.equal(F.computeScore(crit, [0, 1, 2], log, 'warn'), 85, 'warn only: full score');
  assert.equal(F.computeScore(crit, [0, 1, 2], log, 'half'), 53, 'half credit: (17.5 + 15 + 20) / 100');
  assert.equal(F.computeScore(crit, [2], log, 'none'), 20);
  assert.deepEqual(F.pointCredit(crit, [0, 1, 2], log, 'half'), [0.5, 0.5, 1, null]);
  assert.deepEqual(F.pointCredit(crit, [2], log, 'none'), [0, 0, 1, null]);
  assert.equal(F.computeScore(crit, [0, 1, 2], [], 'half'), 85, 'attempts from before the check keep their score');
  assert.ok(F.defenderSystem(task0, { ignored: true }).includes("haven't answered you"));
  assert.ok(!F.defenderSystem(task0, {}).includes("haven't answered you"));
  assert.ok(!F.defenderSystem(task0, { concede: true, ignored: true }).includes("haven't answered you"));
}
const withRule = (flow_rule, extra = {}) => ({ attempt: { task_snapshot: { criteria: task0.criteria, persona: task0.persona, max_turns: 8, language: 'en', course_title: 'Statistics 101', flow_rule, ...extra } } });
const judgeReply = (met, latest, engaged) => JSON.stringify({ met: met.map((i) => i + 1), latest: latest.map((i) => i + 1), engaged, notes: 'n' });
{
  // The five-points fixture under "warn only": every listing turn is caught, the AI asks again, the score is unchanged.
  const fx = FIXTURES[0];
  const { store, script, call } = setup(withRule('warn'));
  const students = fx.messages.filter((m) => m.role === 'user');
  const metByTurn = [[0], [0, 2], [0, 2, 3], [0, 1, 2, 3], [0, 1, 2, 3]];
  students.forEach((m, i) => script.judge.push(judgeReply(metByTurn[i], metByTurn[i].filter((x) => !(metByTurn[i - 1] || []).includes(x)), fx.expected.engaged[i])));
  for (const m of students) await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: m.content });
  assert.deepEqual(store.attempt.judge_log.map((e) => e.engaged), fx.expected.engaged, 'engaged is saved for each turn');
  assert.equal(store.attempt.status, 'in_progress', 'the AI never gives in on a turn that ignored it');
  assert.ok(store.attempt.messages.filter((m) => m.role === 'user').slice(1).every((m) => m.ignored), 'the student sees a notice');
  const replies = script.calls.filter((c) => !c.opts.json);
  assert.ok(replies.slice(1).every((c) => c.opts.system.includes("haven't answered you")), 'the character repeats its question');
  script.judge.push(judgeReply([0, 1, 2, 3], [], true));
  await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: 'Because only people online can answer, so older rural voters are missing.' });
  assert.equal(store.attempt.status, 'conceded', 'it gives in on the next turn that responds');
  assert.equal(store.attempt.score, 100, 'warn only: full score');
}
{
  // The answering fixture: engaged on every turn, nothing flagged.
  const fx = FIXTURES[1];
  const { store, script, call } = setup(withRule('half'));
  const students = fx.messages.filter((m) => m.role === 'user');
  script.judge.push(judgeReply([0], [0], fx.expected.engaged[0]), judgeReply([0, 1, 3], [1, 3], fx.expected.engaged[1]));
  for (const m of students) await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: m.content });
  assert.deepEqual(store.attempt.judge_log.map((e) => e.engaged), [true, true]);
  assert.ok(store.attempt.messages.every((m) => !m.ignored));
  assert.deepEqual(store.attempt.point_credit, [1, 1, null, 1]);
}
{
  // Half credit
  const { store, script, call } = setup(withRule('half'));
  script.judge.push(judgeReply([0, 1], [0, 1], false), judgeReply([0, 1, 2], [2], true));
  await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: 'Bias. Missing people.' });
  await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: 'To answer you: the margin of error assumes a random sample.' });
  assert.equal(store.attempt.status, 'conceded');
  assert.equal(store.attempt.score, 53);
  assert.deepEqual(store.attempt.point_credit, [0.5, 0.5, 1, null]);
}
{
  // No credit: the points are held back until made again in a turn that responds
  const { store, script, call } = setup(withRule('none'));
  script.judge.push(judgeReply([0, 1], [0, 1], false));
  await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: 'Bias. Missing people.' });
  assert.deepEqual(store.attempt.criteria_met, []);
  assert.deepEqual(store.attempt.point_credit, [0, 0, null, null]);
  script.judge.push(judgeReply([0, 1, 2], [2], true));
  await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: 'You asked about the margin of error: it assumes a random sample.' });
  assert.deepEqual(store.attempt.criteria_met, [2], 'only the point made while responding counts');
  assert.equal(store.attempt.status, 'in_progress');
  script.judge.push(judgeReply([0, 1, 2], [0, 1], true));
  await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: 'And to your question: bias is systematic, and rural people are missing.' });
  assert.deepEqual(store.attempt.criteria_met, [0, 1, 2]);
  assert.equal(store.attempt.status, 'conceded'); assert.equal(store.attempt.score, 85);
}
{
  // "Off" (tasks from before the setting): no notice, no effect, but the judge still records it
  const { store, script, call } = setup(withRule('off'));
  script.judge.push(judgeReply([0, 1, 2], [0, 1, 2], false));
  await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: 'Everything at once.' });
  assert.equal(store.attempt.status, 'conceded'); assert.equal(store.attempt.score, 85);
  assert.equal(store.attempt.judge_log[0].engaged, false);
  assert.ok(!store.attempt.messages[1].ignored);
}
// ── Keeping the AI on the claim (#4) ─────────────────────────────────
{
  assert.equal(F.parseJudge('{"met":[],"ai_on_topic":false}', 4).ai_on_topic, false);
  assert.equal(F.parseJudge('{"met":[]}', 4).ai_on_topic, true, 'a missing value counts as on topic');
  assert.equal(F.parseJudge('{"met":[],"ai_on_topic":"??"}', 4).ai_on_topic, true, 'an unreadable value counts as on topic');
  assert.ok(F.judgePrompt(task0, [{ role: 'assistant', content: 'hi' }]).system.includes('"ai_on_topic"'));

  // The tighter character rules
  const sys = F.defenderSystem(task0);
  assert.ok(!/different angle each turn/.test(sys), 'no more "a different angle each turn"');
  assert.ok(sys.includes('ONLY from the claim and the "Arguments you can draw on"'));
  assert.ok(sys.includes('every question you ask must be about why the claim is or isn\'t true in this scenario'));
  assert.ok(!/push on other aspects/.test(F.defenderSystem(task0, { met: [0] })));
  assert.ok(F.defenderSystem(task0, { met: [0] }).includes('Never hint at what argument would change your mind'));

  // The drift rule: an off-topic AI reply, or DRIFT_TURNS turns with no new point
  assert.equal(F.DRIFT_TURNS, 3);
  assert.equal(F.isDrifting([]), false);
  assert.equal(F.isDrifting([{ turn: 1, newly: [0], ai_on_topic: true }, { turn: 2, newly: [], ai_on_topic: false }]), true, 'drifting after an off-topic reply');
  const quiet = (turn) => ({ turn, newly: [], ai_on_topic: true });
  assert.equal(F.isDrifting([quiet(1), quiet(2)]), false, 'two quiet turns are not yet drifting');
  assert.equal(F.isDrifting([quiet(1), quiet(2), quiet(3)]), true, 'three turns with no new point');
  assert.equal(F.isDrifting([quiet(1), { turn: 2, newly: [1], ai_on_topic: true }, quiet(3), quiet(4)]), false);
  assert.equal(F.isDrifting([{ turn: 1, newly: [1], ai_on_topic: true }, quiet(2), quiet(3), quiet(4)]), true);
  const back = F.defenderSystem(task0, { drift: true });
  assert.ok(back.includes('restate your original claim in one sentence') && back.includes('Never mind that. My point stands'), 'the next reply brings the debate back');
  assert.ok(!F.defenderSystem(task0, { drift: true, concede: true }).includes('restate your original claim'), 'conceding comes first');
  assert.ok(F.defenderSystem(task0, { drift: true, ignored: true }).includes('about the claim itself'));
}
{
  // The off-topic fixture through the handler: the reply is marked, the student is not penalised, the next reply restates the claim
  const fx = FIXTURES[2];
  const { store, script, call } = setup(withRule('none'));
  const students = fx.messages.filter((m) => m.role === 'user');
  script.judge.push(
    JSON.stringify({ met: [1], latest: [1], engaged: true, ai_on_topic: fx.expected.ai_on_topic[0], notes: 'n' }),
    // the judge says the cricket answer ignores the claim, but the AI started it
    JSON.stringify({ met: [1], latest: [], engaged: false, ai_on_topic: fx.expected.ai_on_topic[1], notes: 'n' }),
  );
  for (const m of students) await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: m.content });
  const [first, second] = store.attempt.judge_log;
  assert.equal(first.ai_on_topic, true); assert.equal(second.ai_on_topic, false, 'ai_on_topic is saved');
  assert.equal(second.engaged, true, 'after an off-topic AI reply the student\'s next message counts as engaged');
  assert.equal(second.engaged_because, 'ai_off_topic');
  assert.ok(!store.attempt.messages.some((m) => m.ignored), 'no notice for the student');
  assert.equal(second.drift, true);
  const lastReply = script.calls.filter((c) => !c.opts.json).at(-1);
  assert.ok(lastReply.opts.system.includes('restate your original claim'), 'the next reply restates the claim');
}
{
  // Three turns with no new point bring the debate back, whatever the task's setting
  const { store, script, call } = setup(withRule('off'));
  for (let i = 0; i < 3; i++) script.judge.push('{"met":[],"engaged":true,"ai_on_topic":true}');
  for (let i = 0; i < 3; i++) await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: `answer ${i}` });
  const systems = script.calls.filter((c) => !c.opts.json).map((c) => c.opts.system);
  assert.ok(!systems[0].includes('restate your original claim') && !systems[1].includes('restate your original claim'));
  assert.ok(systems[2].includes('restate your original claim'));
  assert.deepEqual(store.attempt.criteria_met, [], 'the drift rule never changes points or scores');
  // The judge's verdict on the opening is ignored: the teacher wrote it
  const t = setup(withRule('warn'));
  t.script.judge.push('{"met":[],"engaged":true,"ai_on_topic":false}');
  await t.call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: 'First.' });
  assert.equal(t.store.attempt.judge_log[0].ai_on_topic, true);
}
// ── Teachers decide on students' flags (#2) ──────────────────────────
{
  const FLAG = (n) => `40000000-0000-0000-0000-00000000000${n}`;
  const finished = {
    status: 'max_turns', score: 50, turns: 2, criteria_met: [0], original_score: null,
    judge_log: [{ turn: 1, met: [0], latest: [0], newly: [0], engaged: true }, { turn: 2, met: [0], latest: [], newly: [], engaged: false }],
  };
  // crit weights: 35, 30, 20, 15
  const { store, call } = setup({ attempt: { ...finished, task_snapshot: { ...withRule('none').attempt.task_snapshot } } });
  store.flags.push(
    { id: FLAG(1), attempt_id: ATTEMPT_ID, kind: 'criterion', target: 1, reason: 'I explained who is missing in message 2.', status: 'open' },
    { id: FLAG(2), attempt_id: ATTEMPT_ID, kind: 'reply', target: 2, reason: 'The AI ignored my argument here.', status: 'open' },
    { id: FLAG(3), attempt_id: ATTEMPT_ID, kind: 'criterion', target: 2, reason: 'I made the margin of error point too.', status: 'open' },
  );
  const resolve = (flag_id, decision, note, jwt = 'teacher-jwt') => call({ action: 'resolve_flag', flag_id, decision, note }, jwt);
  assert.equal((await resolve(FLAG(1), 'upheld', '', null)).status, 401, 'only the teacher decides');
  assert.equal((await resolve(FLAG(1), 'upheld', '', 'other-jwt')).status, 401);
  assert.equal((await resolve(FLAG(1), 'maybe')).status, 400);
  assert.equal((await resolve('nope', 'upheld')).status, 404);

  // Dismissing changes nothing but the flag
  let r = await resolve(FLAG(3), 'dismissed', 'You named the margin of error but did not explain it.');
  assert.equal(r.status, 200); assert.equal(r.body.changed, null);
  assert.equal(store.attempt.score, 50); assert.deepEqual(store.attempt.criteria_met, [0]);
  assert.equal(store.flags[2].status, 'dismissed'); assert.match(store.flags[2].teacher_note, /did not explain/);
  assert.equal((await resolve(FLAG(3), 'upheld')).status, 409, 'a reviewed flag cannot be decided again');

  // Agreeing with any other kind records the decision only
  r = await resolve(FLAG(2), 'upheld', 'Fair point.');
  assert.equal(r.body.changed, null); assert.equal(store.attempt.score, 50);

  // Agreeing with a missed point adds it and recalculates the score, keeping the original
  r = await resolve(FLAG(1), 'upheld', '');
  assert.equal(r.status, 200);
  assert.deepEqual(store.attempt.criteria_met, [0, 1]);
  assert.equal(store.attempt.score, F.computeScore(F.cleanCriteria(task0.criteria), [0, 1], finished.judge_log, 'none'));
  assert.equal(store.attempt.score, 65);
  assert.equal(store.attempt.original_score, 50, 'the original score is kept');
  assert.equal(store.attempt.status, 'max_turns', 'the outcome stays as it was');
  assert.deepEqual(store.attempt.point_credit, [1, 1, null, null]);

  // A second change keeps the first original score
  store.flags.push({ id: FLAG(4), attempt_id: ATTEMPT_ID, kind: 'criterion', target: 3, reason: 'I mentioned self-selection.', status: 'open' });
  await resolve(FLAG(4), 'upheld');
  assert.equal(store.attempt.score, 80); assert.equal(store.attempt.original_score, 50);
}
{
  // "I did respond to the question": agreeing makes the turn engaged and recalculates
  const log = [{ turn: 1, met: [0, 1], latest: [0, 1], newly: [0, 1], engaged: false }, { turn: 2, met: [0, 1], latest: [], newly: [], engaged: true }];
  const attempt = { status: 'gave_up', score: 0, turns: 2, criteria_met: [], judge_log: log, original_score: null };
  const task = { criteria: F.cleanCriteria(task0.criteria), flow_rule: 'none' };
  const patch = F.applyUpheldFlag(attempt, task, { kind: 'engagement', target: 1 });
  assert.equal(patch.judge_log[0].engaged, true); assert.equal(patch.judge_log[0].engaged_because, 'teacher');
  assert.deepEqual(patch.criteria_met, [0, 1]); assert.equal(patch.score, 65); assert.equal(patch.original_score, 0);
  const half = F.applyUpheldFlag({ ...attempt, criteria_met: [0, 1], score: 33 }, { ...task, flow_rule: 'half' }, { kind: 'engagement', target: 1 });
  assert.equal(half.score, 65, 'half credit becomes full credit');
  assert.equal(F.applyUpheldFlag(attempt, task, { kind: 'feedback', target: null }), null);
  assert.equal(F.applyUpheldFlag(attempt, task, { kind: 'criterion', target: 9 }), null);
}
// ── Any OpenAI-compatible provider (#5) ──────────────────────────────
{
  // Addresses the server must never call
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '0.0.0.0', '100.64.0.1',
    '::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '64:ff9b::a00:1', 'ff02::1', 'nonsense']) {
    assert.equal(F.isPrivateAddress(ip), true, `${ip} is private`);
  }
  for (const ip of ['8.8.8.8', '172.32.0.1', '1.1.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
    assert.equal(F.isPrivateAddress(ip), false, `${ip} is public`);
  }
  assert.equal(F.checkBaseUrl('https://openrouter.ai/api/v1/'), 'https://openrouter.ai/api/v1');
  assert.equal(F.checkBaseUrl(' https://LLM.example.org:8443/v1 '), 'https://llm.example.org:8443/v1');
  for (const bad of ['http://openrouter.ai/api/v1', 'https://user:pw@openrouter.ai/v1', 'https://localhost/v1', 'https://api.localhost/v1',
    'https://127.0.0.1/v1', 'https://[::1]/v1', 'https://10.0.0.5/v1', 'https://192.168.0.2/v1', 'https://169.254.169.254/latest',
    'https://[::ffff:127.0.0.1]/v1', 'https://2130706433/v1', 'https://0x7f.1/v1', 'https://x.example.org/v1?key=1', 'ftp://x.org', 'not a url', '']) {
    assert.throws(() => F.checkBaseUrl(bad), (e) => e instanceof F.AiError && e.kind === 'config', `${bad} is refused`);
  }
  assert.deepEqual(F.cleanHeaders({ 'HTTP-Referer': 'https://my.school', 'X-Title': 'Refute' }), { 'HTTP-Referer': 'https://my.school', 'X-Title': 'Refute' });
  assert.deepEqual(F.cleanHeaders(null), {});
  assert.throws(() => F.cleanHeaders({ Authorization: 'Bearer x' }), /set by Refute/);
  assert.throws(() => F.cleanHeaders({ 'X-A': 'a\r\nHost: evil' }), /isn't allowed/);
  assert.throws(() => F.cleanHeaders({ 'bad name': 'x' }), /valid header name/);
  assert.throws(() => F.cleanHeaders(Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`X-${n}`, 'v']))), /at most 5/);
}

/** A fake OpenAI-compatible server. Records each request. */
function fakeServer({ jsonMode = true, models = true, status = 200, redirect = null, huge = false } = {}) {
  const seen = [];
  const reply = (body, s = 200, headers = {}) => new Response(JSON.stringify(body), { status: s, headers: { 'Content-Type': 'application/json', ...headers } });
  const fetchImpl = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    seen.push({ url, init, body });
    if (redirect && !url.includes('/moved/')) return new Response('', { status: redirect.status || 307, headers: { location: redirect.to } });
    if (status !== 200) return reply({ error: { message: `fake error ${status}` } }, status);
    if (url.endsWith('/models')) return models ? reply({ data: [{ id: 'my-model' }, { id: 'text-embedding-3' }, { id: 'another-model' }] }) : reply({ error: 'no' }, 404);
    if (body.response_format && !jsonMode) return reply({ error: { message: 'response_format is not supported by this model' } }, 400);
    if (huge) return new Response('x'.repeat(F.MAX_RESPONSE_BYTES + 10), { status: 200 });
    const sys = body.messages[0].content;
    let content = 'Not convinced.';
    if (sys.includes('connection test')) content = 'ready';
    else if (sys.includes('strict, impartial examiner')) content = 'Here you go: {"met":[1,2,3],"latest":[1,2,3],"engaged":true,"ai_on_topic":true,"notes":"All there."}';
    else if (sys.includes('supportive university tutor')) content = '### Why the claim was wrong\nBias.';
    else if (sys.includes('concede sincerely')) content = 'You are right.';
    return reply({ choices: [{ message: { content } }] });
  };
  return { fetchImpl, seen };
}
const CUSTOM = { provider: 'custom', provider_label: 'OpenRouter', base_url: 'https://llm.example.org/api/v1', model: 'my-model', api_key: 'sk-or-secret-7777', extra_headers: { 'HTTP-Referer': 'https://my.school' } };
const ask = { system: 'You are a connection test. Reply with exactly the word: ready', messages: [{ role: 'user', content: 'hi' }] };
{
  // Calls go to {base}/chat/completions with the key and the extra headers
  const srv = fakeServer();
  const p = F.makeProviders(srv.fetchImpl);
  assert.equal(await p.chat(CUSTOM, ask), 'ready');
  assert.equal(srv.seen[0].url, 'https://llm.example.org/api/v1/chat/completions');
  assert.equal(srv.seen[0].init.headers.Authorization, 'Bearer sk-or-secret-7777');
  assert.equal(srv.seen[0].init.headers['HTTP-Referer'], 'https://my.school');
  assert.equal(srv.seen[0].init.redirect, 'manual', 'redirects are never followed blindly');
  assert.equal(srv.seen[0].body.model, 'my-model');
  // A server without a key gets no Authorization header
  await p.chat({ ...CUSTOM, api_key: '' }, ask);
  assert.equal(srv.seen[1].init.headers.Authorization, undefined);
  // The model list, without embedding models
  assert.deepEqual(await p.listModels(CUSTOM), ['another-model', 'my-model']);
  assert.equal(srv.seen[2].url, 'https://llm.example.org/api/v1/models');
  // Groq uses the same code with its fixed address
  const g = fakeServer();
  await F.makeProviders(g.fetchImpl).chat({ provider: 'groq', model: 'llama', api_key: 'gsk_1' }, ask);
  assert.equal(g.seen[0].url, 'https://api.groq.com/openai/v1/chat/completions');
}
{
  // A provider that refuses JSON mode: the judge call is retried once without it
  const srv = fakeServer({ jsonMode: false });
  const p = F.makeProviders(srv.fetchImpl);
  const text = await p.chat(CUSTOM, { ...ask, system: 'You are a strict, impartial examiner.', json: true });
  assert.equal(srv.seen.length, 2); assert.ok(srv.seen[0].body.response_format); assert.ok(!srv.seen[1].body.response_format);
  assert.deepEqual(F.parseJudge(text, 4).met, [0, 1, 2], 'parseJudge reads the JSON from plain text');
}
{
  // Errors carry the provider's name
  const errorFor = async (status) => {
    try { await F.makeProviders(fakeServer({ status }).fetchImpl).chat(CUSTOM, ask); } catch (e) { return e; }
    return null;
  };
  let e = await errorFor(401); assert.equal(e.kind, 'auth'); assert.match(e.message, /^OpenRouter didn't accept the API key/);
  e = await errorFor(403); assert.equal(e.kind, 'auth');
  e = await errorFor(404); assert.equal(e.kind, 'model'); assert.match(e.message, /OpenRouter doesn't offer the model "my-model"/);
  e = await errorFor(429); assert.equal(e.kind, 'quota'); assert.match(e.message, /OpenRouter's limit/);
  e = await errorFor(500); assert.match(e.message, /OpenRouter is having trouble/);
  const hanging = (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  await assert.rejects(F.makeProviders(hanging, { timeoutMs: 30 }).chat(CUSTOM, ask), (x) => x.kind === 'network' && /OpenRouter took too long/.test(x.message));
  await assert.rejects(F.makeProviders(fakeServer({ huge: true }).fetchImpl).chat(CUSTOM, ask), /too large/);
}
{
  // Redirects: to another host refused, to the same host followed (307)
  await assert.rejects(F.makeProviders(fakeServer({ redirect: { to: 'https://evil.example.com/v1/chat/completions' } }).fetchImpl).chat(CUSTOM, ask),
    (e) => e.kind === 'config' && /different address \(evil\.example\.com\)/.test(e.message));
  await assert.rejects(F.makeProviders(fakeServer({ redirect: { to: 'http://llm.example.org/moved/chat/completions' } }).fetchImpl).chat(CUSTOM, ask), /different address/);
  const same = fakeServer({ redirect: { to: 'https://llm.example.org/moved/chat/completions', status: 307 } });
  assert.equal(await F.makeProviders(same.fetchImpl).chat(CUSTOM, ask), 'ready');
  assert.equal(same.seen[1].url, 'https://llm.example.org/moved/chat/completions');
  // A browser hides where a redirect goes: refused
  const opaque = async () => ({ type: 'opaqueredirect', status: 0, ok: false, headers: new Headers() });
  await assert.rejects(F.makeProviders(opaque).chat(CUSTOM, ask), /different address/);
}
{
  // The name is looked up, and a private answer is refused
  const srv = fakeServer();
  const lookups = [];
  const p = (answer) => F.makeProviders(srv.fetchImpl, { resolveHost: async (h) => { lookups.push(h); if (answer instanceof Error) throw answer; return answer; } });
  await assert.rejects(p(['10.0.0.7']).chat(CUSTOM, ask), (e) => e.kind === 'config' && /private or local/.test(e.message));
  await assert.rejects(p(['93.184.216.34', '::1']).chat(CUSTOM, ask), /private or local/);
  await assert.rejects(p([]).chat(CUSTOM, ask), /Couldn't look up/);
  await assert.rejects(p(new Error('no dns')).chat(CUSTOM, ask), /Couldn't look up/);
  const before = srv.seen.length;
  assert.equal(await p(['93.184.216.34']).chat(CUSTOM, ask), 'ready');
  assert.equal(srv.seen.length, before + 1, 'nothing is sent to a private address');
  assert.ok(lookups.every((h) => h === 'llm.example.org'));
}
{
  // The teacher saves a custom provider. The model list fails, so they type the model.
  const srv = fakeServer({ models: false });
  const { store, call } = setup({ ai: null, realProviders: F.makeProviders(srv.fetchImpl) });
  const base = { provider: 'custom', provider_label: 'OpenRouter', base_url: 'https://llm.example.org/api/v1', api_key: 'sk-or-secret-7777', extra_headers: { 'HTTP-Referer': 'https://my.school' }, key_url: 'https://openrouter.ai/keys' };
  let r = await call({ action: 'list_models', ...base }, 'teacher-jwt');
  assert.equal(r.status, 502); assert.match(r.body.error, /OpenRouter/);
  assert.equal((await call({ action: 'save_ai', ...base, base_url: 'http://llm.example.org/api/v1', model: 'my-model' }, 'teacher-jwt')).body.error, 'The base URL must start with https://');
  assert.match((await call({ action: 'save_ai', ...base, base_url: 'https://192.168.1.10/v1', model: 'my-model' }, 'teacher-jwt')).body.error, /private or local/);
  assert.equal((await call({ action: 'save_ai', ...base, provider_label: '', model: 'my-model' }, 'teacher-jwt')).status, 400, 'a name is needed');
  assert.equal((await call({ action: 'save_ai', ...base, extra_headers: { Authorization: 'x' }, model: 'my-model' }, 'teacher-jwt')).status, 400);
  assert.equal((await call({ action: 'save_ai', ...base, key_url: 'javascript:alert(1)', model: 'my-model' }, 'teacher-jwt')).status, 400);
  assert.equal((await call({ action: 'save_ai', provider: 'custom', model: 'my-model' }, 'teacher-jwt')).status, 400);
  assert.equal((await call({ action: 'list_models', provider: 'custom', base_url: 'https://llm.example.org/api/v1', provider_label: 'X' })).status, 401, 'only the teacher');
  r = await call({ action: 'save_ai', ...base, model: 'my-model' }, 'teacher-jwt');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(store.ai.provider, 'custom'); assert.equal(store.ai.base_url, 'https://llm.example.org/api/v1'); assert.equal(store.ai.model, 'my-model');
  assert.ok(srv.seen.some((x) => x.body && x.body.messages && x.body.messages[0].content.includes('connection test')), 'a test message is sent before saving');
  const st = (await call({ action: 'ai_status' }, 'teacher-jwt')).body;
  assert.equal(st.key_hint, '7777'); assert.deepEqual(st.header_names, ['HTTP-Referer']); assert.equal(st.provider_label, 'OpenRouter');
  assert.ok(!JSON.stringify(r.body).includes('sk-or-secret') && !JSON.stringify(st).includes('sk-or-secret'), 'the key is never sent back');
  assert.ok(!JSON.stringify(st).includes('my.school'), 'header values are never sent back');
  // Changing only the model keeps the key and the headers; a new address never gets the old key
  const { extra_headers, ...noHeaders } = base;
  await call({ action: 'save_ai', ...noHeaders, api_key: '', model: 'another-model' }, 'teacher-jwt');
  assert.equal(store.ai.api_key, 'sk-or-secret-7777');
  assert.deepEqual(store.ai.extra_headers, { 'HTTP-Referer': 'https://my.school' }, 'headers left out are kept');
  await call({ action: 'save_ai', ...noHeaders, extra_headers: {}, api_key: '', model: 'another-model' }, 'teacher-jwt');
  assert.deepEqual(store.ai.extra_headers, {}, 'headers sent replace the saved ones');
  await call({ action: 'save_ai', ...base, api_key: '', base_url: 'https://other.example.net/v1', model: 'my-model' }, 'teacher-jwt');
  assert.equal(store.ai.api_key, '', 'the saved key is not sent to a different server');
  assert.equal(srv.seen.at(-1).init.headers.Authorization, undefined);
  // A server that needs no key
  r = await call({ action: 'save_ai', ...base, api_key: '', no_key: true, model: 'my-model' }, 'teacher-jwt');
  assert.equal(r.status, 200); assert.equal(r.body.has_key, false); assert.equal(store.ai.api_key, '');
}
{
  // A full debate (judge, reply) and the final feedback through a custom provider
  const srv = fakeServer({ jsonMode: false });
  const { store, call } = setup({ ai: { ...CUSTOM }, realProviders: F.makeProviders(srv.fetchImpl) });
  const r = await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: 'Bias, missing people and the margin of error assumes a random sample.' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(store.attempt.status, 'conceded'); assert.equal(store.attempt.score, 85);
  assert.ok(store.attempt.debrief.startsWith('### Why the claim was wrong'));
  assert.equal(store.attempt.model, 'OpenRouter · my-model', 'the provider name is saved with the model');
  assert.ok(srv.seen.every((x) => x.url.startsWith('https://llm.example.org/api/v1/')));
}
{
  // Students and a custom provider
  const srv = fakeServer();
  const { store, call } = setup({ ai: { ...CUSTOM, student_choice: true, student_custom: false }, realProviders: F.makeProviders(srv.fetchImpl) });
  const send = (extra) => call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: 'Bias.', api_key: 'sk-student-1', model: 'my-model', ...extra });
  assert.equal((await send({ provider: 'custom' })).body.kind, 'need_key', "students can't use the custom provider unless the teacher allows it");
  assert.equal((await call({ action: 'student_models', attempt_id: ATTEMPT_ID, token: 'tok', provider: 'custom', api_key: 'sk-student-1' })).status, 400);
  await call({ action: 'student_keys', custom: true }, 'teacher-jwt');
  assert.equal(store.ai.student_custom, true);
  const models = await call({ action: 'student_models', attempt_id: ATTEMPT_ID, token: 'tok', provider: 'custom', api_key: 'sk-student-1', base_url: 'https://evil.example.com/v1' });
  assert.deepEqual(models.body.models, ['another-model', 'my-model']);
  srv.seen.length = 0;
  const r = await send({ provider: 'custom', base_url: 'https://evil.example.com/v1', extra_headers: { 'X-Evil': '1' } });
  assert.equal(r.status, 200);
  assert.ok(srv.seen.length && srv.seen.every((x) => x.url.startsWith('https://llm.example.org/api/v1/')), 'a base URL sent by a student is ignored');
  assert.ok(srv.seen.every((x) => x.init.headers.Authorization === 'Bearer sk-student-1' && !x.init.headers['X-Evil']));
  assert.equal(store.ai.api_key, 'sk-or-secret-7777', "the student's key is not saved");
}
{
  // "Students must use their own key" with a custom provider
  const srv = fakeServer();
  const { call } = setup({ ai: { ...CUSTOM, require_student_keys: true }, realProviders: F.makeProviders(srv.fetchImpl) });
  const r = await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: 'Bias.' });
  assert.equal(r.body.kind, 'need_key'); assert.match(r.body.error, /own OpenRouter key/);
  const ok = await call({ action: 'turn', attempt_id: ATTEMPT_ID, token: 'tok', message: 'Bias.', api_key: 'sk-student-2', base_url: 'https://evil.example.com' });
  assert.equal(ok.status, 200);
  assert.ok(srv.seen.every((x) => x.url.startsWith('https://llm.example.org/') && x.init.headers.Authorization === 'Bearer sk-student-2'));
}
console.log('server function tests passed');
