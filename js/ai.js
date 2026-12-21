// Calls to the refute-ai server function. The AI key lives on the server;
// the browser only sends the student's message (or the teacher's settings).

import { CONFIG, functionUrl } from './site.js';
import { auth } from './db.js';
import { state } from './state.js';

export class AiError extends Error {
  constructor(message, kind = 'other', status = 0) {
    super(message);
    this.kind = kind; // quota | auth | own_key | need_key | config | model | closed | finished | conflict | network | other
    this.status = status;
  }
}

// The built-in providers. A teacher can also add any OpenAI-compatible one ('custom').
export const PROVIDERS = {
  gemini: { label: 'Google Gemini', keyUrl: 'https://aistudio.google.com/apikey', keyHint: 'starts with AIza' },
  groq: { label: 'Groq', keyUrl: 'https://console.groq.com/keys', keyHint: 'starts with gsk_' },
};

/** Label, key link and hint for any provider, including the teacher's custom one. */
export function providerInfo(provider, site = state.site) {
  if (provider === 'custom') {
    return { label: site.ai_provider_label || 'your AI provider', keyUrl: site.ai_key_url || '', keyHint: '' };
  }
  return PROVIDERS[provider] || null;
}

/** Example base URLs for the custom provider: to copy, not a fixed list. */
export const CUSTOM_EXAMPLES = [
  ['OpenAI', 'https://api.openai.com/v1'],
  ['OpenRouter', 'https://openrouter.ai/api/v1'],
  ['Mistral', 'https://api.mistral.ai/v1'],
  ['DeepSeek', 'https://api.deepseek.com/v1'],
  ['Together', 'https://api.together.xyz/v1'],
  ['Azure OpenAI', 'https://YOUR-RESOURCE.openai.azure.com/openai/v1'],
];

async function call(action, payload = {}, { asTeacher = false } = {}) {
  const token = asTeacher ? await auth.accessToken() : null;
  if (asTeacher && !token) throw new AiError('Sign in again to change these settings.', 'auth');
  let res;
  try {
    res = await fetch(functionUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: CONFIG.supabaseKey,
        Authorization: `Bearer ${token || CONFIG.supabaseKey}`,
      },
      body: JSON.stringify({ action, ...payload }),
    });
  } catch {
    throw new AiError("Couldn't reach the server. Check your internet connection and press Retry.", 'network');
  }
  let data = null;
  try { data = await res.json(); } catch { /* not JSON */ }
  if (!res.ok || !data || data.error) {
    if (res.status === 404 && !data?.error) {
      throw new AiError("The AI function isn't deployed yet. See \"Deploy the AI function\" in the README.", 'config', 404);
    }
    if ((res.status === 401 || res.status === 403) && !data?.error) {
      throw new AiError('The AI function refused the request. Make sure JWT verification is switched off for it (see the README).', 'config', res.status);
    }
    throw new AiError(data?.error || `The server returned an error (${res.status}).`, data?.kind || 'other', res.status);
  }
  return data;
}

// A student's own key (optional, or required by the teacher). It stays in the
// student's browser and is sent with each message; the server never stores it.
const OWN_KEY = 'refute.ownkey.v1';
export function ownKey(provider) {
  try {
    const v = JSON.parse(localStorage.getItem(OWN_KEY) || 'null');
    return v && v.provider === provider ? String(v.key || '') : '';
  } catch { return ''; }
}
/** The saved key with its provider and model (when the student chose them). */
export function ownChoice() {
  try {
    const v = JSON.parse(localStorage.getItem(OWN_KEY) || 'null');
    return v && v.key && (PROVIDERS[v.provider] || v.provider === 'custom') ? { provider: v.provider, key: String(v.key), model: String(v.model || '') } : null;
  } catch { return null; }
}
export function setOwnKey(provider, key, model = '') {
  try {
    if (key) localStorage.setItem(OWN_KEY, JSON.stringify({ provider, key, model }));
    else localStorage.removeItem(OWN_KEY);
  } catch { /* private window */ }
}

// Students. `own` is {} or { api_key } or { api_key, provider, model }.
// `input` is how the message was entered: { pastes, pasted_chars, typed_chars }.
export const sendTurn = (attemptId, token, message, own = {}, input = null) => call('turn', { attempt_id: attemptId, token, message, ...own, ...(input ? { input } : {}) }).then((d) => d.attempt);
export const giveUp = (attemptId, token, own = {}) => call('give_up', { attempt_id: attemptId, token, ...own }).then((d) => d.attempt);
export const studentModels = (attemptId, token, provider, apiKey) => call('student_models', { attempt_id: attemptId, token, provider, api_key: apiKey });

// Teacher
export const aiStatus = () => call('ai_status', {}, { asTeacher: true });
// `custom` (only for provider 'custom'): { provider_label, base_url, extra_headers, key_url, no_key }
export const listModels = (provider, apiKey, custom = {}) => call('list_models', { provider, api_key: apiKey, ...custom }, { asTeacher: true });
export const saveAi = ({ provider, model, apiKey, custom = {} }) => call('save_ai', { provider, model, api_key: apiKey, ...custom }, { asTeacher: true });
export const testAi = () => call('test_ai', {}, { asTeacher: true });
export const setStudentKeys = (options) => call('student_keys', options, { asTeacher: true });
/** decision: 'upheld' (agree) or 'dismissed'. */
export const resolveFlag = (flagId, decision, note = '') => call('resolve_flag', { flag_id: flagId, decision, note }, { asTeacher: true });
