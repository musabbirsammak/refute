import { html, mount, $, toast, fmtDate } from '../util.js';
import { updateSite, friendlyError } from '../db.js';
import { state } from '../state.js';
import { refreshSite } from '../session.js';
import {
  PROVIDERS, CUSTOM_EXAMPLES, aiStatus, listModels, saveAi, testAi, setStudentKeys,
} from '../ai.js';

export async function settingsView(root) {
  const s = state.site;
  mount(root, html`
    <header class="page-head"><h1>Settings</h1></header>
    <section class="settings-grid">
      <div>
        <h2>AI for your students</h2>
        <p class="muted">The AI provider, model and key for your students and your previews. Your key stays on the server: no student's browser ever receives it. Below, choose whether students use your model or bring their own key.</p>
        <div id="ai"></div>
      </div>
      <div>
        <h2>Your details</h2>
        <form id="site" class="form">
          <label>Your name <input name="name" value="${s.teacher_name}" required>
            <span class="hint">Students see this on every task page.</span></label>
          <label>Institution <span class="opt">optional</span> <input name="institution" value="${s.institution}"></label>
          <p class="small muted">Signed in as ${state.session?.user?.email}</p>
          <button class="btn" type="submit">Save details</button>
        </form>
      </div>
    </section>`);

  $('#site', root).addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      await updateSite(f.name.value.trim(), f.institution.value.trim());
      await refreshSite();
      toast('Details saved.');
    } catch (ex) {
      toast(friendlyError(ex), 'error');
    }
  });

  renderAiPanel($('#ai', root));
}

/** "Name: value" lines into { name: value }. Throws with a plain message. */
export function parseHeaders(text) {
  const out = {};
  for (const line of String(text || '').split('\n').map((l) => l.trim()).filter(Boolean)) {
    const at = line.indexOf(':');
    if (at < 1) throw new Error(`Write each extra header as "Name: value". This line isn't: ${line.slice(0, 60)}`);
    out[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  if (Object.keys(out).length > 5) throw new Error('Add at most 5 extra headers.');
  return out;
}

const CHOICES = {
  groq: { label: 'Groq', hint: 'Fast open models. Free key, no card.' },
  gemini: { label: 'Google Gemini', hint: 'Strong reasoning. Free key with a Google account (18+).' },
  custom: { label: 'Another provider', hint: 'Any OpenAI-compatible API: OpenAI, OpenRouter, Mistral, your university\'s or your own server.' },
};

function renderAiPanel(container) {
  let status = null;       // from aiStatus()
  let provider = 'groq';
  let models = [];
  let model = '';
  let modelsFailed = false; // custom: the list couldn't be loaded, so the teacher types the model
  let busy = '';
  let message = null;      // { kind, text }
  // The custom provider's fields, kept between redraws.
  let custom = { provider_label: '', base_url: '', headers: '', key_url: '', no_key: false, clear_headers: false };

  const keyInput = () => $('input[name=apikey]', container);
  const typedKey = () => (keyInput()?.value || '').trim();
  const savedKeyApplies = () => status?.configured && status.provider === provider
    && (provider !== 'custom' || status.base_url === custom.base_url.trim().replace(/\/+$/, ''));
  const label = (st) => (st?.provider === 'custom' ? st.provider_label : PROVIDERS[st?.provider]?.label || st?.provider || '');
  const customPayload = () => (provider === 'custom' ? {
    provider_label: custom.provider_label.trim(),
    base_url: custom.base_url.trim(),
    // Empty keeps the saved headers (their values are never shown), unless the teacher removes them.
    extra_headers: custom.headers.trim() || custom.clear_headers ? parseHeaders(custom.headers) : undefined,
    key_url: custom.key_url.trim(),
    no_key: custom.no_key,
  } : {});

  function keyField() {
    if (provider === 'custom') {
      return html`
        <label>API key <span class="opt">optional</span>
          <span class="row">
            <input type="password" name="apikey" autocomplete="off" spellcheck="false" ${custom.no_key ? 'disabled' : ''}
              placeholder="${savedKeyApplies() && status.has_key ? `Saved key ending in ${status.key_hint}: leave empty to keep it` : 'Paste the key for this provider'}">
            <button type="button" class="btn btn-quiet" data-action="reveal">Show</button>
          </span>
          <span class="hint">Stored on the server only, like a Gemini or Groq key.</span>
        </label>
        <label class="check"><input type="checkbox" name="no_key" ${custom.no_key ? 'checked' : ''}> This server needs no key</label>`;
    }
    const p = PROVIDERS[provider];
    return html`
      <label>${p.label} API key
        <span class="row">
          <input type="password" name="apikey" autocomplete="off" spellcheck="false"
            placeholder="${savedKeyApplies() ? `Saved key ending in ${status.key_hint}: leave empty to keep it` : `Paste your key (${p.keyHint})`}">
          <button type="button" class="btn btn-quiet" data-action="reveal">Show</button>
        </span>
        <span class="hint">No key yet? <a href="${p.keyUrl}" target="_blank" rel="noopener">Get a free ${p.label} key</a>.</span>
      </label>`;
  }

  function modelField() {
    const typeIt = provider === 'custom' && !models.length;
    return html`
      <label>Model
        <span class="row">
          ${typeIt ? html`<input name="model_text" autocomplete="off" spellcheck="false" value="${model}" placeholder="Type the model name, or press Load models">`
            : html`<select name="model" ${models.length ? '' : 'disabled'}>
              ${models.length
                ? models.map((m) => html`<option value="${m}" ${m === model ? 'selected' : ''}>${m}</option>`)
                : html`<option>${savedKeyApplies() ? status.model : 'Load the model list first'}</option>`}
            </select>`}
          <button type="button" class="btn btn-quiet" data-action="models" ${busy ? 'disabled' : ''}>${busy === 'models' ? 'Loading…' : (models.length ? 'Refresh' : 'Load models')}</button>
        </span>
        ${typeIt && modelsFailed ? html`<span class="hint">The model list couldn't be loaded. Type the model's name as your provider writes it, for example <code>meta-llama/llama-3.3-70b-instruct:free</code>.</span>` : ''}
      </label>`;
  }

  function customFields() {
    if (provider !== 'custom') return '';
    return html`
      <label>Name <input name="provider_label" maxlength="40" value="${custom.provider_label}" placeholder="OpenRouter">
        <span class="hint">Shown to you and your students.</span></label>
      <label>Base URL <input name="base_url" type="url" spellcheck="false" value="${custom.base_url}" placeholder="https://openrouter.ai/api/v1">
        <span class="hint">Must start with https://. Refute adds /chat/completions and /models. For example:
          ${CUSTOM_EXAMPLES.map(([n, u], i) => html`${i ? ', ' : ''}${n} <code>${u}</code>`)}.
          A server on your own computer (such as Ollama) only works if it has a public https address.</span></label>`;
  }

  function customExtras() {
    if (provider !== 'custom') return '';
    return html`
      <label>Extra headers <span class="opt">optional</span>
        <textarea name="headers" rows="2" spellcheck="false" placeholder="HTTP-Referer: https://your-site.example">${custom.headers}</textarea>
        <span class="hint">Some providers ask for these. One "Name: value" per line, up to 5.${status?.provider === 'custom' && status.header_names?.length ? ` Saved: ${status.header_names.join(', ')}. Leave this empty to keep them; anything you type replaces them.` : ''}</span></label>
      ${status?.provider === 'custom' && status.header_names?.length ? html`<label class="check"><input type="checkbox" name="clear_headers" ${custom.clear_headers ? 'checked' : ''}> Remove the saved headers</label>` : ''}
      <label>Where students get a key <span class="opt">optional</span>
        <input name="key_url" type="url" value="${custom.key_url}" placeholder="https://openrouter.ai/keys">
        <span class="hint">Shown to students when they need their own key.</span></label>`;
  }

  function draw() {
    const canSave = provider === 'custom' ? Boolean(model.trim()) : models.length > 0;
    mount(container, html`
      <div class="ai-panel">
        <div class="ai-status ${status?.configured ? 'is-ready' : ''}">
          ${status === null ? html`<p class="muted">Checking your AI settings…</p>`
            : status.configured ? html`
              <p><strong>Ready.</strong> ${status.student_choice ? html`Students use <strong>their own keys and models</strong> (Gemini or Groq${status.student_custom ? html`, or ${label(status)}` : ''}). Your ${label(status)} ${status.has_key ? html`key ending in <code>${status.key_hint}</code>, ` : ''}with <code>${status.model}</code>, is used only for your previews.</p>` : html`Students use ${label(status)}, model <code>${status.model}</code>, ${status.require_student_keys ? html`with <strong>their own keys</strong>. Your key${status.has_key ? html` (ending in <code>${status.key_hint}</code>)` : ''} is used only for your previews.` : status.has_key ? html`with your key ending in <code>${status.key_hint}</code>. Students may use their own key instead.` : html`with no key.`}</p>`}
              ${status.provider === 'custom' ? html`<p class="small muted">Address: <code>${status.base_url}</code></p>` : ''}
              ${status.updated_at ? html`<p class="small muted">Last changed ${fmtDate(status.updated_at)}</p>` : ''}`
              : html`<p><strong>Not set up yet.</strong> Students can't start a debate until you save a key and model below.</p>`}
        </div>

        <fieldset class="engine-choices">
          <legend>Provider</legend>
          ${Object.entries(CHOICES).map(([k, v]) => html`
            <label class="engine-choice ${provider === k ? 'is-selected' : ''}">
              <input type="radio" name="provider" value="${k}" ${provider === k ? 'checked' : ''}>
              <span><strong>${v.label}</strong><span class="hint">${v.hint}</span></span>
            </label>`)}
        </fieldset>

        <div class="engine-config">
          ${customFields()}
          ${keyField()}
          ${modelField()}
          ${customExtras()}
        </div>

        ${message ? html`<p class="status status-${message.kind}" role="status">${message.text}</p>` : ''}
        <div class="row">
          <button type="button" class="btn btn-primary" data-action="save" ${busy || !canSave ? 'disabled' : ''}>${busy === 'save' ? 'Checking and saving…' : 'Save AI settings'}</button>
          ${status?.configured ? html`<button type="button" class="btn btn-quiet" data-action="test" ${busy ? 'disabled' : ''}>${busy === 'test' ? 'Testing…' : 'Test saved settings'}</button>` : ''}
        </div>
        ${status?.configured ? html`
          <fieldset class="ai-mode">
            <legend>Which AI students use</legend>
            <label class="check">
              <input type="radio" name="student_mode" value="mine" ${status.student_choice ? '' : 'checked'} ${busy ? 'disabled' : ''}>
              <span>My model for everyone <span class="hint">Every student uses ${label(status)} <code>${status.model}</code>, so results are comparable.</span></span>
            </label>
            ${status.student_choice ? '' : html`
              <label class="check sub">
                <input type="checkbox" name="student_keys" ${status.require_student_keys ? 'checked' : ''} ${busy ? 'disabled' : ''}>
                <span>Students must use their own ${label(status)} key <span class="hint">Each student pastes ${status.provider === 'custom' ? 'a key for this provider' : 'a free key'} on the debate page. Your key is then used only for your previews, so your limits aren't shared.</span></span>
              </label>`}
            <label class="check">
              <input type="radio" name="student_mode" value="choice" ${status.student_choice ? 'checked' : ''} ${busy ? 'disabled' : ''}>
              <span>Students choose <span class="hint">Each student uses their own free key with Gemini or Groq and picks a model. Your key is used only for your previews. The model each student used is shown in the results.</span></span>
            </label>
            ${status.student_choice && status.provider === 'custom' ? html`
              <label class="check sub">
                <input type="checkbox" name="student_custom" ${status.student_custom ? 'checked' : ''} ${busy ? 'disabled' : ''}>
                <span>Allow students to use ${label(status)} with their own key <span class="hint">They can't change its address: they only paste a key.</span></span>
              </label>` : ''}
          </fieldset>` : ''}
        <p class="hint">Unless students use their own keys, they all share this key's limits. Free keys allow a limited number of requests per minute and per day, and each student message uses two. For a whole class at once, check your provider's limits or use a paid key. You can switch any task's link off at any time.</p>
      </div>`);
  }

  async function loadStatus() {
    try {
      status = await aiStatus();
      if (status.configured) {
        provider = status.provider;
        model = status.model;
        if (provider === 'custom') {
          custom = { provider_label: status.provider_label || '', base_url: status.base_url || '', headers: '', key_url: status.key_url || '', no_key: !status.has_key };
        }
      }
    } catch (e) {
      status = { configured: false };
      message = { kind: 'error', text: e.message };
    }
    draw();
  }

  container.addEventListener('input', (e) => {
    const n = e.target.name;
    if (['provider_label', 'base_url', 'headers', 'key_url'].includes(n)) custom[n] = e.target.value;
    if (n === 'model_text') {
      const was = Boolean(model.trim());
      model = e.target.value;
      if (was !== Boolean(model.trim())) $('[data-action=save]', container).disabled = Boolean(busy) || !model.trim();
    }
  });

  container.addEventListener('change', (e) => {
    if (e.target.name === 'provider') {
      const key = typedKey();
      provider = e.target.value;
      models = [];
      modelsFailed = false;
      model = savedKeyApplies() ? status.model : '';
      message = null;
      draw();
      if (key) keyInput().value = '';
    }
    if (e.target.name === 'no_key') {
      custom.no_key = e.target.checked;
      const key = typedKey();
      draw();
      if (key && !custom.no_key) keyInput().value = key;
    }
    if (e.target.name === 'model') model = e.target.value;
    if (e.target.name === 'clear_headers') custom.clear_headers = e.target.checked;
    if (['student_keys', 'student_mode', 'student_custom'].includes(e.target.name)) {
      const options = e.target.name === 'student_keys' ? { required: e.target.checked }
        : e.target.name === 'student_custom' ? { custom: e.target.checked }
          : { choice: e.target.value === 'choice' };
      busy = 'keys';
      draw();
      setStudentKeys(options)
        .then(async (r) => {
          status = r;
          await refreshSite();
          toast(e.target.name === 'student_custom' ? (r.student_custom ? `Students may now use ${label(r)} with their own key.` : `Students can no longer choose ${label(r)}.`)
            : r.student_choice ? 'Students now choose their own AI and key.'
              : r.require_student_keys ? 'Students now use your model with their own keys.'
                : 'Students now use your model and key (or their own key, if they add one).');
        })
        .catch((ex) => { message = { kind: 'error', text: ex.message }; })
        .finally(() => { busy = ''; draw(); });
    }
  });

  container.addEventListener('click', async (e) => {
    const action = e.target.closest('[data-action]')?.dataset.action;
    if (!action) return;
    if (action === 'reveal') {
      const input = keyInput();
      input.type = input.type === 'password' ? 'text' : 'password';
      e.target.textContent = input.type === 'password' ? 'Show' : 'Hide';
      return;
    }
    const key = typedKey();
    let extra;
    try {
      extra = customPayload();
    } catch (ex) {
      message = { kind: 'error', text: ex.message };
      draw();
      if (key) keyInput().value = key;
      return;
    }
    busy = action;
    message = action === 'save' ? { kind: 'info', text: 'Checking that the key and model work…' } : null;
    draw();
    if (key && keyInput()) keyInput().value = key;
    try {
      if (action === 'models') {
        const r = await listModels(provider, key, extra);
        models = r.models;
        modelsFailed = false;
        model = models.includes(model) ? model : r.suggested;
        message = { kind: 'ok', text: models.length ? `Connected. ${models.length} models available.` : 'Connected, but the provider listed no models. Type the model name.' };
      } else if (action === 'save') {
        status = await saveAi({ provider, model: model.trim(), apiKey: key, custom: extra });
        await refreshSite();
        message = { kind: 'ok', text: 'Saved. Students now use this model.' };
        toast('AI settings saved.');
      } else if (action === 'test') {
        await testAi();
        message = { kind: 'ok', text: 'The saved settings work.' };
      }
    } catch (ex) {
      if (action === 'models' && provider === 'custom') modelsFailed = true;
      message = { kind: 'error', text: ex.message };
    }
    busy = '';
    draw();
    if (key && action !== 'save' && keyInput()) keyInput().value = key;
  });

  draw();
  loadStatus();
}
