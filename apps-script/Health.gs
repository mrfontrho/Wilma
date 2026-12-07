/**
 * Health monitoring: every scheduled job runs through runJob_(), which records success or failure.
 * Failures raise one alert (push + email) per job per 12 hours, and the board shows a status light.
 * Missing scheduled triggers are recreated automatically.
 */

const JOBS = {
  processInbox:   { label: 'Inbox check',      staleMinutes: 120 },
  scanCalendar:   { label: 'Calendar scan',    staleMinutes: 26 * 60 },
  dailyBriefing:  { label: 'Morning briefing', staleMinutes: 26 * 60 },
  weeklyReview:   { label: 'Weekly review',    staleMinutes: 8 * 24 * 60 },
  checkReminders: { label: 'Reminders',        staleMinutes: 30 },
  eveningPrep:    { label: 'Evening wind-down', staleMinutes: 26 * 60 }
};

function healthRecord_(job) {
  return JSON.parse(prop_('HEALTH_' + job, '{}'));
}
function saveHealth_(job, rec) {
  scriptProps_().setProperty('HEALTH_' + job, JSON.stringify(rec));
}

/** Turns raw API errors into something actionable. */
function friendlyError_(msg) {
  const m = String(msg || '');
  if (/credit balance is too low|insufficient.*credit|billing/i.test(m)) return 'Claude API credit has run out. Add credit at console.anthropic.com → Billing.';
  if (/Claude API error 401|invalid x-api-key|authentication_error/i.test(m)) return 'The Claude API key was rejected. Check ANTHROPIC_API_KEY in Script Properties.';
  if (/Claude API error 429|rate_limit|spend limit/i.test(m)) return 'Claude usage limit reached (rate or monthly spend limit). Check limits at console.anthropic.com.';
  if (/Claude API error 5\d\d|overloaded/i.test(m)) return 'Claude was temporarily unavailable. Wilma will retry automatically.';
  if (/Calendar not found|CALENDAR_ID/i.test(m)) return 'Wilma cannot find the calendar. Check CALENDAR_ID in Script Properties.';
  if (/authorization is required/i.test(m)) return 'Google needs Wilma to be re-authorized. Open the Apps Script editor and run setup once.';
  if (/permission/i.test(m)) return 'Google refused an action Wilma tried (a permission problem): ' + m.slice(0, 160);
  return m.slice(0, 300);
}

function runJob_(job, fn) {
  const rec = healthRecord_(job);
  rec.lastRun = nowIso_();
  try {
    const result = fn();
    rec.lastOk = nowIso_();
    rec.lastError = '';
    saveHealth_(job, rec);
    return result;
  } catch (e) {
    rec.lastError = friendlyError_(e && e.message);
    rec.detail = String(e && e.message || '').slice(0, 240);
    rec.errorAt = nowIso_();
    saveHealth_(job, rec);
    try { log_('wilma', 'error', '', (JOBS[job] ? JOBS[job].label : job) + ': ' + (e && e.message)); } catch (ignore) { /* sheet unavailable */ }
    alertOnce_(job, rec.lastError);
    // Not rethrown on purpose: Google's own failure emails would land in Wilma's inbox.
    return null;
  }
}

function alertOnce_(job, message) {
  const key = 'HEALTH_ALERT_' + job;
  const last = Number(prop_(key, '0'));
  if (Date.now() - last < 12 * 3600 * 1000) return;
  scriptProps_().setProperty(key, String(Date.now()));
  const label = JOBS[job] ? JOBS[job].label : job;
  try { notify_('⚠️ Wilma needs attention', label + ': ' + message, { url: './?health=1', tag: 'health' }); } catch (ignore) { /* push not set up */ }
  try {
    const to = reportTo_();
    if (to) GmailApp.sendEmail(to, '⚠️ Wilma needs attention: ' + label, label + ' failed.\n\n' + message +
      '\n\nWilma will keep retrying. Board: ' + prop_('BOARD_URL', ''), { name: 'Wilma' });
  } catch (ignore) { /* email quota or missing address */ }
}

/** Summary for the board's status light. */
function healthSummary_() {
  const issues = [];
  const now = Date.now();
  Object.keys(JOBS).forEach(job => {
    const rec = healthRecord_(job);
    if (!rec.lastRun) return;                       // never run yet (e.g. just upgraded)
    if (rec.lastError && (!rec.lastOk || rec.errorAt > rec.lastOk)) {
      issues.push({ job: job, label: JOBS[job].label, message: rec.lastError, detail: rec.detail || '', since: rec.errorAt });
      return;
    }
    const lastOk = rec.lastOk ? new Date(rec.lastOk).getTime() : 0;
    if (now - lastOk > JOBS[job].staleMinutes * 60000) {
      issues.push({ job: job, label: JOBS[job].label, message: 'Has not run successfully since ' +
        (rec.lastOk ? fmt_(new Date(rec.lastOk), 'EEE h:mm a') : 'it was set up') + '.', since: rec.lastOk || '' });
    }
  });
  safe_(calendarHealth_, []).forEach(i => issues.push(i));
  safe_(pushHealth_, []).forEach(i => issues.push(i));
  safe_(securityIssues_, []).forEach(i => issues.push(i));   // minor: listed in Settings, doesn't turn the light amber
  return { ok: !issues.some(i => !i.minor), issues: issues };
}

/** Recreates any missing scheduled jobs (so new features work without re-running setup). */
function ensureTriggers_() {
  const have = {};
  ScriptApp.getProjectTriggers().forEach(t => { have[t.getHandlerFunction()] = true; });
  if (have.weeklyReport) have.weeklyReview = true;   // older trigger name
  const hour = Number(prop_('BRIEFING_HOUR', '6'));
  if (!have.processInbox) ScriptApp.newTrigger('processInbox').timeBased().everyMinutes(30).create();
  if (!have.scanCalendar) ScriptApp.newTrigger('scanCalendar').timeBased().everyDays(1).atHour(Math.max(hour - 1, 0)).create();
  if (!have.dailyBriefing) ScriptApp.newTrigger('dailyBriefing').timeBased().everyDays(1).atHour(hour).create();
  if (!have.weeklyReview) ScriptApp.newTrigger('weeklyReview').timeBased().onWeekDay(ScriptApp.WeekDay.SUNDAY).atHour(16).create();
  if (!have.checkReminders) ScriptApp.newTrigger('checkReminders').timeBased().everyMinutes(5).create();
  if (!have.eveningPrep) ScriptApp.newTrigger('eveningPrep').timeBased().everyDays(1).atHour(Math.min(Math.max(Number(prop_('EVENING_HOUR', '20')), 15), 23)).create();
}
