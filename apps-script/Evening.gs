/**
 * Evening wind-down: each evening Wilma prepares tomorrow (first commitment and leave time, outfit from
 * tomorrow's forecast + locations + wardrobe, bag checklist, things to do tonight, tasks due) and sends one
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
    required: ['headline', 'firstCommitment', 'leaveBy', 'outfit', 'bag', 'tonight', 'dueTomorrow'],
    properties: {
      headline: { type: 'string', description: 'One or two calm sentences: the shape of tomorrow.' },
      firstCommitment: { type: 'string', description: 'e.g. "9:00 AM Team standup (Office)", or empty if none.' },
      leaveBy: { type: 'string', description: 'Rough leave-home time for the first in-person commitment, e.g. "8:20 AM", or empty. No traffic data: estimate sensibly.' },
      outfit: {
        type: 'object', additionalProperties: false, required: ['summary', 'items'],
        properties: {
          summary: { type: 'string' },
          items: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['item', 'note'], properties: { item: { type: 'string' }, note: { type: 'string' } } } }
        }
      },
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
      prep.weather ? prep.weather.emoji + ' ' + prep.weather.high + '°/' + prep.weather.low + '° · ' + d.outfit.summary : d.outfit.summary,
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
  const events = upcomingEvents_(3).filter(e => e.date === date)
    .map(e => ({ title: e.title, time: e.allDay ? 'all day' : e.time + (e.endTime ? '–' + e.endTime : ''), location: e.location, calendar: e.calendar }));
  const open = readTasks_().filter(t => t.status !== 'done' && !(t.snoozeUntil && t.snoozeUntil > date));
  const due = open.filter(t => t.due && t.due <= date).map(taskForPrompt_);
  const focus = open.filter(t => t.focus).map(t => t.title);
  const trips = safe_(() => upcomingTrips_().filter(t => t.startDate === date || (t.segments || []).some(s => s.startDate === date))
    .map(t => ({ name: t.name, bookings: t.segments.filter(s => s.startDate === date).map(s => s.title + ' ' + (s.startTime || '')) })), []);
  const prompt = [
    'It is ' + fmt_(new Date(), 'EEEE h:mm a') + '. Prepare the user\'s evening wind-down for TOMORROW (' + date + ', ' +
      fmt_(new Date(date + 'T12:00:00'), 'EEEE') + '). The goal: they can switch off tonight knowing tomorrow is handled.',
    '- Outfit: from tomorrow\'s forecast (feels-like, rain, wind) at tomorrow\'s locations, the dress code for each location type,',
    '  their comfort feedback, and items from WARDROBE by name. They may lay it out tonight, so be decisive.',
    '- Bag: concrete items to pack tonight, prompted by the weather and tomorrow\'s events (e.g. gym class, offsite, flight).',
    '- Tonight: only genuinely useful small prep. Keep everything short.',
    '', 'TOMORROW\'S CALENDAR: ' + JSON.stringify(events),
    'TOMORROW\'S LOCATIONS & WEATHER (°' + prefs.unit + '): ' + JSON.stringify(weather),
    'DRESS CODES & COMFORT: ' + JSON.stringify({ work: prefs.workStyle, workFromHome: prefs.wfhStyle || 'comfortable, video-call ready', personal: prefs.personalStyle, notes: prefs.style, runs: prefs.runs }),
    'COMFORT FEEDBACK: ' + JSON.stringify(safe_(() => weatherFeedback_().slice(-10), [])),
    'WARDROBE (use = work / play / both: pick items that match tomorrow\'s work or personal plans): ' + JSON.stringify(safe_(wardrobeForPrompt_, [])),
    'TASKS DUE TOMORROW OR OVERDUE: ' + JSON.stringify(due),
    'FOCUS TASKS: ' + JSON.stringify(focus),
    'TRAVEL TOMORROW: ' + JSON.stringify(trips)
  ].join('\n');
  const data = callClaude_(systemPrompt_(), [{ type: 'text', text: prompt }], eveningSchema_(), 6000, 'evening');
  const w0 = weather[0] || null;
  const prep = { date: date, generatedAt: nowIso_(), data: data,
    weather: w0 ? { emoji: w0.emoji, conditions: w0.conditions, high: w0.high, low: w0.low, rainChance: w0.rainChance, unit: prefs.unit, locations: weather.map(w => w.name) } : null };
  scriptProps_().setProperty('EVENING_PREP', JSON.stringify(prep));
  log_('wilma', 'evening', '', 'Evening prep for ' + date);
  return prep;
}

/** Latest prep that is for today or tomorrow (useful on the board until the day is over). */
function eveningPrepLatest_() {
  const p = JSON.parse(prop_('EVENING_PREP', 'null'));
  if (!p) return null;
  return p.date >= today_() ? p : null;
}
