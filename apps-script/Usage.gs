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
  outfit:          { label: 'Outfit advice',      group: 'outfit' },
  selfie:          { label: 'Outfit photo reviews', group: 'outfit' },
  ask:             { label: 'Ask Wilma',          group: 'ask' },
  decision:        { label: 'Decision briefs',    group: 'decisions' },
  packing:         { label: 'Packing lists',      group: 'background' },
  maintenance:     { label: 'Maintenance setup',  group: 'background' },
  texts:           { label: 'Text suggestions',   group: 'background' },
  test:            { label: 'Tests',              group: 'background' },
  other:           { label: 'Other',              group: 'background' }
};
const MODEL_GROUPS = {
  email:      'Email processing',
  briefings:  'Briefings & evening wind-down',
  outfit:     'Outfit advice & photo reviews',
  ask:        'Ask Wilma',
  decisions:  'Decision briefs',
  background: 'Packing, maintenance & calendar prep'
};
const MODEL_CHOICES = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'];

/** One-time switch requested by the user (Dec 2026): email + background jobs to Balanced (Sonnet 5.5). */
let modelMigrationChecked_ = false;
function applyModelMigration_() {
  if (modelMigrationChecked_) return;
  modelMigrationChecked_ = true;
  const props = PropertiesService.getScriptProperties();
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
    const p = priceFor_(model);
    const input = Number(usage.input_tokens) || 0, output = Number(usage.output_tokens) || 0;
    const cacheRead = Number(usage.cache_read_input_tokens) || 0, cacheWrite = Number(usage.cache_creation_input_tokens) || 0;
    const cost = (input * p[0] + output * p[1] + cacheRead * p[2] + cacheWrite * p[3]) / 1e6;
    const props = PropertiesService.getScriptProperties();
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
    } finally { if (locked) lock.releaseLock(); }
  } catch (e) { /* never let accounting break a feature */ }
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
      reminderMinutes: Number(prop_('REMINDER_MINUTES', '15')), airportHours: Number(prop_('AIRPORT_HOURS', '2.5')),
      skipPromotions: prop_('SKIP_PROMOTIONS', 'false') === 'true',
      emailFromMeOnly: prop_('EMAIL_FROM_ME_ONLY', 'false') === 'true',
      weeklyEmail: prop_('WEEKLY_EMAIL', 'false') === 'true',
      textSuggestions: prop_('TEXT_SUGGESTIONS', 'true') === 'true'
    },
    backup: {
      last: prop_('LAST_BACKUP', ''),
      url: prop_('BACKUP_SHEET_ID', '') ? 'https://docs.google.com/spreadsheets/d/' + prop_('BACKUP_SHEET_ID', '') : ''
    },
    health: healthSummary_()
  };
}

function saveSettings_(p) {
  applyModelMigration_();   // make sure the one-time switch can never overwrite a choice made here
  const props = PropertiesService.getScriptProperties();
  if (p.models) Object.keys(p.models).forEach(g => {
    if (MODEL_GROUPS[g] && MODEL_CHOICES.indexOf(p.models[g]) >= 0) props.setProperty('MODEL_' + g, p.models[g]);
  });
  const pr = p.prefs || {};
  const clamp = (v, lo, hi) => Math.min(Math.max(Math.round(Number(v)), lo), hi);
  if (pr.quietStart !== undefined) props.setProperty('QUIET_START', String(clamp(pr.quietStart, 0, 23)));
  if (pr.quietEnd !== undefined) props.setProperty('QUIET_END', String(clamp(pr.quietEnd, 0, 23)));
  if (pr.reminderMinutes !== undefined) props.setProperty('REMINDER_MINUTES', String(clamp(pr.reminderMinutes, 5, 120)));
  if (pr.airportHours !== undefined) props.setProperty('AIRPORT_HOURS', String(Math.min(Math.max(Number(pr.airportHours) || 2.5, 1), 5)));
  if (pr.skipPromotions !== undefined) props.setProperty('SKIP_PROMOTIONS', pr.skipPromotions ? 'true' : 'false');
  if (pr.emailFromMeOnly !== undefined) props.setProperty('EMAIL_FROM_ME_ONLY', pr.emailFromMeOnly ? 'true' : 'false');
  if (pr.weeklyEmail !== undefined) props.setProperty('WEEKLY_EMAIL', pr.weeklyEmail ? 'true' : 'false');
  if (pr.textSuggestions !== undefined) props.setProperty('TEXT_SUGGESTIONS', pr.textSuggestions ? 'true' : 'false');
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
