import { html, mount, $, md, toast, fmtDate, fmtDuration, navigate, confirmDialog } from '../util.js';
import {
  getAttempt, getTask, deleteAttempt, listFlags, flagAttempt, friendlyError,
} from '../db.js';
import { resolveFlag } from '../ai.js';
import { characterName, requiredIndices, pastedLabel } from '../tutor.js';

function headline(status, aiName, who) {
  const you = who || 'You';
  switch (status) {
    case 'conceded': return `${you} convinced ${aiName}.`;
    case 'gave_up': return `${you} stopped before convincing ${aiName}.`;
    case 'max_turns': return `${you} ran out of messages before convincing ${aiName}.`;
    default: return 'Still in progress.';
  }
}

// Points affected by the task's "If a student ignores the AI's question" setting.
function creditNote(credit) {
  if (credit === 0.5) return html`<span class="credit-note">(half credit: made without answering the question)</span>`;
  if (credit === 0) return html`<span class="credit-note">(not counted: made without answering the question)</span>`;
  return '';
}

// ── Flags: students point out AI decisions they think are wrong ──────

const FLAG_TEXT = {
  criterion: { ask: 'I made this point', hint: 'Which message made this point?', agree: 'Agree and add the point' },
  reply: { ask: 'This reply was wrong or unfair', hint: 'What was wrong with it?', agree: 'Agree' },
  feedback: { ask: 'This feedback is wrong', hint: 'What is wrong in it?', agree: 'Agree' },
  general: { ask: 'My result is wrong', hint: 'What do you think is wrong?', agree: 'Agree' },
  engagement: { ask: 'I did respond to the question', hint: 'How did your message answer it?', agree: 'Agree and count the turn' },
};
const FLAG_STATUS = { open: 'Waiting for your teacher', upheld: 'Your teacher agreed', dismissed: 'Your teacher reviewed this' };
const findFlag = (flags, kind, target) => (flags || []).find((f) => f.kind === kind && (f.target ?? null) === (target ?? null));
const noFlags = () => '';

function flagForm(kind, target) {
  const t = FLAG_TEXT[kind];
  return html`
    <details class="flag no-print">
      <summary>${t.ask}</summary>
      <form class="flag-form" data-kind="${kind}" data-target="${target ?? ''}">
        <textarea name="reason" rows="2" minlength="10" maxlength="500" required aria-label="${t.ask}: why?" placeholder="${t.hint} (10 to 500 characters)"></textarea>
        <div class="row"><button class="btn btn-small" type="submit">Send to your teacher</button></div>
      </form>
    </details>`;
}

/**
 * Flag slots for a student's own attempt: the flag's status if they sent one,
 * otherwise a form, when `offer` says this item can be flagged.
 */
export function studentFlags(a) {
  const flags = a.flags || [];
  const can = !a.is_preview && a.is_open !== false && flags.length < 10;
  return (kind, target, { offer = false } = {}) => {
    const f = findFlag(flags, kind, target);
    if (f) {
      return html`<p class="flag-status flag-${f.status}" role="status"><strong>${FLAG_STATUS[f.status]}</strong>: you said "${f.reason}"${f.teacher_note ? html`. Your teacher's note: "${f.teacher_note}"` : ''}</p>`;
    }
    return offer && can ? flagForm(kind, target) : '';
  };
}

/** Flag slots on the teacher's view: the student's reason, with Agree and Dismiss. */
export function teacherFlags(flags) {
  return (kind, target) => {
    const f = findFlag(flags, kind, target);
    if (!f) return '';
    return html`
      <div class="flag-review flag-${f.status}" data-flag-id="${f.id}">
        <p><strong>The student flagged this ("${FLAG_TEXT[kind].ask}"):</strong> ${f.reason}</p>
        ${f.status === 'open' ? html`
          <textarea name="note" rows="2" maxlength="500" aria-label="Note to the student (optional)" placeholder="Note to the student (optional)"></textarea>
          <div class="row no-print">
            <button type="button" class="btn btn-small btn-primary" data-decision="upheld">${FLAG_TEXT[kind].agree}</button>
            <button type="button" class="btn btn-small" data-decision="dismissed">Dismiss</button>
          </div>` : html`<p class="small">${f.status === 'upheld' ? 'You agreed' : 'You dismissed it'}${f.teacher_note ? html`, with the note "${f.teacher_note}"` : ''}.</p>`}
      </div>`;
  };
}

/** Sends flags from the forms inside `container`, then calls onDone. */
export function wireFlagForms(container, { attemptId, token, onDone }) {
  if (container.dataset.flagsWired) return;
  container.dataset.flagsWired = '1';
  container.addEventListener('submit', async (e) => {
    const form = e.target.closest('.flag-form');
    if (!form) return;
    e.preventDefault();
    const reason = form.reason.value.trim();
    if (reason.length < 10) { toast('Write a reason of at least 10 characters.', 'error'); return; }
    const button = form.querySelector('button[type=submit]');
    button.disabled = true;
    try {
      const target = form.dataset.target === '' ? null : Number(form.dataset.target);
      await flagAttempt(attemptId, token, form.dataset.kind, target, reason);
      toast('Sent to your teacher.');
      await onDone();
    } catch (ex) {
      toast(friendlyError(ex), 'error');
      button.disabled = false;
    }
  });
}

function plain(text) {
  return html`${String(text || '').split('\n').map((line, i) => html`${i ? html`<br>` : ''}${line}`)}`;
}

export function transcriptMarkup(messages, { aiName, judgeLog = [], showJudge = false, flag = noFlags }) {
  let studentTurn = 0;
  let aiReply = -1; // 0 is the opening; reply k is checked by the judge at student turn k + 1
  return html`
    <ol class="transcript">
      ${messages.map((m, index) => {
        if (m.role === 'user') {
          studentTurn += 1;
          const j = showJudge ? judgeLog.find((x) => x.turn === studentTurn) : null;
          const pasted = showJudge ? pastedLabel(m) : '';
          const ignored = Boolean(j && j.engaged === false);
          return html`<li class="t-msg t-student"><span class="who">Student</span>${pasted ? html` <span class="tag tag-warn" title="Share of this message that was pasted in">${pasted}</span>` : ''}${ignored ? html` <span class="tag tag-warn">Didn't respond to the AI</span>` : ''}<div class="t-body">${plain(m.content)}</div>
            ${j ? html`<p class="judge-note">${j.newly?.length ? html`<strong>New: ${j.newly.map((i) => `point ${i + 1}`).join(', ')}.</strong> ` : ''}${j.notes || ''}</p>` : ''}
            ${flag('engagement', studentTurn, { offer: Boolean(m.ignored) })}</li>`;
        }
        aiReply += 1;
        const checked = showJudge && aiReply > 0 ? judgeLog.find((x) => x.turn === aiReply + 1) : null;
        return html`<li class="t-msg t-ai"><span class="who">${aiName}</span>${checked && checked.ai_on_topic === false ? html` <span class="tag tag-warn" title="The judge found this reply moved away from the claim">Went off topic</span>` : ''}<div class="t-body">${md(m.content)}</div>
          ${aiReply > 0 ? flag('reply', index, { offer: true }) : ''}</li>`;
      })}
    </ol>`;
}

/**
 * r: { status, score, turns, messages, debrief, started_at, finished_at, model,
 *      criteria (array, or null when hidden), criteria_met, met_count, criteria_count,
 *      judge_log?, point_credit?, original_score?, title, course_title, persona }
 * viewer: 'student' | 'teacher' | 'preview'
 * flag: (kind, target, { offer }) => markup for flags (studentFlags or teacherFlags)
 */
export function resultMarkup(r, { viewer = 'student', studentCode = '', studentEmail = '', actions = '', flag = noFlags } = {}) {
  const aiName = characterName(r.persona);
  const isTeacher = viewer === 'teacher' || viewer === 'preview';
  const done = r.status !== 'in_progress';
  const criteria = r.criteria;
  const met = r.criteria_met || [];
  const req = new Set(criteria ? requiredIndices(criteria) : []);
  const who = viewer === 'teacher' ? (studentCode || 'The student') : '';

  return html`
    <article class="result">
      <header class="result-head">
        <div class="result-title">
          <p class="muted">${r.course_title ? `${r.course_title}: ` : ''}${r.title}</p>
          <h1>${headline(r.status, aiName, who)}</h1>
          <dl class="result-meta">
            ${studentCode && viewer !== 'preview' ? html`<div><dt>Student ID</dt><dd>${studentCode}</dd></div>` : ''}
            ${studentEmail ? html`<div><dt>Email</dt><dd>${studentEmail}</dd></div>` : ''}
            <div><dt>Messages sent</dt><dd>${r.turns}</dd></div>
            ${done && r.finished_at ? html`<div><dt>Finished</dt><dd>${fmtDate(r.finished_at)}</dd></div>` : html`<div><dt>Started</dt><dd>${fmtDate(r.started_at)}</dd></div>`}
            ${done && r.started_at ? html`<div><dt>Time taken</dt><dd>${fmtDuration(r.started_at, r.finished_at) || '–'}</dd></div>` : ''}
            ${r.model ? html`<div><dt>AI model</dt><dd>${r.model}</dd></div>` : ''}
          </dl>
          ${done && r.original_score !== null && r.original_score !== undefined && r.original_score !== r.score
            ? html`<p class="score-changed">Score changed by ${viewer === 'student' ? 'your teacher' : 'teacher'} (was ${r.original_score})</p>` : ''}
        </div>
        ${done ? html`<div class="mark" role="img" aria-label="Score ${r.score} out of 100"><span class="mark-num">${r.score}</span><span class="mark-den">/ 100</span></div>` : ''}
      </header>

      ${actions}

      ${criteria ? html`
        <section class="result-section">
          <h2>Points to make</h2>
          <ul class="checklist">
            ${criteria.map((c, i) => html`
              <li class="${met.includes(i) ? 'is-met' : 'is-missed'}">
                <span class="check-icon" aria-hidden="true">${met.includes(i) ? '✓' : '✗'}</span>
                <span><span class="sr-only">${met.includes(i) ? 'Made: ' : 'Missed: '}</span>${c.text}
                  <span class="tag ${req.has(i) ? '' : 'tag-soft'}">${req.has(i) ? 'Required' : 'Bonus'}</span>
                  ${creditNote((r.point_credit || [])[i])}
                  ${flag('criterion', i, { offer: done && !met.includes(i) })}</span>
              </li>`)}
          </ul>
        </section>` : done ? html`
        <section class="result-section"><h2>Points to make</h2><p class="muted">You made ${r.met_count} of ${r.criteria_count} points. Your teacher has chosen not to show the list.</p>
          ${flag('general', null, { offer: true })}</section>` : ''}

      ${r.debrief ? html`<section class="result-section feedback"><h2>Feedback</h2><div class="prose">${md(r.debrief)}</div>
        ${flag('feedback', null, { offer: done })}</section>` : ''}

      <section class="result-section">
        <details class="transcript-wrap" ${done ? '' : 'open'}>
          <summary><h2>The full conversation</h2></summary>
          ${transcriptMarkup(r.messages || [], { aiName, judgeLog: r.judge_log || [], showJudge: isTeacher, flag })}
        </details>
      </section>
    </article>`;
}

/** Buttons under a student's own result. */
export function studentResultActions(a, token) {
  return html`
    <div class="row result-actions no-print">
      <button class="btn btn-primary" data-action="copy">Copy result link</button>
      <button class="btn" data-action="print">Print or save as PDF</button>
      ${a.allow_retry && !a.is_preview ? html`<a class="btn" href="#/t/${a.task_id}">Try again</a>` : ''}
    </div>
    ${a.is_preview ? '' : html`<p class="hint no-print">Your teacher can already see this result. Keep the link if you want to look at it again.</p>`}`;
}

// ── Teacher opens one student's result ───────────────────────────────

export async function teacherResultView(root, { params: [id] }) {
  const { rowToResult } = await import('./student.js');
  const row = await getAttempt(id);
  if (!row) {
    mount(root, html`<div class="empty"><p>This result doesn't exist any more.</p><a class="btn" href="#/teach">Back to your courses</a></div>`);
    return;
  }
  const [task, flags] = await Promise.all([getTask(row.task_id), listFlags(row.id)]);
  const open = flags.filter((f) => f.status === 'open').length;
  const flag = teacherFlags(flags);
  const general = flags.find((f) => f.kind === 'general');
  mount(root, html`
    <nav class="crumbs" aria-label="Breadcrumb"><a href="#/teach">Courses</a>${task ? html`<a href="#/teach/c/${task.course_id}">${task.courses?.title || 'Course'}</a><a href="#/teach/t/${task.id}">${task.title}</a>` : ''}</nav>
    ${resultMarkup(rowToResult(row, task), {
      viewer: 'teacher',
      studentCode: row.student_code,
      studentEmail: row.student_email,
      flag,
      actions: html`
        <div class="row result-actions no-print">
          <button class="btn" data-action="print">Print or save as PDF</button>
          <a class="btn btn-quiet" href="#/teach/t/${row.task_id}">All results for this task</a>
          <span class="spacer"></span>
          <button class="btn btn-danger-quiet" data-action="delete">Delete this attempt</button>
        </div>
        ${flags.length ? html`
          <div class="notice ${open ? 'notice-warn' : 'notice-info'} no-print">
            <p>${open ? `${row.student_code} flagged ${open} AI ${open === 1 ? 'decision' : 'decisions'} for you to review.` : 'You have reviewed every flag on this attempt.'}
              Each flag is shown next to what it is about. Agreeing with a missed point adds it and recalculates the score; the original score is kept.</p>
            ${general ? flag('general', null) : ''}
          </div>` : ''}`,
    })}`);
  // Flags on the conversation are inside it: open it so they're seen.
  if (flags.some((f) => f.kind === 'reply' || f.kind === 'engagement')) {
    const d = $('.transcript-wrap', root);
    if (d) d.open = true;
  }

  root.addEventListener('click', async (e) => {
    const decision = e.target.closest('[data-decision]');
    if (decision) {
      const box = decision.closest('[data-flag-id]');
      const buttons = box.querySelectorAll('button');
      buttons.forEach((b) => { b.disabled = true; });
      try {
        const r = await resolveFlag(box.dataset.flagId, decision.dataset.decision, box.querySelector('[name=note]')?.value || '');
        toast(r.changed ? `Point added. The score is now ${r.changed.score}.` : decision.dataset.decision === 'upheld' ? 'Marked as agreed.' : 'Flag dismissed.');
        navigate(`/teach/r/${row.id}`);
      } catch (ex) {
        toast(ex.message, 'error');
        buttons.forEach((b) => { b.disabled = false; });
      }
      return;
    }
    const action = e.target.closest('[data-action]')?.dataset.action;
    if (action === 'print') {
      const d = $('.transcript-wrap', root);
      if (d) d.open = true;
      window.print();
    }
    if (action === 'delete') {
      const ok = await confirmDialog(`Delete ${row.student_code}'s attempt? Their result is removed, and they can start the task again. This can't be undone.`, { confirmLabel: 'Delete attempt', danger: true });
      if (!ok) return;
      try {
        await deleteAttempt(row.id);
        toast('Attempt deleted.');
        navigate(`/teach/t/${row.task_id}`);
      } catch (ex) {
        toast(friendlyError(ex), 'error');
      }
    }
  });
}
