/**
 * Weather. Forecasts come from Open-Meteo (free, no account or key).
 * What to wear is a simple per-day category learned from the user's ratings: see DayWear.gs.
 *
 * Stored in Script Properties:
 *   WEATHER_PREFS     { locations:[{id,name,lat,lon,type,days,notes}], unit:'F'|'C', runs:'cold'|'neutral'|'warm' }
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
  const prefs = Object.assign({ unit: 'F', runs: 'neutral', locations: [] }, p);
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
  ['unit', 'runs'].forEach(k => { if (p[k] !== undefined) cur[k] = String(p[k]).slice(0, 2000); });
  if (cur.unit !== 'C') cur.unit = 'F';
  if (['cold', 'neutral', 'warm'].indexOf(cur.runs) < 0) cur.runs = 'neutral';
  if (Array.isArray(p.locations)) {
    cur.locations = p.locations.slice(0, 8).map(cleanLocation_).filter(Boolean);
  } else if (p.location) {
    const loc = cleanLocation_(Object.assign({ id: 'home', type: 'personal', days: [0, 1, 2, 3, 4, 5, 6] }, p.location), 0);
    if (loc) { if (cur.locations.length) cur.locations[0] = Object.assign(cur.locations[0], { name: loc.name, lat: loc.lat, lon: loc.lon }); else cur.locations = [loc]; }
  }
  delete cur.location;
  scriptProps_().setProperty('WEATHER_PREFS', JSON.stringify(cur));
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

/** Run from the editor to check the weather service works from Apps Script. */
function testWeather() {
  Logger.log(JSON.stringify(geocode_('Boston').slice(0, 2)));
  const p = weatherPrefs_();
  if (p.location) Logger.log(JSON.stringify(weatherNow_().today));
  else Logger.log('No location set yet — set it on the board\'s Weather screen.');
}
