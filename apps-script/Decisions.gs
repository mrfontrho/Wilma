/**
 * Decision assistant: for tasks marked "needs a decision", Wilma prepares a brief (options, costs,
 * pros/cons, deadline, what happens if you don't decide, key questions, recommendation) using the
 * original email and attachments. Choosing an option completes the task and creates follow-up tasks.
 */

const DECISION_COLUMNS = ['taskId', 'brief', 'createdAt', 'chosen', 'chosenAt', 'note'];

function decisionsSheet_() { return dataSheet_('Decisions', DECISION_COLUMNS); }

function readDecision_(taskId) {
  const r = rows_(decisionsSheet_()).find(x => x.taskId === taskId);
  if (!r) return null;
  try { r.brief = JSON.parse(r.brief); } catch (e) { r.brief = null; }
  return r;
}

function decisionSchema_() {
  return {
    type: 'object', additionalProperties: false,
    required: ['question', 'deadline', 'deadlineNote', 'options', 'keyQuestions', 'recommendation', 'ifNoDecision', 'missingInfo'],
    properties: {
      question: { type: 'string', description: 'The decision in one plain question.' },
      deadline: { type: 'string', description: 'YYYY-MM-DD if known, else empty.' },
      deadlineNote: { type: 'string', description: 'Where the deadline comes from, or "no firm deadline".' },
      options: {
        type: 'array', description: '2-4 realistic options, including "do nothing / decline" when relevant.',
        items: {
          type: 'object', additionalProperties: false, required: ['label', 'summary', 'cost', 'pros', 'cons', 'followUps'],
          properties: {
            label: { type: 'string', description: 'Short, e.g. "Week 2 (Jul 14–18)".' },
            summary: { type: 'string' },
            cost: { type: 'string', description: 'Money/time cost if known, else empty.' },
            pros: { type: 'array', items: { type: 'string' } },
            cons: { type: 'array', items: { type: 'string' } },
            followUps: {
              type: 'array', description: 'Concrete tasks to create if chosen (reply, pay, book, cancel...).',
              items: { type: 'object', additionalProperties: false, required: ['title', 'due'], properties: { title: { type: 'string' }, due: { type: 'string', description: 'YYYY-MM-DD or empty' } } }
            }
          }
        }
      },
      keyQuestions: { type: 'array', items: { type: 'string' }, description: 'The 1-3 questions that actually decide it.' },
      recommendation: {
        type: 'object', additionalProperties: false, required: ['option', 'reason', 'confidence'],
        properties: { option: { type: 'string', description: 'Label of the recommended option.' }, reason: { type: 'string' }, confidence: { type: 'string', enum: ['low', 'medium', 'high'] } }
      },
      ifNoDecision: { type: 'string', description: 'What happens if they do nothing.' },
      missingInfo: { type: 'array', items: { type: 'string' }, description: 'Facts that would change the answer and are not available. Empty if none.' }
    }
  };
}

function sourceEmailContent_(task) {
  const m = String(task.sourceRef || '').match(/#all\/([A-Za-z0-9]+)/);
  if (!m) return [];
  try {
    const thread = GmailApp.getThreadById(m[1]);
    if (!thread) return [];
    const msgs = thread.getMessages().slice(-3);
    const content = [];
    msgs.forEach(msg => {
      msg.getAttachments({ includeInlineImages: false }).forEach(att => {
        if (att.getContentType() === 'application/pdf' && att.getSize() <= MAX_PDF_BYTES && content.length < 3) {
          content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: Utilities.base64Encode(att.getBytes()) }, title: att.getName() });
        }
      });
    });
    const text = msgs.map(msg => 'From: ' + msg.getFrom() + '\nDate: ' + msg.getDate() + '\nSubject: ' + msg.getSubject() + '\n\n' +
      String(msg.getPlainBody() || '').slice(0, 15000)).join('\n\n---\n\n');
    content.push({ type: 'text', text: 'SOURCE EMAIL THREAD:\n' + text });
    return content;
  } catch (e) { return []; }
}

function buildDecisionBrief_(taskId) {
  const task = readTasks_().find(t => t.id === taskId);
  if (!task) throw new Error('Task not found');
  const content = sourceEmailContent_(task);
  content.push({ type: 'text', text: [
    'Today is ' + today_() + '. Prepare a decision brief for this open decision. Be concrete and balanced; use facts from the source',
    'email/attachments (dates, prices, deadlines). Recommend one option based on the user\'s calendar, priorities and what you know',
    'about them; say what would change your mind. Follow-up tasks should be the actual next steps for each option.',
    '', 'DECISION TASK: ' + JSON.stringify({ title: task.title, details: task.details, due: task.due, source: task.source }),
    'CALENDAR (next 45 days): ' + JSON.stringify(safe_(() => upcomingEvents_(45).map(e => ({ date: e.date, time: e.time, title: e.title })), [])),
    'MEMORY: ' + JSON.stringify(safe_(memoryForPrompt_, [])),
    'OTHER OPEN TASKS: ' + JSON.stringify(readTasks_().filter(t => t.status !== 'done' && t.id !== taskId).slice(0, 60).map(t => t.title + (t.due ? ' (' + t.due + ')' : '')))
  ].join('\n') });
  const brief = callClaude_(systemPrompt_(), content, decisionSchema_(), 8000, 'decision');
  const sh = decisionsSheet_();
  const existing = rows_(sh).find(x => x.taskId === taskId);
  const rec = { _row: existing ? existing._row : undefined, taskId: taskId, brief: JSON.stringify(brief), createdAt: nowIso_(), chosen: '', chosenAt: '', note: '' };
  writeRow_(sh, DECISION_COLUMNS, rec);
  // Adopt a discovered deadline if the task had none
  if (brief.deadline && /^\d{4}-\d{2}-\d{2}$/.test(brief.deadline) && !task.due) {
    task.due = brief.deadline; task.fingerprint = fingerprint_(task.title, task.due); task.updatedAt = nowIso_(); writeTask_(task);
  }
  log_('wilma', 'decision-brief', taskId, task.title);
  return brief;
}

function decide_(taskId, optionIndex, note) {
  const d = readDecision_(taskId);
  if (!d || !d.brief) throw new Error('No brief for this decision yet');
  const opt = d.brief.options[Number(optionIndex)];
  if (!opt) throw new Error('Option not found');
  const task = readTasks_().find(t => t.id === taskId);
  if (!task) throw new Error('Task not found');
  const created = [];
  (opt.followUps || []).forEach(f => {
    const due = /^\d{4}-\d{2}-\d{2}$/.test(f.due || '') ? f.due : fmt_(new Date(Date.now() + 2 * 864e5));
    const t = addTask_({ title: f.title, details: 'Follow-up to decision: ' + task.title + ' → ' + opt.label, due: due,
      category: task.category, priority: 'normal', needsDecision: false, waitingOn: '', source: 'decision', sourceRef: task.sourceRef }, 'wilma');
    if (t) created.push(t.title);
  });
  task.status = 'done'; task.completedAt = nowIso_(); task.focus = false;
  task.details = (task.details ? task.details + '\n' : '') + 'Decided: ' + opt.label + (note ? ' — ' + note : '');
  task.updatedAt = nowIso_();
  writeTask_(task);
  const sh = decisionsSheet_();
  const row = rows_(sh).find(x => x.taskId === taskId);
  sh.getRange(row._row, 4, 1, 3).setValues([rowSafe_([opt.label, nowIso_(), String(note || '').slice(0, 300)])]);
  log_('me', 'decided', taskId, task.title + ' → ' + opt.label);
  return { chosen: opt.label, created: created };
}

/** Daily: prepare briefs for decisions due within 5 days (max 3/day) and notify. */
function decisionsDaily_() {
  const today = today_();
  const soon = fmt_(new Date(Date.now() + 5 * 864e5));
  const have = {};
  rows_(decisionsSheet_()).forEach(r => { have[r.taskId] = true; });
  readTasks_().filter(t => t.status !== 'done' && t.needsDecision && !have[t.id] && t.due && t.due <= soon && !(t.snoozeUntil && t.snoozeUntil > today))
    .slice(0, 3).forEach(t => {
      try {
        const b = buildDecisionBrief_(t.id);
        notify_('🧭 Decision brief ready', t.title + (t.due ? ' · due ' + fmt_(new Date(t.due + 'T12:00:00'), 'EEE MMM d') : '') +
          (b.recommendation && b.recommendation.option ? '\nWilma suggests: ' + b.recommendation.option : ''), { url: './?tab=today', tag: 'decision-' + t.id });
      } catch (e) { log_('wilma', 'error', t.id, 'Decision brief: ' + e.message); }
    });
}
