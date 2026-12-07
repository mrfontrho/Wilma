/**
 * Usage & cost tracking, per-feature model choice, and app settings.
 *
 * Every Claude request records its token usage (from the API response) under a "source" (which feature
 * made it). Costs are estimated from list prices below; the Anthropic Console's Usage page is the
 * authoritative bill. Monthly totals per source and daily totals live in Script Properties:
 *   USAGE_M_<yyyy-MM>  { source: { calls, input, output, cacheRead, cacheWrite, cost } }
 *   USAGE_D_<yyyy-MM>  { dd: cost }
 */

// $ per million tokens: [input, output, cache read, cache write (5-min)]
const PRICES = {
  'claude-opus-5-5':   [4, 20, 0.20, 5],
  'claude-sonnet-5-5': [2, 10, 0.10, 2.5],
  'claude-haiku-5-5':  [0.10, 0.50, 0.01, 0.125],
  'claude-opus-5':     [5, 25, 0.50, 6.25],
  'claude-opus-4-8':   [5, 25, 0.50, 6.25],
  'claude-sonnet-5':   [2, 10, 0.20, 2.5],
  'claude-fable-5-2':  [8, 40, 0.20, 10]
};
function priceFor_(model) {
  const m = String(model || '');
  const key = Object.keys(PRICES).find(k => m.indexOf(k) === 0);
  return PRICES[key || 'claude-opus-5-5'];
}

// Which settings group each source belongs to (for per-feature model choice)
const SOURCES = {
  email:           { label: 'Email processing',   group: 'email' },
  'calendar-scan': { label: 'Calendar prep tasks', group: 'background' },
  briefing:        { label: 'Morning briefing',   group: 'briefings' },
  'weekly-review': { label: 'Weekly review',      group: 'briefings' },
  evening:         { label: 'Evening wind-down',  group: 'briefings' },
  outfit:          { label: 'Outfit advice (retired)', group: 'background' },
  selfie:          { label: 'Outfit photo reviews (retired)', group: 'background' },
  ask:             { label: 'Ask Wilma',          group: 'ask' },
  decision:        { label: 'Decision briefs',    group: 'decisions' },
  packing:         { label: 'Packing lists (retired)', group: 'background' },
  maintenance:     { label: 'Maintenance setup',  group: 'background' },
  texts:           { label: 'Text suggestions',   group: 'background' },
  people:          { label: 'People profiles',    group: 'background' },
  test:            { label: 'Tests',              group: 'background' },
  other:           { label: 'Other',              group: 'background' }
};
const MODEL_GROUPS = {
  email:      'Email processing',
  briefings:  'Briefings & evening wind-down',
  ask:        'Ask Wilma',
  decisions:  'Decision briefs',
  background: 'Maintenance, travel & calendar prep'
};
const MODEL_CHOICES = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'];

/** One-time switch requested by the user (Dec 2026): email + background jobs to Balanced (Sonnet 5.5). */
let modelMigrationChecked_ = false;
function applyModelMigration_() {
  if (modelMigrationChecked_) return;
  modelMigrationChecked_ = true;
  const props = scriptProps_();
  if (props.getProperty('MODEL_MIGRATION_1')) return;
  props.setProperty('MODEL_email', 'claude-sonnet-5-5');
  props.setProperty('MODEL_background', 'claude-sonnet-5-5');
  props.setProperty('MODEL_MIGRATION_1', today_());
}

function modelFor_(source) {
  applyModelMigration_();
  const group = (SOURCES[source] || SOURCES.other).group;
  const chosen = prop_('MODEL_' + group, '');
  return MODEL_CHOICES.indexOf(chosen) >= 0 ? chosen : prop_('CLAUDE_MODEL', 'claude-opus-5-5');
}

function recordUsage_(source, model, usage) {
  if (!usage) return;
  try {
    let todaySpend = 0;
    const p = priceFor_(model);
    const input = Number(usage.input_tokens) || 0, output = Number(usage.output_tokens) || 0;
    const cacheRead = Number(usage.cache_read_input_tokens) || 0, cacheWrite = Number(usage.cache_creation_input_tokens) || 0;
    const cost = (input * p[0] + output * p[1] + cacheRead * p[2] + cacheWrite * p[3]) / 1e6;
    const props = scriptProps_();
    if (!props.getProperty('USAGE_SINCE')) props.setProperty('USAGE_SINCE', today_());
    const month = fmt_(new Date(), 'yyyy-MM'), day = fmt_(new Date(), 'dd');
    const lock = LockService.getScriptLock();
    const locked = lock.tryLock(3000);
    try {
      const m = JSON.parse(props.getProperty('USAGE_M_' + month) || '{}');
      const s = m[source] || (m[source] = { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });
      s.calls++; s.input += input; s.output += output; s.cacheRead += cacheRead; s.cacheWrite += cacheWrite;
      s.cost = Math.round((s.cost + cost) * 1e6) / 1e6;
      props.setProperty('USAGE_M_' + month, JSON.stringify(m));
      const d = JSON.parse(props.getProperty('USAGE_D_' + month) || '{}');
      d[day] = Math.round(((d[day] || 0) + cost) * 1e6) / 1e6;
      props.setProperty('USAGE_D_' + month, JSON.stringify(d));
      todaySpend = d[day];
      const t = JSON.parse(props.getProperty('USAGE_TODAY') || '{}');
      const todayKey = today_();
      const bySrc = t.date === todayKey ? t.src : {};
      const bs = bySrc[source] || (bySrc[source] = { calls: 0, cost: 0 });
      bs.calls++; bs.cost = Math.round((bs.cost + cost) * 1e6) / 1e6;
      props.setProperty('USAGE_TODAY', JSON.stringify({ date: todayKey, src: bySrc }));
    } finally { if (locked) lock.releaseLock(); }
    checkSpend_(todaySpend);
  } catch (e) { /* never let accounting break a feature */ }
}

// ---------------------------------------------------------------------------
// Unusual-spend alert
// ---------------------------------------------------------------------------

/** Average daily AI cost over the previous 14 days that had any use (today excluded); null if under 3 such days. */
function usualDailySpend_() {
  const now = new Date();
  const cache = {};
  const costs = [];
  for (let i = 1; i <= 14; i++) {
    const dt = new Date(now.getTime() - i * 864e5);
    const mk = fmt_(dt, 'yyyy-MM');
    if (!cache[mk]) cache[mk] = JSON.parse(prop_('USAGE_D_' + mk, '{}'));
    const c = cache[mk][fmt_(dt, 'dd')];
    if (c) costs.push(c);
  }
  if (costs.length < 3) return null;
  return costs.reduce((a, b) => a + b, 0) / costs.length;
}

/**
 * The day's alert level in dollars. SPEND_ALERT is "auto" (default: 3× the usual day, at least $1, or $2 until
 * there are a few days of history), "off", or a fixed dollar amount.
 */
function spendAlertAt_() {
  const setting = prop_('SPEND_ALERT', 'auto');
  if (setting === 'off') return null;
  if (setting !== 'auto' && Number(setting) > 0) return Number(setting);
  const usual = usualDailySpend_();
  return usual === null ? 2 : Math.max(1, Math.round(usual * 3 * 100) / 100);
}

/** Alerts once when today's spend passes the alert level, and once more if it reaches 3× that (something runaway). */
function checkSpend_(todaySpend) {
  const at = spendAlertAt_();
  if (!at || !todaySpend || todaySpend < at) return;
  const level = todaySpend >= at * 3 ? 2 : 1;
  const props = scriptProps_();
  const sent = String(props.getProperty('SPEND_ALERTED') || '');
  const key = today_() + ':' + level;
  if (sent === key || (level === 1 && sent === today_() + ':2')) return;
  props.setProperty('SPEND_ALERTED', key);
  const t = JSON.parse(prop_('USAGE_TODAY', '{}'));
  const top = Object.keys(t.src || {}).map(k => ({ k: k, c: t.src[k] })).sort((a, b) => b.c.cost - a.c.cost)[0];
  const usual = usualDailySpend_();
  const money = (v) => '$' + v.toFixed(2);
  const body = 'About ' + money(todaySpend) + ' of AI used today' + (usual !== null ? ' (a usual day is about ' + money(usual) + ')' : '') + '.' +
    (top ? ' Most from ' + (SOURCES[top.k] || { label: top.k }).label.toLowerCase() + ': ' + money(top.c.cost) + ' over ' + top.c.calls + ' request' + (top.c.calls === 1 ? '' : 's') + '.' : '') +
    ' Settings → Usage & cost has the details.';
  const title = level === 2 ? '💸 AI spending is still climbing' : '💸 Unusually high AI spend today';
  try { notify_(title, body, { url: './?tab=settings', tag: 'spend' }); } catch (e) { /* push not set up */ }
  try {
    const to = reportTo_();
    if (to) GmailApp.sendEmail(to, 'Wilma: ' + title.replace(/^\S+\s/, ''), body + '\n\nIf this looks wrong, check Settings, or set a monthly spend limit in the Anthropic Console (Settings → Limits).\n' + prop_('BOARD_URL', ''), { name: 'Wilma' });
  } catch (e) { /* email quota */ }
  try { log_('wilma', 'spend-alert', '', body); } catch (e) { /* sheet unavailable */ }
}

function spendStatus_() {
  const t = JSON.parse(prop_('USAGE_TODAY', '{}'));
  const today = t.date === today_() ? Object.keys(t.src).reduce((a, k) => a + t.src[k].cost, 0) : 0;
  return { setting: prop_('SPEND_ALERT', 'auto'), alertAt: spendAlertAt_(), usual: usualDailySpend_(), today: today };
}

function usageSummary_() {
  const now = new Date();
  const month = fmt_(now, 'yyyy-MM');
  const prev = fmt_(new Date(now.getFullYear(), now.getMonth() - 1, 15), 'yyyy-MM');
  const read = (k) => JSON.parse(prop_(k, '{}'));
  const cur = read('USAGE_M_' + month), last = read('USAGE_M_' + prev);
  const sum = (m) => Object.keys(m).reduce((t, k) => t + (m[k].cost || 0), 0);
  const day = Number(fmt_(now, 'd'));
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const total = sum(cur);
  const bySource = Object.keys(cur).map(k => Object.assign({ source: k, label: (SOURCES[k] || { label: k }).label,
    group: (SOURCES[k] || SOURCES.other).group }, cur[k])).sort((a, b) => b.cost - a.cost);
  // daily totals for the last 30 days
  const daily = [];
  const dCur = read('USAGE_D_' + month), dPrev = read('USAGE_D_' + prev);
  for (let i = 29; i >= 0; i--) {
    const dt = new Date(now.getTime() - i * 864e5);
    const mk = fmt_(dt, 'yyyy-MM'), dk = fmt_(dt, 'dd');
    const src = mk === month ? dCur : mk === prev ? dPrev : {};
    daily.push({ date: fmt_(dt), cost: src[dk] || 0 });
  }
  return {
    month: month, total: total, lastMonth: sum(last), projected: day ? total / day * daysInMonth : total,
    bySource: bySource, daily: daily, trackingSince: prop_('USAGE_SINCE', '')
  };
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

function settings_() {
  const models = {};
  Object.keys(MODEL_GROUPS).forEach(g => { models[g] = modelFor_(Object.keys(SOURCES).find(s => SOURCES[s].group === g)); });
  return {
    usage: usageSummary_(),
    models: models, modelGroups: MODEL_GROUPS,
    prefs: {
      briefingHour: Number(prop_('BRIEFING_HOUR', '6')), eveningHour: eveningHour_(),
      quietStart: Number(prop_('QUIET_START', '22')), quietEnd: Number(prop_('QUIET_END', '7')),
      reminderMinutes: Number(prop_('REMINDER_MINUTES', '15')), leaveAlert: leaveAlertMin_(), airportHours: Number(prop_('AIRPORT_HOURS', '2.5')),
      skipPromotions: prop_('SKIP_PROMOTIONS', 'false') === 'true',
      emailFromMeOnly: prop_('EMAIL_FROM_ME_ONLY', 'false') === 'true',
      weeklyEmail: prop_('WEEKLY_EMAIL', 'false') === 'true',
      textSuggestions: prop_('TEXT_SUGGESTIONS', 'true') === 'true',
      travelGround: prop_('TRAVEL_GROUND', 'either')
    },
    backup: {
      last: prop_('LAST_BACKUP', ''),
      url: prop_('BACKUP_SHEET_ID', '') ? 'https://docs.google.com/spreadsheets/d/' + prop_('BACKUP_SHEET_ID', '') : ''
    },
    spend: spendStatus_(),
    workSchedule: safe_(workSchedule_, null),
    automations: { state: automations_(), list: AUTOMATIONS },
    email: {
      reportTo: addressesIn_(reportTo_()), mine: addressesIn_(prop_('TRUSTED_SENDERS', '')),
      allowed: allowedSenders_(), recent: recentSenders_()
    },
    maps: safe_(mapsStatus_, null),
    health: healthSummary_()
  };
}

/** Adds or removes one address in a comma-separated Script Property list. */
function editAddressList_(key, add, remove, allowDomains) {
  let list = String(prop_(key, '')).split(/[,;\s]+/).map(x => x.trim().toLowerCase().replace(/^<|>$/g, '')).filter(x => x.indexOf('@') >= 0);
  if (add) {
    const a = String(add).trim().toLowerCase().replace(/^<|>$/g, '');
    const ok = /^[^\s@<>,;]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(a) || (allowDomains && /^@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(a));
    if (!ok) throw new Error(allowDomains ? 'Enter an email address, or @domain.com for everyone at a domain' : 'Enter a full email address');
    if (list.indexOf(a) < 0) list.push(a);
  }
  if (remove) list = list.filter(x => x !== String(remove).toLowerCase());
  if (list.join(',').length > 4000) throw new Error('That list is full');
  scriptProps_().setProperty(key, list.join(','));
}

function saveSettings_(p) {
  applyModelMigration_();   // make sure the one-time switch can never overwrite a choice made here
  const props = scriptProps_();
  if (p.models) Object.keys(p.models).forEach(g => {
    if (MODEL_GROUPS[g] && MODEL_CHOICES.indexOf(p.models[g]) >= 0) props.setProperty('MODEL_' + g, p.models[g]);
  });
  const pr = p.prefs || {};
  const clamp = (v, lo, hi) => Math.min(Math.max(Math.round(Number(v)), lo), hi);
  if (pr.quietStart !== undefined) props.setProperty('QUIET_START', String(clamp(pr.quietStart, 0, 23)));
  if (pr.quietEnd !== undefined) props.setProperty('QUIET_END', String(clamp(pr.quietEnd, 0, 23)));
  if (pr.reminderMinutes !== undefined) props.setProperty('REMINDER_MINUTES', String(clamp(pr.reminderMinutes, 5, 120)));
  if (pr.leaveAlert !== undefined && LEAVE_ALERT_CHOICES.indexOf(Number(pr.leaveAlert)) >= 0) props.setProperty('LEAVE_ALERT_MIN', String(Number(pr.leaveAlert)));
  if (pr.airportHours !== undefined) props.setProperty('AIRPORT_HOURS', String(Math.min(Math.max(Number(pr.airportHours) || 2.5, 1), 5)));
  if (pr.skipPromotions !== undefined) props.setProperty('SKIP_PROMOTIONS', pr.skipPromotions ? 'true' : 'false');
  if (pr.emailFromMeOnly !== undefined) props.setProperty('EMAIL_FROM_ME_ONLY', pr.emailFromMeOnly ? 'true' : 'false');
  if (pr.weeklyEmail !== undefined) props.setProperty('WEEKLY_EMAIL', pr.weeklyEmail ? 'true' : 'false');
  if (pr.textSuggestions !== undefined) props.setProperty('TEXT_SUGGESTIONS', pr.textSuggestions ? 'true' : 'false');
  if (pr.travelGround !== undefined && GROUND_OPTIONS.indexOf(pr.travelGround) >= 0) props.setProperty('TRAVEL_GROUND', pr.travelGround);
  if (pr.spendAlert !== undefined) {
    const v = String(pr.spendAlert);
    if (v === 'auto' || v === 'off' || (Number(v) > 0 && Number(v) <= 1000)) props.setProperty('SPEND_ALERT', v);
  }
  if (p.automations) saveAutomations_(p.automations);
  const em = p.email || {};
  if (em.addMine || em.removeMine) {
    editAddressList_('TRUSTED_SENDERS', em.addMine, em.removeMine, false);
    if (em.addMine) log_('me', 'trust-sender', '', em.addMine);
  }
  if (em.addAllowed || em.removeAllowed) editAddressList_('ALLOWED_SENDERS', em.addAllowed, em.removeAllowed, true);
  if (pr.eveningHour !== undefined && Number(pr.eveningHour) !== eveningHour_()) setEveningHour_(pr.eveningHour);
  if (pr.briefingHour !== undefined && Number(pr.briefingHour) !== Number(prop_('BRIEFING_HOUR', '6'))) {
    const h = clamp(pr.briefingHour, 4, 11);
    props.setProperty('BRIEFING_HOUR', String(h));
    ScriptApp.getProjectTriggers().forEach(t => {
      if (['dailyBriefing', 'scanCalendar'].indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
    });
    ensureTriggers_();
  }
  return settings_();
}

// ---------------------------------------------------------------------------
// Automatic tasks & alerts: each can be switched off in Settings (AUTOMATIONS, all on by default)
// ---------------------------------------------------------------------------

const AUTOMATIONS = [
  { key: 'taskTimeAlerts',   group: 'Tasks', label: 'Timed task reminders', hint: 'A notification at a task\'s time (or the heads-up you chose)' },
  { key: 'travelCalendar',   group: 'Travel', label: 'Add bookings to the calendar', hint: 'Flights, hotel check-ins, car pick-ups' },
  { key: 'travelCheckin',    group: 'Travel', label: 'Check-in reminder', hint: 'Notification 24 hours before each flight' },
  { key: 'travelLeave',      group: 'Travel', label: 'Time-to-leave alert', hint: 'When to head to the airport or station' },
  { key: 'eventLeave',       group: 'Travel', label: 'Leave-by alerts for events', hint: 'For events with an address: when to leave, using Google Maps drive time with traffic' },
  { key: 'travelGroundPush', group: 'Travel', label: 'Ride / parking reminder', hint: 'Notification the day before if the booking task is still open' },
  { key: 'parkingPrompt',    group: 'Travel', label: 'Ask where I parked', hint: 'At the airport, if no spot is saved yet' },
  { key: 'parkingReturn',    group: 'Travel', label: 'Parking spot on the way home', hint: '60 minutes before you need the car' },
  { key: 'rideHome',         group: 'Travel', label: 'Ride-home reminder', hint: 'As your return flight lands, when you took an Uber/Lyft' },
  { key: 'travelHeadsup',    group: 'Travel', label: 'Trip in 3 days', hint: 'Heads-up notification' },
  { key: 'travelPrepTasks',  group: 'Travel', label: 'Other trip prep tasks', hint: 'E.g. check passport, arrange pet care, from booking emails' },
  { key: 'giftTasks',        group: 'People & dates', label: 'Birthday & anniversary gift tasks', hint: '10 days ahead' },
  { key: 'dateAlerts',       group: 'People & dates', label: 'Birthday & anniversary notifications', hint: '10 and 3 days ahead, and on the day' },
  { key: 'renewalTasks',     group: 'People & dates', label: 'Renewal tasks for expiry dates', hint: '60 days ahead (passport, insurance…)' },
  { key: 'renewalAlerts',    group: 'People & dates', label: 'Expiry notifications', hint: '60 and 14 days ahead, and on the day' },
  { key: 'otherDateAlerts',  group: 'People & dates', label: 'Other date notifications', hint: 'A week before and on the day' },
  { key: 'calendarPrep',     group: 'Planning', label: 'Prep tasks from your calendar', hint: 'Agendas, RSVPs, gifts for upcoming events' },
  { key: 'decisionBriefs',   group: 'Planning', label: 'Automatic decision briefs', hint: 'For decisions due within 5 days' }
];

function automations_() {
  let s = {};
  try { s = JSON.parse(prop_('AUTOMATIONS', '{}')) || {}; } catch (e) { s = {}; }
  const out = {};
  AUTOMATIONS.forEach(a => { out[a.key] = s[a.key] !== false; });
  return out;
}
/** Whether an automatic task / alert type is on (default on). */
function auto_(key) { return automations_()[key] !== false; }

function saveAutomations_(changes) {
  const cur = automations_();
  Object.keys(changes || {}).forEach(k => { if (k in cur) cur[k] = !!changes[k]; });
  scriptProps_().setProperty('AUTOMATIONS', JSON.stringify(cur));
  return cur;
}
