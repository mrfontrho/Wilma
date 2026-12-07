/**
 * Weekly review in the app, search, calendar ranges, weekly backup and calendar health.
 */

// ---------------------------------------------------------------------------
// Weekly review (structured, stored in the "Reviews" sheet; one-tap triage on the board)
// ---------------------------------------------------------------------------

const REVIEW_COLUMNS = ['date', 'generatedAt', 'json'];

function weeklySchema_() {
  return {
    type: 'object', additionalProperties: false,
    required: ['overview', 'priorities', 'decisions', 'days', 'followUps', 'stale', 'ahead', 'wins'],
    properties: {
      overview: { type: 'string', description: '2-3 factual sentences: the biggest confirmed commitments, deadlines and travel, and any overlapping events. No judgement of how busy or free any day is.' },
      priorities: { type: 'array', items: { type: 'string' }, description: '3-5 outcomes that would make this a good week.' },
      decisions: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['taskId', 'title', 'due'],
        properties: { taskId: { type: 'string' }, title: { type: 'string' }, due: { type: 'string' } } } },
      days: { type: 'array', description: 'Monday to Sunday of the coming week.',
        items: { type: 'object', additionalProperties: false, required: ['date', 'label', 'items'],
          properties: { date: { type: 'string', description: 'YYYY-MM-DD' }, label: { type: 'string', description: 'e.g. "Mon"' },
            items: { type: 'array', items: { type: 'string' }, description: 'That day\'s events with times, then tasks due that day.' } } } },
      followUps: { type: 'array', items: { type: 'string' }, description: 'Who/what the user is waiting on and when to chase.' },
      stale: { type: 'array', description: 'Overdue or stale open tasks worth a decision. Be candid. Use ids from OPEN TASKS.',
        items: { type: 'object', additionalProperties: false, required: ['taskId', 'title', 'suggestion', 'reason', 'deferTo'],
          properties: { taskId: { type: 'string' }, title: { type: 'string' },
            suggestion: { type: 'string', enum: ['keep', 'defer', 'drop'] }, reason: { type: 'string' },
            deferTo: { type: 'string', description: 'YYYY-MM-DD if deferring, else empty.' } } } },
      ahead: { type: 'array', items: { type: 'string' }, description: 'Items in the following week that need prep now.' },
      wins: { type: 'array', items: { type: 'string' }, description: 'Short list of what got done last week.' }
    }
  };
}

function buildWeeklyReview_() {
  const events = upcomingEvents_(14);
  const tasks = readTasks_();
  const today = today_();
  const open = tasks.filter(t => t.status !== 'done');
  const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString();
  const doneThisWeek = tasks.filter(t => t.status === 'done' && t.completedAt >= weekAgo);
  // Next Monday (or today if it's Monday)
  const d = new Date(); const add = (8 - d.getDay()) % 7; const monday = fmt_(new Date(Date.now() + add * 864e5));
  const prompt = [
    'Today is ' + today + ' (' + fmt_(new Date(), 'EEEE') + '). Prepare the user\'s "Week ahead" review for the week starting ' + monday + '.',
    'It is shown in their app with one-tap buttons, so keep every line short. For stale tasks, suggest keep / defer (with a date) /',
    'drop honestly: things overdue for weeks with no progress are candidates to drop or defer. Mention events that overlap.',
    FACTS_ONLY_RULE,
    '', 'EVENTS (next 14 days): ' + JSON.stringify(events.map(e => ({ title: e.title, date: e.date, time: e.time, allDay: e.allDay, location: e.location }))),
    'OPEN TASKS: ' + JSON.stringify(open.map(t => Object.assign({ id: t.id, createdAt: String(t.createdAt).slice(0, 10) }, taskForPrompt_(t)))),
    'COMPLETED LAST 7 DAYS: ' + JSON.stringify(doneThisWeek.map(t => t.title)),
    'TRIPS: ' + JSON.stringify(safe_(() => upcomingTrips_().map(t => ({ name: t.name, startDate: t.startDate, endDate: t.endDate })), [])),
    'BIRTHDAYS & DEADLINES (next 14 days): ' + JSON.stringify(safe_(() => upcomingMemoryDates_(14), []))
  ].join('\n');
  const data = callClaude_(systemPrompt_(), [{ type: 'text', text: prompt }], weeklySchema_(), 12000, 'weekly-review');
  const rec = { date: today, weekOf: monday, generatedAt: nowIso_(), data: data, triaged: {} };
  const sh = dataSheet_('Reviews', REVIEW_COLUMNS);
  sh.appendRow([today, rec.generatedAt, JSON.stringify(rec)]);
  // keep the last 12 reviews
  const n = sh.getLastRow() - 1;
  if (n > 12) sh.deleteRows(2, n - 12);
  log_('wilma', 'review', '', 'Weekly review prepared');
  return rec;
}

function latestWeeklyReview_() {
  const sh = dataSheet_('Reviews', REVIEW_COLUMNS);
  const last = sh.getLastRow();
  if (last < 2) return null;
  try { const rec = JSON.parse(sh.getRange(last, 3).getValue()); rec._row = last; return rec; } catch (e) { return null; }
}

/** Remember which stale tasks were handled, so the buttons don't reappear. */
function markTriaged_(taskId, choice) {
  const rec = latestWeeklyReview_();
  if (!rec) return;
  rec.triaged = rec.triaged || {};
  rec.triaged[taskId] = choice;
  const row = rec._row; delete rec._row;
  dataSheet_('Reviews', REVIEW_COLUMNS).getRange(row, 3).setValue(JSON.stringify(rec));
}

/** One line for the weekly email: what Wilma did over the last 7 days. */
function activityLine_() {
  try {
    const a = activitySummary_(7);
    return '<p style="color:#7b97a8;font-size:13px">Last week Wilma read ' + a.emails + ' email' + (a.emails === 1 ? '' : 's') + ', added ' + a.tasksAdded + ' task' + (a.tasksAdded === 1 ? '' : 's') +
      ' and ' + (a.events + a.bookings) + ' calendar entr' + (a.events + a.bookings === 1 ? 'y' : 'ies') + ', and sent ' + a.alerts + ' alert' + (a.alerts === 1 ? '' : 's') + '.</p>';
  } catch (e) { return ''; }
}

function sendWeeklyEmail_(rec) {
  const d = rec.data;
  const li = a => (a || []).map(x => '<li>' + String(x).replace(/</g, '&lt;') + '</li>').join('');
  const html = '<div style="background:#05080d;color:#dff6ff;padding:24px;font-family:Helvetica,Arial,sans-serif;line-height:1.5">' +
    '<div style="color:#5fd8ff;letter-spacing:6px;font-weight:bold;font-size:13px">W I L M A</div>' +
    '<p>' + String(d.overview).replace(/</g, '&lt;') + '</p>' +
    '<h3 style="color:#5fd8ff;font-size:12px;letter-spacing:3px">PRIORITIES</h3><ul>' + li(d.priorities) + '</ul>' +
    '<h3 style="color:#5fd8ff;font-size:12px;letter-spacing:3px">DAY BY DAY</h3><ul>' + li((d.days || []).map(x => x.label + ': ' + x.items.join(' · '))) + '</ul>' +
    activityLine_() +
    '<p><a style="color:#5fd8ff" href="' + prop_('BOARD_URL', '') + '#week">Review and triage in Wilma →</a></p></div>';
  GmailApp.sendEmail(reportTo_(), '🗓️ Week Ahead — ' + fmt_(new Date(), 'MMM d'), d.overview, { htmlBody: html, name: 'Wilma' });
}

// ---------------------------------------------------------------------------
// Search (calendar over a wide range + archived tasks; the board searches what it already has)
// ---------------------------------------------------------------------------

function search_(q) {
  q = String(q || '').trim();
  if (q.length < 2) return { events: [], archived: [] };
  const ql = q.toLowerCase();
  const out = { events: [], archived: [] };
  try {
    const cal = mainCalendar_();
    const from = new Date(Date.now() - 180 * 864e5), to = new Date(Date.now() + 365 * 864e5);
    out.events = cal.getEvents(from, to, { search: q }).slice(0, 40).map(e => ({
      id: e.getId(), title: e.getTitle(), date: e.isAllDayEvent() ? allDayYmd_(cal, e) : fmt_(e.getStartTime()),
      time: e.isAllDayEvent() ? '' : fmt_(e.getStartTime(), 'h:mm a'), location: e.getLocation() || ''
    }));
  } catch (e) { /* calendar unavailable */ }
  try {
    const arch = dataSS_().getSheetByName('Archive');
    if (arch && arch.getLastRow() > 1) {
      const v = arch.getDataRange().getValues(); const h = v.shift();
      const iT = h.indexOf('title'), iD = h.indexOf('details'), iC = h.indexOf('completedAt');
      out.archived = v.filter(r => (String(r[iT]) + ' ' + String(r[iD])).toLowerCase().indexOf(ql) >= 0).slice(-20)
        .map(r => ({ title: r[iT], completedAt: r[iC] instanceof Date ? r[iC].toISOString() : String(r[iC]) }));
    }
  } catch (e) { /* no archive yet */ }
  return out;
}

/** Events between two dates (inclusive), for the month view. */
function eventsRange_(from, to) {
  const a = parseDate_(from), b = parseDate_(to);
  const start = new Date(a.y, a.m - 1, a.d);
  const days = Math.min(Math.max(Math.round((new Date(b.y, b.m - 1, b.d) - start) / 864e5) + 1, 1), 62);
  return upcomingEvents_(days, start);
}

// ---------------------------------------------------------------------------
// Weekly backup: dated copies of the important tabs in a "Wilma — Backups" spreadsheet (last 6 weeks)
// ---------------------------------------------------------------------------

const BACKUP_TABS = ['Tasks', 'Memory', 'Wardrobe', 'Trips', 'TravelSegments', 'Decisions'];

function backupSpreadsheet_() {
  const props = scriptProps_();
  let id = props.getProperty('BACKUP_SHEET_ID');
  if (id) { try { return SpreadsheetApp.openById(id); } catch (e) { /* deleted: make a new one */ } }
  const ss = SpreadsheetApp.create('Wilma — Backups');
  props.setProperty('BACKUP_SHEET_ID', ss.getId());
  return ss;
}

function weeklyBackup_() {
  const src = dataSS_();
  const dst = backupSpreadsheet_();
  const stamp = today_();
  BACKUP_TABS.forEach(name => {
    const sh = src.getSheetByName(name);
    if (!sh) return;
    const existing = dst.getSheetByName(stamp + ' ' + name);
    if (existing) dst.deleteSheet(existing);
    sh.copyTo(dst).setName(stamp + ' ' + name);
  });
  // Remove the default empty tab and anything older than 6 weeks
  const cutoff = fmt_(new Date(Date.now() - 42 * 864e5));
  dst.getSheets().forEach(s => {
    const n = s.getName();
    const m = n.match(/^(\d{4}-\d{2}-\d{2}) /);
    if ((m && m[1] < cutoff) || (!m && dst.getSheets().length > 1)) dst.deleteSheet(s);
  });
  scriptProps_().setProperty('LAST_BACKUP', stamp);
  log_('wilma', 'backup', '', 'Weekly backup ' + stamp);
}

// ---------------------------------------------------------------------------
// Calendar health (cached for 6 hours)
// ---------------------------------------------------------------------------

function calendarHealth_() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('calhealth');
  if (hit) return JSON.parse(hit);
  const issues = [];
  try {
    const cal = CalendarApp.getCalendarById(prop_('CALENDAR_ID'));
    if (!cal) issues.push({ job: 'calendar', label: 'Calendar', message: 'Wilma can no longer reach your calendar (sharing removed or CALENDAR_ID changed). Events won\'t reach Skylight until it\'s fixed.' });
    prop_('EXTRA_CALENDAR_IDS', '').split(',').map(x => x.trim()).filter(Boolean).forEach(id => {
      if (!CalendarApp.getCalendarById(id)) issues.push({ job: 'calendar', label: 'Calendar', message: 'An extra calendar Wilma reads is no longer shared with her (' + id.slice(0, 24) + '…).' });
    });
  } catch (e) { issues.push({ job: 'calendar', label: 'Calendar', message: friendlyError_(e.message) }); }
  try { cache.put('calhealth', JSON.stringify(issues), issues.length ? 1800 : 21600); } catch (e) { /* ignore */ }
  return issues;
}
