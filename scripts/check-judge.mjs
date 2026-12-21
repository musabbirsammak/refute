// Checks the judge prompt against a real AI, using the debates in
// tests/fixtures/judge-fixtures.json. The unit tests use a scripted judge,
// so they can't tell whether a real model reads the prompt as intended:
// run this after changing the judge prompt.
//
//   GROQ_API_KEY=gsk_... npm run check:judge
//   GEMINI_API_KEY=AIza... REFUTE_MODEL=gemini-2.5-flash npm run check:judge
//
// It sends one judge request per student message (a few dozen in all).
import { copyFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { TEMPLATES } from '../js/templates.js';

const root = new URL('../', import.meta.url).pathname;
const tmp = join(mkdtempSync(join(tmpdir(), 'refute-judge-')), 'refute-ai.mjs');
copyFileSync(join(root, 'supabase/functions/refute-ai/index.ts'), tmp);
const F = await import(pathToFileURL(tmp).href);

const provider = process.env.GROQ_API_KEY ? 'groq' : process.env.GEMINI_API_KEY ? 'gemini' : '';
if (!provider) {
  console.error('Set GROQ_API_KEY or GEMINI_API_KEY (and optionally REFUTE_MODEL) to run this check.');
  process.exit(2);
}
const ai = {
  provider,
  api_key: process.env.GROQ_API_KEY || process.env.GEMINI_API_KEY,
  model: process.env.REFUTE_MODEL || (provider === 'groq' ? 'llama-3.3-70b-versatile' : 'gemini-2.5-flash'),
};
const { chat } = F.makeProviders(fetch);
const { fixtures } = JSON.parse(readFileSync(join(root, 'tests/fixtures/judge-fixtures.json'), 'utf8'));

let failures = 0;
for (const fx of fixtures) {
  const template = TEMPLATES.find((t) => t.key === fx.template);
  const task = { ...template.task, criteria: F.cleanCriteria(template.task.criteria) };
  console.log(`\n${fx.name}`);
  let studentTurn = 0;
  for (let i = 0; i < fx.messages.length; i++) {
    if (fx.messages[i].role !== 'user') continue;
    const { system, user } = F.judgePrompt(task, fx.messages.slice(0, i + 1));
    const judge = F.parseJudge(await chat(ai, { system, messages: [{ role: 'user', content: user }], json: true, temperature: 0 }), task.criteria.length);
    const checks = Object.entries(fx.expected).map(([field, values]) => {
      const want = values[studentTurn];
      const got = judge[field];
      if (got !== want) failures += 1;
      return `${field} ${got}${got === want ? '' : ` (expected ${want})`}`;
    });
    console.log(`  turn ${studentTurn + 1}: ${checks.join(', ')}${judge.ok ? '' : ' [the reply could not be read]'}`);
    studentTurn += 1;
  }
}
console.log(failures ? `\n${failures} judge decision(s) differ from the fixtures.` : '\nThe judge agrees with every fixture.');
process.exit(failures ? 1 : 0);
