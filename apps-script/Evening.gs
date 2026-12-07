/**
 * Evening wind-down: each evening Wilma prepares tomorrow (first commitment and leave time, tomorrow's wear
 * category and weather flags, bag checklist, things to do tonight, tasks due) and sends one
 * notification. The board's Tomorrow screen also has a brain-dump box (handled by Ask Wilma).
 */

function eveningHour_() { return Math.min(Math.max(Number(prop_('EVENING_HOUR', '20')), 15), 23); }

function setEveningHour_(h) {
  const hour = Math.min(Math.max(Math.round(Number(h)), 15), 23);
  scriptProps_().setProperty('EVENING_HOUR', String(hour));
  ScriptApp.getProjectTriggers().forEach(t => { if (t.getHandlerFunction() === 'eveningPrep') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('eveningPrep').timeBased().everyDays(1).atHour(hour).create();
  return hour;
}

function tomorrowDate_() { return fmt_(new Date(Date.now() + 864e5)); }

/** The user's locations for a given date (weekday schedule; today's manual pick applies to today only). */
function locationsForDate_(dateStr) {
  const prefs = weatherPrefs_();
  if (dateStr === today_()) return todayLocations_(prefs);
  const dow = new Date(dateStr + 'T12:00:00').getDay();
  const scheduled = prefs.locations.filter(l => (l.days || []).indexOf(dow) >= 0);
  return scheduled.length ? scheduled : prefs.locations.slice(0, 1);
}

function eveningSchema_() {
  return {
    type: 'object', additionalProperties: false,
    required: ['headline', 'firstCommitment', 'leaveBy', 'bag', 'tonight', 'dueTomorrow'],
    properties: {
      headline: { type: 'string', description: 'One or two calm, factual sentences: the key confirmed items tomorrow (first timed commitment, what is due, travel, weather). No judgement of how busy or free the day is.' },
      firstCommitment: { type: 'string', description: 'e.g. "9:00 AM Team standup (Office)", or empty if none.' },
      leaveBy: { type: 'string', description: 'Leave-home time for the first in-person commitment, only when TOMORROW\'S CALENDAR gives a leaveBy for it (from Google Maps), e.g. "8:20 AM". Otherwise empty: do not guess.' },
      bag: { type: 'array', items: { type: 'string' }, description: 'Things to pack in the bag tonight (umbrella, gym kit, charger, documents for a meeting...).' },
      tonight: { type: 'array', items: { type: 'string' }, description: 'Small things to do this evening so tomorrow runs smoothly (charge X, sign form, set out Y). Empty if none.' },
      dueTomorrow: { type: 'array', items: { type: 'string' }, description: 'Tasks due tomorrow or overdue that matter most, short.' }
    }
  };
}

function eveningPrep() {
  runJob_('eveningPrep', () => {
    const prep = buildEveningPrep_();
    const d = prep.data;
    const lines = [d.firstCommitment ? 'First: ' + d.firstCommitment + (d.leaveBy ? ' · leave ' + d.leaveBy : '') : '',
      prep.wear ? prep.wear.line : '',
      d.bag.length ? '🎒 ' + d.bag.slice(0, 3).join(', ') : ''].filter(Boolean);
    try { notify_('🌙 Tomorrow is handled', lines.join('\n'), { url: './?tab=tomorrow', tag: 'evening' }); } catch (e) { /* push not set up */ }
  });
}

function buildEveningPrep_() {
  const date = tomorrowDate_();
  const prefs = safe_(weatherPrefs_, { locations: [] });
  const locs = safe_(() => locationsForDate_(date), []);
  const weather = locs.map(l => safe_(() => {
    const fc = forecast_(l.lat, l.lon, prefs.unit, 3);
    return Object.assign({ name: l.name, type: l.type, notes: l.notes }, summarizeDay_(fc, 1));
  }, null)).filter(Boolean);
  const wear = wearForDate_(date);
  const evAll = upcomingEvents_(3);
  const drives = safe_(() => briefingDrives_(evAll, date), {});
  const events = evAll.filter(e => e.date === date)
    .map(e => {
      const d = drives[e.id + '|' + e.start];
      return Object.assign({ title: e.title, time: e.allDay ? 'all day' : e.time + (e.endTime ? '–' + e.endTime : ''), location: e.location, calendar: e.calendar },
        d ? { drive: d.minutes + ' min from ' + d.from + ' (Google Maps)', leaveBy: d.leaveBy } : {});
    });
  const open = readTasks_().filter(t => t.status !== 'done' && !(t.snoozeUntil && t.snoozeUntil > date));
  const due = open.filter(t => t.due && t.due <= date).map(taskForPrompt_);
  const focus = open.filter(t => t.focus).map(t => t.title);
  const trips = safe_(() => upcomingTrips_().filter(t => t.startDate === date || (t.segments || []).some(s => s.startDate === date))
    .map(t => ({ name: t.name, bookings: t.segments.filter(s => s.startDate === date).map(s => s.title + ' ' + (s.startTime || '')) })), []);
  const prompt = [
    'It is ' + fmt_(new Date(), 'EEEE h:mm a') + '. Prepare the user\'s evening wind-down for TOMORROW (' + date + ', ' +
      fmt_(new Date(date + 'T12:00:00'), 'EEEE') + '). The goal: they can switch off tonight knowing tomorrow is handled.',
    '- Bag: concrete items to pack tonight, prompted by the weather (WEAR: category + flags, e.g. rainy = umbrella,',
    '  bright/sunny = sunglasses) and tomorrow\'s events (e.g. gym class, offsite, flight). Do not describe an outfit.',
    '- Tonight: only genuinely useful small prep. Keep everything short.',
    FACTS_ONLY_RULE,
    '', 'TOMORROW\'S CALENDAR: ' + JSON.stringify(events),
    'SUGGESTIONS THE USER REMOVED BEFORE (not relevant to them: do not suggest these or anything similar): ' + JSON.stringify(eveningSkips_()),
    'TOMORROW\'S LOCATIONS & WEATHER (°' + prefs.unit + '): ' + JSON.stringify(weather),
    'WEAR TOMORROW: ' + JSON.stringify(wear ? { category: wear.label, flags: wear.flags } : null),
    'TASKS DUE TOMORROW OR OVERDUE: ' + JSON.stringify(due),
    'FOCUS TASKS: ' + JSON.stringify(focus),
    'TRAVEL TOMORROW: ' + JSON.stringify(trips)
  ].join('\n');
  const data = callClaude_(systemPrompt_(), [{ type: 'text', text: prompt }], eveningSchema_(), 6000, 'evening');
  const w0 = weather[0] || null;
  const prep = { date: date, generatedAt: nowIso_(), data: data, wear: wear,
    weather: w0 ? { emoji: w0.emoji, conditions: w0.conditions, high: w0.high, low: w0.low, rainChance: w0.rainChance, unit: prefs.unit, locations: weather.map(w => w.name) } : null };
  scriptProps_().setProperty('EVENING_PREP', JSON.stringify(prep));
  log_('wilma', 'evening', '', 'Evening prep for ' + date);
  return prep;
}

/** Bag / tonight items the user deleted: kept (last 25) so future preps stop suggesting them. */
function eveningSkips_() {
  try { return JSON.parse(prop_('EVENING_SKIPS', '[]')) || []; } catch (e) { return []; }
}

/** The user edited tonight's bag or tonight list on the board. */
function editEveningList_(list, items, removed) {
  if (list !== 'bag' && list !== 'tonight') throw new Error('Unknown list');
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const prep = JSON.parse(scriptProps_().getProperty('EVENING_PREP') || 'null');
    if (!prep || prep.date < today_()) throw new Error('No evening prep to edit');
    prep.data[list] = (Array.isArray(items) ? items : []).map(x => String(x || '').trim().slice(0, 200)).filter(Boolean).slice(0, 20);
    scriptProps_().setProperty('EVENING_PREP', JSON.stringify(prep));
    const gone = (Array.isArray(removed) ? removed : []).map(x => String(x || '').trim().slice(0, 120)).filter(Boolean);
    if (gone.length) {
      const skips = eveningSkips_().filter(x => gone.indexOf(x) < 0).concat(gone).slice(-25);
      scriptProps_().setProperty('EVENING_SKIPS', JSON.stringify(skips));
    }
    return prep;
  } finally { lock.releaseLock(); }
}

/** Latest prep that is for today or tomorrow (useful on the board until the day is over). */
function eveningPrepLatest_() {
  const p = JSON.parse(prop_('EVENING_PREP', 'null'));
  if (!p) return null;
  return p.date >= today_() ? p : null;
}
