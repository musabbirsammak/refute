// Labels and small helpers for the interface. The debate itself (prompts,
// judging, scoring) runs on the server: supabase/functions/refute-ai.
// cleanCriteria, requiredIndices and characterName mirror the server's
// versions so the interface shows points the same way.

export const STUBBORNNESS = {
  gentle: { label: 'Gentle', hint: 'Warmly accepts good partial points. Good for first-year students.' },
  firm: { label: 'Firm', hint: 'Pushes back on every point with a counter-argument.' },
  tough: { label: 'Tough', hint: 'Demands precise reasoning and challenges loose terms.' },
};

export const LANGUAGES = {
  en: { label: 'English' },
  bn: { label: 'বাংলা (Bangla)' },
  match: { label: 'Match the student' },
};

// The task setting "If a student ignores the AI's question".
export const FLOW_RULES = {
  warn: { label: 'Warn only', hint: 'Points count in full. The AI asks its question again and the student sees a notice.' },
  half: { label: 'Half credit', hint: 'Points first made in a turn that ignores the AI count at half weight.' },
  none: { label: 'No credit', hint: "Such points don't count until the student makes them again while responding to the AI." },
  off: { label: "Don't check", hint: 'No notice and no effect on the score (tasks made before this setting).' },
};

/** The notice a student sees under a message that ignored the AI. */
export function ignoredNotice(rule, aiName) {
  const start = `Your message didn't respond to what ${aiName} asked.`;
  if (rule === 'half') return `${start} Points made this way count for less. Answer the question first.`;
  if (rule === 'none') return `${start} Points made this way don't count until you make them again while answering. Answer the question first.`;
  return `${start} Answer the question first.`;
}

/** How many AI replies went off topic, from the judge's log. */
export const offTopicReplies = (judgeLog) => (judgeLog || []).filter((e) => e.ai_on_topic === false).length;
/** How many AI replies the judge checked (the reply before each student message after the first). */
export const checkedReplies = (judgeLog) => (judgeLog || []).filter((e) => typeof e.ai_on_topic === 'boolean' && e.turn > 1).length;

/** How many of a student's turns ignored the AI, from the judge's log. */
export const ignoringTurns = (judgeLog) => (judgeLog || []).filter((e) => e.engaged === false).length;

export const STATUS_TEXT = {
  in_progress: 'In progress',
  conceded: 'Convinced the AI',
  gave_up: 'Gave up',
  max_turns: 'Ran out of messages',
};

export function characterName(persona) {
  const name = String(persona || '').split(/[,(–—]/)[0].trim();
  return name && name.length <= 40 ? name : 'The AI';
}

export function cleanCriteria(criteria) {
  return (Array.isArray(criteria) ? criteria : [])
    .map((c) => ({
      text: String(c?.text || '').trim(),
      required: c?.required !== false,
      weight: Math.max(1, Math.round(Number(c?.weight) || 10)),
    }))
    .filter((c) => c.text);
}

export function requiredIndices(criteria) {
  const req = criteria.map((c, i) => (c.required ? i : -1)).filter((i) => i >= 0);
  return req.length ? req : criteria.map((_, i) => i);
}

/**
 * The share of a student's characters that were pasted, as a whole percentage,
 * over the messages that recorded how they were entered. null when no message
 * recorded it (attempts from before this was tracked).
 */
export function pastedShare(messages) {
  let pasted = 0;
  let total = 0;
  for (const m of messages || []) {
    if (m.role !== 'user' || !m.input) continue;
    pasted += m.input.pasted_chars || 0;
    total += String(m.content || '').length;
  }
  return total ? Math.round((pasted / total) * 100) : null;
}

/** "Pasted 96%" for one message, or '' when nothing was pasted into it. */
export function pastedLabel(m) {
  if (!m?.input?.pastes) return '';
  const len = String(m.content || '').length || 1;
  return `Pasted ${Math.min(100, Math.round(((m.input.pasted_chars || 0) / len) * 100))}%`;
}
