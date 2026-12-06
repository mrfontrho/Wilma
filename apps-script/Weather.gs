/**
 * Weather & what to wear.
 * Forecasts come from Open-Meteo (free, no account or key). Clothing advice is written by Claude,
 * tailored to the user's stated preferences, their feedback history ("too cold" / "just right" /
 * "too warm" in given conditions) and today's calendar.
 *
 * Stored in Script Properties:
 *   WEATHER_PREFS     { location:{name,lat,lon}, unit:'F'|'C', runs:'cold'|'neutral'|'warm', style, wardrobe }
 *   WEATHER_FEEDBACK  [ { date, rating, note, feelsLow, feelsHigh, conditions, wind, outfit } ]  (last 40)
 *   WEATHER_OUTFIT    { date, generatedAt, outfit, weather }  (today's recommendation)
 */

const WMO = {
  0: ['Clear', '☀️'], 1: ['Mostly clear', '🌤️'], 2: ['Partly cloudy', '⛅'], 3: ['Overcast', '☁️'],
  45: ['Fog', '🌫️'], 48: ['Freezing fog', '🌫️'],
  51: ['Light drizzle', '🌦️'], 53: ['Drizzle', '🌦️'], 55: ['Heavy drizzle', '🌧️'],
  56: ['Freezing drizzle', '🌧️'], 57: ['Freezing drizzle', '🌧️'],
  61: ['Light rain', '🌦️'], 63: ['Rain', '🌧️'], 65: ['Heavy rain', '🌧️'],
  66: ['Freezing rain', '🌧️'], 67: ['Freezing rain', '🌧️'],
  71: ['Light snow', '🌨️'], 73: ['Snow', '🌨️'], 75: ['Heavy snow', '❄️'], 77: ['Snow grains', '🌨️'],
  80: ['Showers', '🌦️'], 81: ['Showers', '🌧️'], 82: ['Heavy showers', '⛈️'],
  85: ['Snow showers', '🌨️'], 86: ['Heavy snow showers', '❄️'],
  95: ['Thunderstorms', '⛈️'], 96: ['Thunderstorms with hail', '⛈️'], 99: ['Thunderstorms with hail', '⛈️']
};
function wmo_(code) { return WMO[code] || ['Unknown', '🌡️']; }

function weatherPrefs_() {
  const p = JSON.parse(prop_('WEATHER_PREFS', '{}'));
  const prefs = Object.assign({ unit: 'F', runs: 'neutral', style: '', workStyle: '', wfhStyle: '', personalStyle: '', wardrobe: '', locations: [] }, p);
  if (!prefs.locations.length && p.location) {          // upgrade from the single-location version
    prefs.locations = [{ id: 'home', name: p.location.name, lat: p.location.lat, lon: p.location.lon, type: 'personal', days: [0, 1, 2, 3, 4, 5, 6], notes: '' }];
  }
  prefs.location = prefs.locations[0] || null;
  return prefs;
}

const LOCATION_TYPES = ['personal', 'work', 'wfh'];   // wfh = working from home

function cleanLocation_(l, i) {
  if (!l || !isFinite(Number(l.lat)) || !isFinite(Number(l.lon))) return null;
  const days = Array.isArray(l.days) ? l.days.map(Number).filter(d => d >= 0 && d <= 6) : [];
  return {
    id: String(l.id || ('loc' + Utilities.getUuid().slice(0, 6))).slice(0, 20),
    name: String(l.name || 'Location ' + (i + 1)).slice(0, 100),
    lat: Math.round(Number(l.lat) * 1000) / 1000, lon: Math.round(Number(l.lon) * 1000) / 1000,
    type: LOCATION_TYPES.indexOf(l.type) >= 0 ? l.type : 'personal',
    days: Array.from(new Set(days)).sort(),
    notes: String(l.notes || '').slice(0, 300)
  };
}

function saveWeatherPrefs_(p) {
  const cur = weatherPrefs_();
  ['unit', 'runs', 'style', 'workStyle', 'wfhStyle', 'personalStyle', 'wardrobe'].forEach(k => { if (p[k] !== undefined) cur[k] = String(p[k]).slice(0, 2000); });
  if (cur.unit !== 'C') cur.unit = 'F';
  if (['cold', 'neutral', 'warm'].indexOf(cur.runs) < 0) cur.runs = 'neutral';
  if (Array.isArray(p.locations)) {
    cur.locations = p.locations.slice(0, 8).map(cleanLocation_).filter(Boolean);
  } else if (p.location) {
    const loc = cleanLocation_(Object.assign({ id: 'home', type: 'personal', days: [0, 1, 2, 3, 4, 5, 6] }, p.location), 0);
    if (loc) { if (cur.locations.length) cur.locations[0] = Object.assign(cur.locations[0], { name: loc.name, lat: loc.lat, lon: loc.lon }); else cur.locations = [loc]; }
  }
  delete cur.location;
  const props = scriptProps_();
  props.setProperty('WEATHER_PREFS', JSON.stringify(cur));
  props.deleteProperty('WEATHER_OUTFIT');   // preferences changed: rewrite today's advice next time
  return weatherPrefs_();
}

/** Today's locations: a manual pick for today, else by weekday schedule, else the first location. */
function todayLocations_(prefs) {
  prefs = prefs || weatherPrefs_();
  const locs = prefs.locations;
  if (!locs.length) return [];
  const pick = JSON.parse(prop_('TODAY_LOCATIONS', 'null'));
  if (pick && pick.date === today_()) {
    const chosen = locs.filter(l => pick.ids.indexOf(l.id) >= 0);
    if (chosen.length) return chosen;
  }
  const dow = new Date().getDay();
  let scheduled = locs.filter(l => (l.days || []).indexOf(dow) >= 0);
  if (!scheduled.length) scheduled = [locs[0]];
  // The work schedule says where today's work happens: working from home swaps the office for home (as WFH),
  // and an office day swaps a WFH location for the office.
  const wd = safe_(() => workDayOn_(today_()), null);
  if (wd && wd.where === 'home' && scheduled.some(l => l.type === 'work')) {
    const wfh = locs.find(l => l.type === 'wfh') || Object.assign({}, locs.find(l => l.type === 'personal') || locs[0], { type: 'wfh' });
    scheduled = scheduled.filter(l => l.type !== 'work' && l.id !== wfh.id).concat([wfh]);
  } else if (wd && wd.where === 'home' && !scheduled.some(l => l.type === 'wfh')) {
    const home = scheduled.find(l => l.type === 'personal');
    if (home) scheduled = scheduled.map(l => (l === home ? Object.assign({}, l, { type: 'wfh' }) : l));
  } else if (wd && (wd.where === 'office' || wd.where === 'site') && scheduled.some(l => l.type === 'wfh') && !scheduled.some(l => l.type === 'work')) {
    const office = locs.find(l => l.type === 'work');
    if (office) scheduled = scheduled.filter(l => l.type !== 'wfh').concat([office]);
  }
  return scheduled;
}

function setTodayLocations_(ids) {
  const props = scriptProps_();
  props.setProperty('TODAY_LOCATIONS', JSON.stringify({ date: today_(), ids: (ids || []).map(String) }));
  props.deleteProperty('WEATHER_OUTFIT');
}

function fetchJson_(url) {
  const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('Weather service error ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 200));
  return JSON.parse(res.getContentText());
}

function geocode_(query) {
  const q = String(query || '').trim();
  if (q.length < 2) throw new Error('Type a town or city');
  const data = fetchJson_('https://geocoding-api.open-meteo.com/v1/search?count=6&language=en&format=json&name=' + encodeURIComponent(q));
  return (data.results || []).map(r => ({
    name: [r.name, r.admin1, r.country_code].filter(Boolean).join(', '),
    lat: r.latitude, lon: r.longitude
  }));
}

/** Raw Open-Meteo forecast. days: 1-16. */
function forecast_(lat, lon, unit, days) {
  const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + lat + '&longitude=' + lon +
    '&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,precipitation,is_day' +
    '&hourly=temperature_2m,apparent_temperature,precipitation_probability,precipitation,weather_code,wind_speed_10m,uv_index' +
    '&daily=weather_code,temperature_2m_max,temperature_2m_min,apparent_temperature_max,apparent_temperature_min,' +
    'precipitation_probability_max,precipitation_sum,snowfall_sum,wind_speed_10m_max,uv_index_max,sunrise,sunset' +
    '&timezone=auto&forecast_days=' + Math.min(Math.max(days || 3, 1), 16) +
    (unit === 'C' ? '&wind_speed_unit=kmh' : '&temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch');
  // Forecasts change slowly: reuse one for 15 minutes (faster screens, fewer requests)
  const cache = CacheService.getScriptCache();
  const key = 'fc_' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, url)).slice(0, 22);
  const hit = cache.get(key);
  if (hit) return JSON.parse(hit);
  const data = fetchJson_(url);
  try { cache.put(key, JSON.stringify(data), 900); } catch (e) { /* too large to cache: fine */ }
  return data;
}

/** Compact summary of one day: overall + morning / afternoon / evening. */
function summarizeDay_(fc, dayIndex) {
  const d = fc.daily, h = fc.hourly;
  const date = d.time[dayIndex];
  const parts = [['Morning', 7, 11], ['Afternoon', 12, 17], ['Evening', 18, 22]].map(([label, from, to]) => {
    const idx = h.time.map((t, i) => [t, i]).filter(([t]) => t.slice(0, 10) === date && Number(t.slice(11, 13)) >= from && Number(t.slice(11, 13)) <= to).map(([, i]) => i);
    if (!idx.length) return null;
    const avg = arr => Math.round(idx.reduce((s, i) => s + arr[i], 0) / idx.length);
    const max = arr => Math.max.apply(null, idx.map(i => arr[i] || 0));
    const codes = idx.map(i => h.weather_code[i]);
    const worst = Math.max.apply(null, codes);
    return {
      label: label, temp: avg(h.temperature_2m), feels: avg(h.apparent_temperature),
      rainChance: max(h.precipitation_probability), wind: Math.round(max(h.wind_speed_10m)),
      uv: Math.round(max(h.uv_index)), conditions: wmo_(worst)[0], emoji: wmo_(worst)[1]
    };
  }).filter(Boolean);
  return {
    date: date,
    conditions: wmo_(d.weather_code[dayIndex])[0], emoji: wmo_(d.weather_code[dayIndex])[1],
    high: Math.round(d.temperature_2m_max[dayIndex]), low: Math.round(d.temperature_2m_min[dayIndex]),
    feelsHigh: Math.round(d.apparent_temperature_max[dayIndex]), feelsLow: Math.round(d.apparent_temperature_min[dayIndex]),
    rainChance: d.precipitation_probability_max[dayIndex], precip: d.precipitation_sum[dayIndex], snow: d.snowfall_sum[dayIndex],
    wind: Math.round(d.wind_speed_10m_max[dayIndex]), uv: Math.round(d.uv_index_max[dayIndex] || 0),
    sunrise: (d.sunrise[dayIndex] || '').slice(11), sunset: (d.sunset[dayIndex] || '').slice(11),
    parts: parts
  };
}

/** Current conditions + today + tomorrow for each of today's locations. Free (no Claude). */
function weatherNow_() {
  const prefs = weatherPrefs_();
  if (!prefs.locations.length) return { needsLocation: true, prefs: prefs };
  const todays = todayLocations_(prefs);
  const locations = todays.map(l => {
    try {
      const fc = forecast_(l.lat, l.lon, prefs.unit, 3);
      const c = fc.current || {};
      return {
        id: l.id, name: l.name, type: l.type, notes: l.notes,
        current: { temp: Math.round(c.temperature_2m), feels: Math.round(c.apparent_temperature), conditions: wmo_(c.weather_code)[0],
          emoji: wmo_(c.weather_code)[1], wind: Math.round(c.wind_speed_10m), isDay: c.is_day },
        today: summarizeDay_(fc, 0), tomorrow: summarizeDay_(fc, 1)
      };
    } catch (e) { return { id: l.id, name: l.name, type: l.type, error: e.message }; }
  });
  const primary = locations.find(l => !l.error) || null;
  if (!primary) throw new Error(locations[0].error);
  return {
    prefs: prefs, unit: prefs.unit, locations: locations, todayIds: todays.map(l => l.id),
    current: primary.current, today: primary.today, tomorrow: primary.tomorrow
  };
}

const OUTFIT_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['summary', 'items', 'carry', 'timing', 'why'],
  properties: {
    summary: { type: 'string', description: 'One short line, e.g. "Warm layers + your rain shell; umbrella after 4pm".' },
    items: {
      type: 'array', description: 'Top to bottom, 3-7 entries. Name the user\'s own items when their wardrobe lists them.',
      items: { type: 'object', additionalProperties: false, required: ['item', 'note'], properties: { item: { type: 'string' }, note: { type: 'string' } } }
    },
    carry: { type: 'array', items: { type: 'string' }, description: 'Things to bring: umbrella, sunglasses, gloves, sunscreen... Empty if none.' },
    timing: { type: 'array', items: { type: 'string' }, description: 'Changes through the day tied to their plans, e.g. "Soccer at 6pm: add a hat, it drops to 38°". Empty if none.' },
    why: { type: 'string', description: 'One sentence on how preferences/feedback shaped this (e.g. "Warmer than usual because you said 45° felt cold last week").' }
  }
};

function weatherFeedback_() { return JSON.parse(prop_('WEATHER_FEEDBACK', '[]')); }

/** Claude-written outfit for today, cached for the day. */
function outfitForToday_(force) {
  const cached = JSON.parse(prop_('WEATHER_OUTFIT', 'null'));
  const locKey = todayLocations_().map(l => l.id).join(',');
  if (!force && cached && cached.date === today_() && cached.locKey === locKey) return cached;
  const w = weatherNow_();
  if (w.needsLocation) return null;
  const prefs = w.prefs;
  const events = upcomingEvents_(1).filter(e => e.date === today_())
    .map(e => ({ title: e.title, time: e.allDay ? 'all day' : e.time + (e.endTime ? '–' + e.endTime : ''), location: e.location }));
  const feedback = weatherFeedback_().slice(-20);
  const prompt = [
    'It is ' + fmt_(new Date(), 'EEEE, MMMM d, h:mm a') + '. Recommend what the user should wear today and what to bring.',
    'Temperatures are in °' + prefs.unit + '. Base it on FEELS-LIKE temperatures, rain/snow chances, wind and UV across the parts of the day',
    'the user is out (use their calendar). Be practical and specific; avoid generic advice.',
    'The outfit must suit ALL of today\'s locations: the dress code for each location\'s type (work, wfh = working from home, or personal) and the weather',
    'there. Working from home: comfortable, but presentable from the waist up for video calls if there are meetings; only outdoor',
    'outings (school run, lunch out, a walk) need weather gear.',
    'there, including getting between them. If a change is needed during the day, say so in timing (e.g. "gym clothes in a bag").',
    'Choose items from WARDROBE by name whenever suitable; only suggest something they don\'t own if nothing fits.',
    'Each WARDROBE item has a use (work / play / both) and how often it was worn for each: for work locations pick work or both',
    'items; for personal time pick play or both items. If the day mixes both, say what to change or bring.',
    'Calibrate to their feedback history. Each entry says what they WORE ("outfit"; followedAdvice=false means they chose',
    'something else) and how they FELT in it ("rating": cold = felt too cold, warm = felt too warm, right = comfortable),',
    'in those conditions. If they felt cold in a given outfit and similar conditions, recommend warmer than that outfit;',
    'if warm, lighter; if right, that outfit is a good reference. Notes may say which part of the day was off.',
    '', 'PREFERENCES: ' + JSON.stringify({ runs: prefs.runs, generalNotes: prefs.style, workDressCode: prefs.workStyle, workFromHomeStyle: prefs.wfhStyle || '(not set: comfortable, video-call ready)', personalStyle: prefs.personalStyle, otherClothes: prefs.wardrobe }),
    'FEEDBACK HISTORY (most recent last): ' + JSON.stringify(feedback),
    'TODAY\'S LOCATIONS & WEATHER: ' + JSON.stringify(w.locations.filter(l => !l.error).map(l => ({ name: l.name, type: l.type, notes: l.notes, now: l.current, today: l.today }))),
    'WARDROBE: ' + JSON.stringify(safe_(wardrobeForPrompt_, [])),
    'TODAY\'S CALENDAR: ' + JSON.stringify(events),
    'LAST NIGHT\'S SUGGESTION FOR TODAY (they may have laid it out — keep it unless the forecast changed meaningfully, and say so if you change it): ' +
      JSON.stringify(safe_(() => { const e = JSON.parse(prop_('EVENING_PREP', 'null')); return e && e.date === today_() ? e.data.outfit : null; }, null))
  ].join('\n');
  const outfit = callClaude_(systemPrompt_(), [{ type: 'text', text: prompt }], OUTFIT_SCHEMA, 4000, 'outfit');
  const rec = { date: today_(), locKey: locKey, generatedAt: nowIso_(), outfit: outfit,
    weather: { today: w.today, unit: prefs.unit, locations: w.locations.map(l => l.name + ' (' + l.type + ')') } };
  scriptProps_().setProperty('WEATHER_OUTFIT', JSON.stringify(rec));
  return rec;
}

/**
 * How the user felt today in what they wore: "cold" / "right" / "warm".
 * `wore` is set when they wore something other than the recommendation.
 */
function addWeatherFeedback_(rating, note, wore) {
  if (['cold', 'right', 'warm'].indexOf(rating) < 0) throw new Error('Choose too cold, just right or too warm');
  const rec = JSON.parse(prop_('WEATHER_OUTFIT', 'null'));
  const t = rec && rec.weather && rec.weather.today;
  const list = weatherFeedback_();
  const selfie = safe_(todaysReview_, null);
  if (!String(wore || '').trim() && selfie) wore = selfie.review.woreSummary + ' (from outfit photo)';
  const entry = {
    date: today_(), rating: rating, note: String(note || '').slice(0, 150),
    feelsLow: t ? t.feelsLow : null, feelsHigh: t ? t.feelsHigh : null,
    conditions: t ? t.conditions : '', wind: t ? t.wind : null, unit: rec && rec.weather ? rec.weather.unit : weatherPrefs_().unit,
    followedAdvice: !String(wore || '').trim(),
    outfit: (String(wore || '').trim() || (rec && rec.outfit ? rec.outfit.summary : '')).slice(0, 160)
  };
  const filtered = list.filter(f => f.date !== entry.date);   // one rating per day; latest wins
  filtered.push(entry);
  scriptProps_().setProperty('WEATHER_FEEDBACK', JSON.stringify(filtered.slice(-25)));   // stays well under the 9 KB property limit
  return entry;
}

/** Adds a free-text clothing preference (used by Ask Wilma: "remember I hate carrying umbrellas"). */
function addClothingPreference_(text) {
  const prefs = weatherPrefs_();
  const t = String(text || '').trim();
  if (!t) throw new Error('Nothing to add');
  prefs.style = (prefs.style ? prefs.style + '\n' : '') + t;
  return saveWeatherPrefs_({ style: prefs.style.slice(-2000) });
}

/** Short weather + outfit line for briefings and Ask Wilma context. Never throws. */
function weatherContext_() {
  try {
    const rec = outfitForToday_(false);
    if (!rec) return null;
    const t = rec.weather.today;
    return { unit: rec.weather.unit, conditions: t.conditions, high: t.high, low: t.low, feelsLow: t.feelsLow, feelsHigh: t.feelsHigh,
      rainChance: t.rainChance, wind: t.wind, parts: t.parts, outfit: rec.outfit.summary, carry: rec.outfit.carry };
  } catch (e) { return null; }
}

/** Daily forecast for a trip destination if it starts within 14 days (for packing lists). */
function tripForecast_(trip) {
  try {
    if (!trip.destination || daysUntil_(today_(), trip.startDate) > 14) return null;
    const place = geocode_(String(trip.destination).split(',')[0])[0];
    if (!place) return null;
    const unit = weatherPrefs_().unit;
    const fc = forecast_(place.lat, place.lon, unit, 16);
    const days = fc.daily.time.map((d, i) => i).filter(i => fc.daily.time[i] >= trip.startDate && fc.daily.time[i] <= (trip.endDate || trip.startDate));
    if (!days.length) return null;
    return { place: place.name, unit: unit, days: days.map(i => {
      const s = summarizeDay_(fc, i);
      return { date: s.date, conditions: s.conditions, high: s.high, low: s.low, rainChance: s.rainChance, snow: s.snow, wind: s.wind };
    }) };
  } catch (e) { return null; }
}

/** Run from the editor to check the weather service works from Apps Script. */
function testWeather() {
  Logger.log(JSON.stringify(geocode_('Boston').slice(0, 2)));
  const p = weatherPrefs_();
  if (p.location) Logger.log(JSON.stringify(weatherNow_().today));
  else Logger.log('No location set yet — set it on the board\'s Weather screen.');
}
