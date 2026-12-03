/**
 * Wilma — Williams Instant List & Master Assistant.
 * Google Apps Script backend for the Williams household's AI chief of staff.
 *
 * What it does:
 *   1. processInbox()   — every 30 min: reads new emails in the dedicated household Gmail,
 *                         asks Claude to pull out tasks, decisions and events, adds tasks to the
 *                         shared Sheet and events to the household Google Calendar (which Skylight syncs).
 *   2. scanCalendar()   — daily: looks at upcoming calendar events and creates prep tasks
 *                         (permission slips, packing, RSVPs, gifts...).
 *   3. weeklyReport()   — weekly: emails a "week ahead" briefing to everyone in REPORT_RECIPIENTS.
 *   4. doGet / doPost   — a small JSON API used by the GitHub Pages task board.
 *
 * All configuration lives in Script Properties (Project Settings → Script Properties):
 *   ANTHROPIC_API_KEY   (required) Claude API key
 *   ACCESS_CODE         (required) shared household passcode the web board must send
 *   CALENDAR_ID         (required) ID of the household Google Calendar that Skylight syncs
 *   REPORT_RECIPIENTS   (required) comma-separated emails for the weekly report
 *   HOUSEHOLD_CONTEXT   (optional) free text: family members, schools, grades, teachers, activities
 *   AUTO_ADD_EVENTS     (optional) "true" (default) to write found events to the calendar, "false" to only suggest
 *   EXTRA_CALENDAR_IDS  (optional) comma-separated extra calendars to read (not write) e.g. work calendars
 *   CLAUDE_MODEL        (optional) defaults to claude-opus-5-5
 *   SHEET_ID            (set automatically by setup())
 */

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const PROCESSED_LABEL = 'wilma/processed';
const TASK_COLUMNS = [
  'id', 'title', 'details', 'due', 'category', 'priority', 'status', 'owner',
  'needsDecision', 'source', 'sourceRef', 'createdAt', 'updatedAt',
  'completedBy', 'completedAt', 'fingerprint'
];
const LOG_COLUMNS = ['time', 'actor', 'action', 'taskId', 'note'];
const MAX_EMAIL_CHARS = 30000;          // long newsletters are trimmed to keep cost predictable
const MAX_PDF_BYTES = 8 * 1024 * 1024;  // PDF flyers/attachments up to 8 MB are sent to Claude

function prop_(key, fallback) {
  const v = PropertiesService.getScriptProperties().getProperty(key);
  return (v === null || v === '') ? fallback : v;
}
function tz_() { return Session.getScriptTimeZone(); }
function today_() { return Utilities.formatDate(new Date(), tz_(), 'yyyy-MM-dd'); }
function nowIso_() { return new Date().toISOString(); }

// ---------------------------------------------------------------------------
// One-time setup: run this from the Apps Script editor once.
// ---------------------------------------------------------------------------

function setup() {
  const props = PropertiesService.getScriptProperties();

  // Spreadsheet that holds the shared task list
  let sheetId = props.getProperty('SHEET_ID');
  if (!sheetId) {
    const ss = SpreadsheetApp.create('Wilma — Williams Household Data');
    sheetId = ss.getId();
    props.setProperty('SHEET_ID', sheetId);
  }
  const ss = SpreadsheetApp.openById(sheetId);
  ensureSheet_(ss, 'Tasks', TASK_COLUMNS);
  ensureSheet_(ss, 'Log', LOG_COLUMNS);
  const def = ss.getSheetByName('Sheet1');
  if (def && ss.getSheets().length > 1) ss.deleteSheet(def);

  // Gmail label used to mark emails already read by the agent
  if (!GmailApp.getUserLabelByName(PROCESSED_LABEL)) GmailApp.createLabel(PROCESSED_LABEL);

  // Scheduled jobs (remove old copies first so setup can be re-run safely)
  ScriptApp.getProjectTriggers().forEach(t => {
    if (['processInbox', 'scanCalendar', 'weeklyReport'].indexOf(t.getHandlerFunction()) >= 0) {
      ScriptApp.deleteTrigger(t);
    }
  });
  ScriptApp.newTrigger('processInbox').timeBased().everyMinutes(30).create();
  ScriptApp.newTrigger('scanCalendar').timeBased().everyDays(1).atHour(6).create();
  ScriptApp.newTrigger('weeklyReport').timeBased()
    .onWeekDay(ScriptApp.WeekDay.SUNDAY).atHour(16).create();

  Logger.log('Setup complete. Data sheet: ' + ss.getUrl());
}

function ensureSheet_(ss, name, cols) {
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.appendRow(cols);
    sh.setFrozenRows(1);
  }
  return sh;
}

// ---------------------------------------------------------------------------
// Task storage (Google Sheet)
// ---------------------------------------------------------------------------

function tasksSheet_() {
  return SpreadsheetApp.openById(prop_('SHEET_ID')).getSheetByName('Tasks');
}

function readTasks_() {
  const sh = tasksSheet_();
  const values = sh.getDataRange().getValues();
  const header = values.shift();
  return values.map((row, i) => {
    const t = { _row: i + 2 };
    header.forEach((h, j) => {
      let v = row[j];
      if (v instanceof Date) v = Utilities.formatDate(v, tz_(), 'yyyy-MM-dd');
      t[h] = v;
    });
    t.needsDecision = t.needsDecision === true || t.needsDecision === 'TRUE' || t.needsDecision === 'true';
    return t;
  });
}

function writeTask_(task) {
  const sh = tasksSheet_();
  const row = TASK_COLUMNS.map(c => task[c] === undefined ? '' : task[c]);
  if (task._row) {
    sh.getRange(task._row, 1, 1, row.length).setValues([row]);
  } else {
    sh.appendRow(row);
  }
}

function log_(actor, action, taskId, note) {
  SpreadsheetApp.openById(prop_('SHEET_ID')).getSheetByName('Log')
    .appendRow([nowIso_(), actor || '', action, taskId || '', note || '']);
}

function fingerprint_(title, due) {
  const norm = String(title).toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
  return norm.split(' ').slice(0, 8).join(' ') + '|' + (due || '');
}

/** Adds a task unless an open/claimed task with the same fingerprint already exists. */
function addTask_(t, actor) {
  const existing = readTasks_();
  const fp = fingerprint_(t.title, t.due);
  const dup = existing.find(x => x.fingerprint === fp && x.status !== 'done');
  if (dup) return null;
  const task = {
    id: Utilities.getUuid().slice(0, 8),
    title: t.title,
    details: t.details || '',
    due: t.due || '',
    category: t.category || 'other',
    priority: t.priority || 'normal',
    status: 'open',
    owner: '',
    needsDecision: !!t.needsDecision,
    source: t.source || 'manual',
    sourceRef: t.sourceRef || '',
    createdAt: nowIso_(),
    updatedAt: nowIso_(),
    completedBy: '',
    completedAt: '',
    fingerprint: fp
  };
  writeTask_(task);
  log_(actor || 'agent', 'create', task.id, task.title);
  return task;
}

function openTaskSummary_() {
  return readTasks_()
    .filter(t => t.status !== 'done')
    .map(t => `- ${t.title}${t.due ? ' (due ' + t.due + ')' : ''}${t.owner ? ' [' + t.owner + ']' : ''}`)
    .join('\n') || '(none)';
}

// ---------------------------------------------------------------------------
// Claude API (raw HTTPS — Apps Script has no official Anthropic SDK)
// ---------------------------------------------------------------------------

function callClaude_(system, content, schema, maxTokens) {
  const payload = {
    model: prop_('CLAUDE_MODEL', 'claude-opus-5-5'),
    max_tokens: maxTokens || 8000,
    system: system,
    messages: [{ role: 'user', content: content }],
    output_config: { effort: 'medium' },
    // If the primary model declines for safety reasons, the API retries on a suitable fallback model.
    fallbacks: 'default'
  };
  if (schema) payload.output_config.format = { type: 'json_schema', schema: schema };

  const res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post',
    contentType: 'application/json',
    headers: {
      'x-api-key': prop_('ANTHROPIC_API_KEY'),
      'anthropic-version': '2026-10-21',
      'anthropic-beta': 'server-side-fallback-2026-07-01'
    },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });
  const code = res.getResponseCode();
  const body = JSON.parse(res.getContentText());
  if (code !== 200) throw new Error('Claude API error ' + code + ': ' + res.getContentText());
  if (body.stop_reason === 'refusal') throw new Error('Claude declined this request.');
  if (body.stop_reason === 'max_tokens') throw new Error('Claude response was cut off (max_tokens).');
  const text = body.content.filter(b => b.type === 'text').map(b => b.text).join('');
  return schema ? JSON.parse(text) : text;
}

const EXTRACTION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['relevant', 'summary', 'tasks', 'events'],
  properties: {
    relevant: { type: 'boolean', description: 'False for pure marketing/spam with nothing actionable.' },
    summary: { type: 'string', description: 'One sentence summary of the email.' },
    tasks: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'details', 'due', 'category', 'priority', 'needsDecision'],
        properties: {
          title: { type: 'string', description: 'Short imperative, e.g. "Sign Emma\'s field trip permission slip"' },
          details: { type: 'string', description: 'Key specifics: cost, what to bring, link, who asked.' },
          due: { type: 'string', description: 'YYYY-MM-DD or empty string if none.' },
          category: { type: 'string', enum: ['school', 'travel', 'event', 'health', 'finance', 'home', 'activities', 'other'] },
          priority: { type: 'string', enum: ['high', 'normal', 'low'] },
          needsDecision: { type: 'boolean', description: 'True if a parent must choose/approve something, not just do it.' }
        }
      }
    },
    events: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'date', 'startTime', 'endTime', 'location', 'notes'],
        properties: {
          title: { type: 'string' },
          date: { type: 'string', description: 'YYYY-MM-DD' },
          startTime: { type: 'string', description: 'HH:MM 24h, or empty for all-day' },
          endTime: { type: 'string', description: 'HH:MM 24h, or empty' },
          location: { type: 'string' },
          notes: { type: 'string' }
        }
      }
    }
  }
};

function systemPrompt_() {
  return [
    'You are Wilma (Williams Instant List & Master Assistant), the chief of staff for the Williams household.',
    'You read school emails, travel confirmations,',
    'activity schedules and invitations, and turn them into a clean task list and calendar.',
    'Only create tasks a parent actually needs to act on (sign, pay, buy, RSVP, pack, book, decide, reply).',
    'Do not create tasks for purely informational content. Do not duplicate tasks already on the open list.',
    'Only create events with a specific date. Resolve relative dates ("next Friday") using today\'s date.',
    'Household context: ' + prop_('HOUSEHOLD_CONTEXT', '(none provided)')
  ].join('\n');
}

// ---------------------------------------------------------------------------
// 1. Inbox processing
// ---------------------------------------------------------------------------

function processInbox() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return; // a previous run is still going
  try {
    const label = GmailApp.getUserLabelByName(PROCESSED_LABEL);
    const threads = GmailApp.search('in:inbox -label:' + PROCESSED_LABEL.replace('/', '-') + ' newer_than:30d', 0, 15);
    const started = Date.now();
    for (const thread of threads) {
      if (Date.now() - started > 4.5 * 60 * 1000) break; // stay under Apps Script's 6-minute limit
      try {
        processThread_(thread);
        thread.addLabel(label);
      } catch (e) {
        log_('agent', 'error', '', 'Email "' + thread.getFirstMessageSubject() + '": ' + e.message);
      }
    }
  } finally {
    lock.releaseLock();
  }
}

function processThread_(thread) {
  const messages = thread.getMessages();
  const msg = messages[messages.length - 1];
  let body = msg.getPlainBody() || '';
  if (body.length > MAX_EMAIL_CHARS) body = body.slice(0, MAX_EMAIL_CHARS) + '\n[...email trimmed...]';

  const content = [];
  msg.getAttachments({ includeInlineImages: false }).forEach(att => {
    if (att.getContentType() === 'application/pdf' && att.getSize() <= MAX_PDF_BYTES) {
      content.push({
        type: 'document',
        source: { type: 'base64', media_type: 'application/pdf', data: Utilities.base64Encode(att.getBytes()) },
        title: att.getName()
      });
    }
  });
  content.push({
    type: 'text',
    text: [
      'Today is ' + today_() + ' (' + tz_() + ').',
      'Currently open tasks (do not duplicate):', openTaskSummary_(), '',
      'EMAIL', 'From: ' + msg.getFrom(), 'Date: ' + msg.getDate(), 'Subject: ' + msg.getSubject(), '',
      body
    ].join('\n')
  });

  const result = callClaude_(systemPrompt_(), content, EXTRACTION_SCHEMA, 8000);
  if (!result.relevant) return;

  const ref = 'https://mail.google.com/mail/u/0/#all/' + thread.getId();
  result.tasks.forEach(t => addTask_(Object.assign({}, t, { source: 'email: ' + msg.getSubject(), sourceRef: ref })));

  if (prop_('AUTO_ADD_EVENTS', 'true') === 'true') {
    result.events.forEach(ev => addCalendarEvent_(ev, msg.getSubject(), ref));
  } else {
    result.events.forEach(ev => addTask_({
      title: 'Add to calendar: ' + ev.title + ' (' + ev.date + ')',
      details: [ev.startTime, ev.location, ev.notes].filter(Boolean).join(' · '),
      due: ev.date, category: 'event', priority: 'normal', needsDecision: false,
      source: 'email: ' + msg.getSubject(), sourceRef: ref
    }));
  }
}

function addCalendarEvent_(ev, subject, ref) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ev.date)) return;
  const cal = CalendarApp.getCalendarById(prop_('CALENDAR_ID'));
  const [y, m, d] = ev.date.split('-').map(Number);
  const day = new Date(y, m - 1, d);

  // Skip if a similar event already exists that day
  const norm = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const exists = cal.getEventsForDay(day).some(e =>
    norm(e.getTitle()).indexOf(norm(ev.title).slice(0, 12)) >= 0 ||
    norm(ev.title).indexOf(norm(e.getTitle()).slice(0, 12)) >= 0);
  if (exists) return;

  const desc = (ev.notes ? ev.notes + '\n\n' : '') + 'Added by Wilma from: ' + subject + '\n' + ref;
  const opts = { description: desc, location: ev.location || '' };
  if (ev.startTime) {
    const [sh, sm] = ev.startTime.split(':').map(Number);
    const start = new Date(y, m - 1, d, sh, sm);
    let end;
    if (ev.endTime) {
      const [eh, em] = ev.endTime.split(':').map(Number);
      end = new Date(y, m - 1, d, eh, em);
    }
    if (!end || end <= start) end = new Date(start.getTime() + 60 * 60 * 1000);
    cal.createEvent(ev.title, start, end, opts);
  } else {
    cal.createAllDayEvent(ev.title, day, opts);
  }
  log_('agent', 'calendar', '', 'Added event: ' + ev.title + ' on ' + ev.date);
}

// ---------------------------------------------------------------------------
// 2. Calendar scan — prep tasks for upcoming events
// ---------------------------------------------------------------------------

function upcomingEvents_(days) {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const end = new Date(start.getTime() + days * 24 * 3600 * 1000);
  const ids = [prop_('CALENDAR_ID')].concat(
    prop_('EXTRA_CALENDAR_IDS', '').split(',').map(s => s.trim()).filter(Boolean));
  const out = [];
  ids.forEach(id => {
    const cal = CalendarApp.getCalendarById(id);
    if (!cal) return;
    cal.getEvents(start, end).forEach(e => out.push({
      id: e.getId(),
      calendar: cal.getName(),
      title: e.getTitle(),
      allDay: e.isAllDayEvent(),
      start: e.getStartTime().toISOString(),
      end: e.getEndTime().toISOString(),
      date: Utilities.formatDate(e.getStartTime(), tz_(), 'yyyy-MM-dd'),
      time: e.isAllDayEvent() ? '' : Utilities.formatDate(e.getStartTime(), tz_(), 'h:mm a'),
      location: e.getLocation() || '',
      notes: (e.getDescription() || '').slice(0, 500)
    }));
  });
  out.sort((a, b) => a.start < b.start ? -1 : 1);
  return out;
}

function scanCalendar() {
  const props = PropertiesService.getScriptProperties();
  const seen = JSON.parse(props.getProperty('SCANNED_EVENT_IDS') || '{}');
  const events = upcomingEvents_(21).filter(e => !seen[e.id + e.date]);
  if (!events.length) return;

  const schema = {
    type: 'object', additionalProperties: false, required: ['tasks'],
    properties: { tasks: EXTRACTION_SCHEMA.properties.tasks }
  };
  const prompt = [
    'Today is ' + today_() + '.',
    'Here are upcoming calendar events that have not been reviewed yet. For each, decide whether the',
    'household needs to prepare (buy a gift, RSVP, pack, arrange a ride or babysitter, sign forms, book travel).',
    'Return only genuinely useful prep tasks with sensible due dates before the event. Routine recurring',
    'events (regular practice, school days) usually need nothing.',
    '', 'Currently open tasks (do not duplicate):', openTaskSummary_(), '',
    'Events:', JSON.stringify(events.map(e => ({ title: e.title, date: e.date, time: e.time, location: e.location, notes: e.notes })))
  ].join('\n');

  const result = callClaude_(systemPrompt_(), [{ type: 'text', text: prompt }], schema, 8000);
  result.tasks.forEach(t => addTask_(Object.assign({}, t, { source: 'calendar' })));

  events.forEach(e => { seen[e.id + e.date] = today_(); });
  // keep the memo small: drop entries older than 60 days
  const cutoff = Utilities.formatDate(new Date(Date.now() - 60 * 864e5), tz_(), 'yyyy-MM-dd');
  Object.keys(seen).forEach(k => { if (seen[k] < cutoff) delete seen[k]; });
  props.setProperty('SCANNED_EVENT_IDS', JSON.stringify(seen));
}

// ---------------------------------------------------------------------------
// 3. Weekly report
// ---------------------------------------------------------------------------

function weeklyReport() {
  const events = upcomingEvents_(14);
  const tasks = readTasks_();
  const open = tasks.filter(t => t.status !== 'done');
  const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString();
  const doneThisWeek = tasks.filter(t => t.status === 'done' && t.completedAt >= weekAgo);

  const prompt = [
    'Today is ' + today_() + '. Write the Williams household\'s weekly "Week Ahead" briefing email, signed "— Wilma", as clean HTML',
    '(inline styles only, no <html>/<head>, mobile-friendly, warm but efficient tone).',
    'Structure:',
    '1. A 2-3 sentence overview of the week (busiest days, anything unusual).',
    '2. "Decisions needed" — items flagged needsDecision or that clearly require a choice, with the deadline.',
    '3. "Key tasks" — overdue and due-this-week tasks first; show who has claimed each, flag UNCLAIMED ones.',
    '4. "Day by day" — Monday through Sunday of the coming week with events and times.',
    '5. "Looking further ahead" — notable items in the following week that need prep now.',
    '6. "Done last week" — a short celebratory list.',
    'Point out conflicts (overlapping events, two places at once) and logistics gaps (rides, childcare).',
    'End with a link line: Task board: ' + prop_('BOARD_URL', '(set BOARD_URL script property)'),
    '', 'EVENTS (next 14 days):', JSON.stringify(events.map(e => ({ title: e.title, date: e.date, time: e.time, allDay: e.allDay, location: e.location, calendar: e.calendar }))),
    '', 'OPEN TASKS:', JSON.stringify(open.map(t => ({ title: t.title, due: t.due, owner: t.owner || 'UNCLAIMED', status: t.status, needsDecision: t.needsDecision, priority: t.priority, details: t.details }))),
    '', 'COMPLETED LAST 7 DAYS:', JSON.stringify(doneThisWeek.map(t => ({ title: t.title, by: t.completedBy })))
  ].join('\n');

  const html = callClaude_(systemPrompt_(), [{ type: 'text', text: prompt }], null, 12000)
    .replace(/^```html?\s*/i, '').replace(/```\s*$/, '');
  const recipients = prop_('REPORT_RECIPIENTS');
  const subject = 'Wilma\'s Week Ahead — ' + Utilities.formatDate(new Date(), tz_(), 'MMM d');
  GmailApp.sendEmail(recipients, subject, 'Your email client does not support HTML.', {
    htmlBody: html, name: 'Wilma'
  });
  log_('agent', 'report', '', 'Weekly report sent to ' + recipients);
}

// ---------------------------------------------------------------------------
// 4. Web API for the GitHub Pages task board
// ---------------------------------------------------------------------------

function doGet(e) { return handle_(e.parameter || {}); }
function doPost(e) {
  let body = {};
  try { body = JSON.parse(e.postData.contents || '{}'); } catch (err) { /* ignore */ }
  return handle_(body);
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function handle_(p) {
  if (!p.code || p.code !== prop_('ACCESS_CODE')) return json_({ ok: false, error: 'Invalid access code' });
  const user = String(p.user || '').trim().slice(0, 40);
  try {
    switch (p.action) {
      case 'list':
        return json_({ ok: true, tasks: readTasks_().map(clean_), today: today_() });
      case 'events':
        return json_({ ok: true, events: upcomingEvents_(Number(p.days) || 14) });
      case 'add':
      case 'claim':
      case 'unclaim':
      case 'complete':
      case 'reopen':
      case 'update':
      case 'delete':
        if (!user) return json_({ ok: false, error: 'Please set your name first' });
        return json_(mutate_(p, user));
      default:
        return json_({ ok: false, error: 'Unknown action' });
    }
  } catch (err) {
    return json_({ ok: false, error: err.message });
  }
}

function clean_(t) {
  const c = Object.assign({}, t);
  delete c._row; delete c.fingerprint;
  return c;
}

function mutate_(p, user) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    if (p.action === 'add') {
      if (!p.title) return { ok: false, error: 'Title required' };
      const t = addTask_({
        title: String(p.title).slice(0, 200), details: String(p.details || '').slice(0, 2000),
        due: p.due || '', category: p.category || 'other', priority: p.priority || 'normal',
        needsDecision: p.needsDecision === true || p.needsDecision === 'true',
        source: 'added by ' + user
      }, user);
      return t ? { ok: true, task: clean_(t) } : { ok: false, error: 'That task already exists' };
    }

    const task = readTasks_().find(t => t.id === p.id);
    if (!task) return { ok: false, error: 'Task not found' };
    const now = nowIso_();

    switch (p.action) {
      case 'claim':
        if (task.status === 'claimed' && task.owner && task.owner !== user && !p.force) {
          return { ok: false, error: task.owner + ' already claimed this' };
        }
        task.status = 'claimed'; task.owner = user; break;
      case 'unclaim':
        task.status = 'open'; task.owner = ''; break;
      case 'complete':
        task.status = 'done'; task.completedBy = user; task.completedAt = now;
        if (!task.owner) task.owner = user; break;
      case 'reopen':
        task.status = task.owner ? 'claimed' : 'open'; task.completedBy = ''; task.completedAt = ''; break;
      case 'update':
        ['title', 'details', 'due', 'category', 'priority'].forEach(k => {
          if (p[k] !== undefined) task[k] = String(p[k]).slice(0, k === 'details' ? 2000 : 200);
        });
        if (p.needsDecision !== undefined) task.needsDecision = p.needsDecision === true || p.needsDecision === 'true';
        task.fingerprint = fingerprint_(task.title, task.due);
        break;
      case 'delete':
        tasksSheet_().deleteRow(task._row);
        log_(user, 'delete', task.id, task.title);
        return { ok: true };
    }
    task.updatedAt = now;
    writeTask_(task);
    log_(user, p.action, task.id, task.title);
    return { ok: true, task: clean_(task) };
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------------------
// Manual helpers — run from the editor to test
// ---------------------------------------------------------------------------

function testClaude() {
  Logger.log(callClaude_('Reply briefly.', [{ type: 'text', text: 'Say hello to the household.' }], null, 2000));
}
