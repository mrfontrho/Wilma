/**
 * Day wear: one simple category per day (Shorts / Light outerwear / Bundle up), plus automatic
 * Bright/sunny, Rainy and Ice/snow flags when the forecast warrants them. No AI, no photos.
 *
 * The user rates days with one tap; Wilma learns two feels-like thresholds from those ratings
 * (bundle up below A, shorts at or above B) and projects every other day. Every edit re-fits the
 * model, so projections always follow the latest ratings.
 *
 * Forecasts: Open-Meteo (free, no key). Trips beyond the 16-day forecast use the same dates last
 * year from Open-Meteo's archive, marked as an estimate.
 *
 * Stored in Script Properties:
 *   WEAR_RATINGS  { 'YYYY-MM-DD': { c: 's'|'l'|'b', x: feelsIndexF, f: 'sri' (flag override, optional) } }
 *                 newest 150 days (well under the 9 KB property limit)
 * Internally all temperatures are °F; screens convert when the user picked °C.
 */

const WEAR_CATS = ['shorts', 'light', 'bundle'];
const WEAR_FLAGS = ['sun', 'rain', 'snow'];
function wearCatCode_(c) { return { shorts: 's', light: 'l', bundle: 'b' }[c] || ''; }
function wearCatName_(k) { return { s: 'shorts', l: 'light', b: 'bundle' }[k] || ''; }
function wearFlagCodes_(flags) { return WEAR_FLAGS.filter(f => (flags || []).indexOf(f) >= 0).map(f => ({ sun: 's', rain: 'r', snow: 'i' }[f])).join(''); }
function wearFlagNames_(code) { return String(code || '').split('').map(k => ({ s: 'sun', r: 'rain', i: 'snow' }[k])).filter(Boolean); }

const WEAR_LABELS = { shorts: 'Shorts', light: 'Light outerwear', bundle: 'Bundle up' };
const WEAR_EMOJI = { shorts: '🩳', light: '🧥', bundle: '🧣' };
const WEAR_FLAG_EMOJI = { sun: '😎', rain: '☔', snow: '❄️' };

function wearRatings_() {
  try { return JSON.parse(prop_('WEAR_RATINGS', '{}')) || {}; } catch (e) { return {}; }
}

function saveWearRatings_(r) {
  const keep = Object.keys(r).sort().slice(-150);
  const out = {};
  keep.forEach(k => { out[k] = r[k]; });
  scriptProps_().setProperty('WEAR_RATINGS', JSON.stringify(out));
}

/** One number per day: how warm it feels while you're out (°F). Leans on the high, which is when most of the day is spent. */
function feelsIndex_(feelsHigh, feelsLow) {
  return Math.round((0.6 * Number(feelsHigh) + 0.4 * Number(feelsLow)) * 2) / 2;
}

function toUnit_(f, unit) { return unit === 'C' ? Math.round((f - 32) * 5 / 9) : Math.round(f); }

// ---------------------------------------------------------------- forecast data

const WEAR_DAILY = 'weather_code,temperature_2m_max,temperature_2m_min,apparent_temperature_max,apparent_temperature_min,precipitation_sum,snowfall_sum';

function cachedJson_(key, seconds, fn) {
  const cache = CacheService.getScriptCache();
  const hit = cache.get(key);
  if (hit) return JSON.parse(hit);
  const data = fn();
  try { cache.put(key, JSON.stringify(data), seconds); } catch (e) { /* too large: fine */ }
  return data;
}

function hashKey_(s) {
  return Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, s)).slice(0, 22);
}

/** Daily rows (°F, inches) for a place: a few past days plus the 16-day forecast. */
function wearForecastDays_(lat, lon) {
  const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + lat + '&longitude=' + lon +
    '&daily=' + WEAR_DAILY + ',precipitation_probability_max,uv_index_max' +
    '&timezone=auto&past_days=5&forecast_days=16&temperature_unit=fahrenheit&precipitation_unit=inch';
  const data = cachedJson_('wf_' + hashKey_(url), 1800, () => fetchJson_(url));
  return dailyRows_(data.daily, false);
}

/** Daily rows for past dates (Open-Meteo archive). */
function wearArchiveDays_(lat, lon, start, end) {
  const url = 'https://archive-api.open-meteo.com/v1/archive?latitude=' + lat + '&longitude=' + lon +
    '&start_date=' + start + '&end_date=' + end + '&daily=' + WEAR_DAILY +
    '&timezone=auto&temperature_unit=fahrenheit&precipitation_unit=inch';
  const data = cachedJson_('wa_' + hashKey_(url), 21600, () => fetchJson_(url));
  return dailyRows_(data.daily, true);
}

function dailyRows_(d, archive) {
  if (!d || !d.time) return [];
  return d.time.map((date, i) => {
    const fh = d.apparent_temperature_max[i], fl = d.apparent_temperature_min[i];
    if (fh === null || fh === undefined || fl === null || fl === undefined) return null;
    return {
      date: date, code: d.weather_code[i],
      high: d.temperature_2m_max[i], low: d.temperature_2m_min[i], feelsHigh: fh, feelsLow: fl,
      precip: Number(d.precipitation_sum[i]) || 0, snow: Number(d.snowfall_sum[i]) || 0,
      rainChance: d.precipitation_probability_max ? d.precipitation_probability_max[i] : null,
      uv: d.uv_index_max ? d.uv_index_max[i] : null, archive: !!archive
    };
  }).filter(Boolean);
}

const ICE_CODES = [48, 56, 57, 66, 67, 71, 73, 75, 77, 85, 86];
const RAIN_CODES = [51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99];

/** Flags the weather warrants on its own. Most days get none. */
function autoFlags_(row) {
  const flags = [];
  const code = Number(row.code);
  const snow = row.snow > 0 || ICE_CODES.indexOf(code) >= 0;
  const rainy = RAIN_CODES.indexOf(code) >= 0;
  const likely = row.rainChance === null || row.rainChance === undefined ? true : row.rainChance >= 40;
  if (code <= 1 || (code === 2 && Number(row.uv) >= 6)) flags.push('sun');
  if ((rainy && likely) || (!snow && row.precip >= (row.archive ? 0.1 : 0.15))) flags.push('rain');
  if (snow) flags.push('snow');
  return flags;
}

// ---------------------------------------------------------------- the model

/** Starting thresholds (°F) before any ratings, nudged by "I usually feel" in weather settings. */
function wearPrior_() {
  const runs = safe_(() => weatherPrefs_().runs, 'neutral');
  const shift = runs === 'cold' ? 4 : runs === 'warm' ? -4 : 0;
  return { a: 48 + shift, b: 70 + shift };
}

/**
 * Fits the two thresholds to the user's ratings: bundle up below a, shorts at or above b, light in between.
 * Hinge loss per rating (degrees on the wrong side), recent ratings count more (half-life 90 days),
 * and a gentle pull toward the prior so a handful of ratings can't produce silly values.
 */
let wearFitMemo_ = null;
function fitWearModel_(ratings) {
  const memoKey = JSON.stringify(ratings || {}) + '|' + safe_(() => weatherPrefs_().runs, '') + '|' + today_();
  if (wearFitMemo_ && wearFitMemo_.key === memoKey) return wearFitMemo_.model;
  const model = fitWearModelNow_(ratings);
  wearFitMemo_ = { key: memoKey, model: model };
  return model;
}

function fitWearModelNow_(ratings) {
  const prior = wearPrior_();
  const today = today_();
  const pts = Object.keys(ratings || {}).map(date => {
    const r = ratings[date];
    if (!r || !r.c || !isFinite(Number(r.x))) return null;
    const age = Math.max(0, daysUntil_(date, today));
    return { c: r.c, x: Number(r.x), w: Math.pow(0.5, age / 90) };
  }).filter(Boolean);
  if (!pts.length) return { a: prior.a, b: prior.b, n: 0, learned: false };
  // The loss splits into a part that depends only on a and one only on b, so score each once and pair them up.
  const la = {}, lb = {};
  for (let a = 10; a <= 97; a++) {
    let l = 0.08 * Math.abs(a - prior.a);
    pts.forEach(p => { if (p.c === 'b') l += p.w * Math.max(0, p.x - a + 0.5); else if (p.c === 'l') l += p.w * Math.max(0, a - p.x); });
    la[a] = l;
  }
  for (let b = 13; b <= 100; b++) {
    let l = 0.08 * Math.abs(b - prior.b);
    pts.forEach(p => { if (p.c === 's') l += p.w * Math.max(0, b - p.x); else if (p.c === 'l') l += p.w * Math.max(0, p.x - b + 0.5); });
    lb[b] = l;
  }
  let best = null;
  for (let a = 10; a <= 85; a++) {
    for (let b = a + 3; b <= 100; b++) {
      const loss = la[a] + lb[b];
      if (!best || loss < best.loss - 1e-9) best = { a: a, b: b, loss: loss };
    }
  }
  return { a: best.a, b: best.b, n: pts.length, learned: true };
}

function projectCat_(x, model) { return x < model.a ? 'bundle' : x >= model.b ? 'shorts' : 'light'; }

// ---------------------------------------------------------------- screens

function wearLocation_() {
  const prefs = weatherPrefs_();
  return prefs.locations[0] || null;
}

/** Builds the per-day view. Refreshes stored x values when better data arrives (forecast → observed). */
function wear_() {
  const prefs = weatherPrefs_();
  const loc = wearLocation_();
  if (!loc) return { needsLocation: true, unit: prefs.unit };
  const rows = wearForecastDays_(loc.lat, loc.lon);
  const ratings = wearRatings_();
  let changed = false;
  rows.forEach(r => {
    const rec = ratings[r.date];
    if (!rec) return;
    const x = feelsIndex_(r.feelsHigh, r.feelsLow);
    if (r.date <= today_() && Math.abs(x - Number(rec.x)) >= 2) { rec.x = x; changed = true; }
  });
  if (changed) safe_(() => saveWearRatings_(ratings), null);
  const model = fitWearModel_(ratings);
  return {
    unit: prefs.unit, location: loc.name,
    model: modelView_(model, prefs.unit),
    days: rows.map(r => dayView_(r, ratings[r.date], model, prefs.unit))
  };
}

function modelView_(model, unit) {
  return { a: toUnit_(model.a, unit), b: toUnit_(model.b, unit), n: model.n, learned: model.learned };
}

function dayView_(r, rec, model, unit) {
  const x = feelsIndex_(r.feelsHigh, r.feelsLow);
  const auto = autoFlags_(r);
  const rated = !!(rec && rec.c);
  const edited = !!(rec && typeof rec.f === 'string');
  const w = wmo_(r.code);
  return {
    date: r.date, past: r.date < today_(), estimate: !!r.archive,
    high: toUnit_(r.high, unit), low: toUnit_(r.low, unit),
    feelsHigh: toUnit_(r.feelsHigh, unit), feelsLow: toUnit_(r.feelsLow, unit), feels: toUnit_(x, unit),
    conditions: w[0], emoji: w[1], rainChance: r.rainChance, uv: r.uv === null ? null : Math.round(r.uv), snow: r.snow,
    cat: rated ? wearCatName_(rec.c) : projectCat_(x, model), projected: !rated, rated: rated,
    flags: edited ? wearFlagNames_(rec.f) : auto, autoFlags: auto, flagsEdited: edited
  };
}

/**
 * Rate a day. cat: 'shorts' | 'light' | 'bundle', or '' to clear the rating (back to projected).
 * flags: array to override the automatic flags, null to go back to automatic, undefined to leave as is.
 */
function wearRate_(p) {
  p = p || {};
  const date = String(p.date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Pick a day');
  if (daysUntil_(today_(), date) > 16 || daysUntil_(date, today_()) > 30) throw new Error('That day is out of range');
  const loc = wearLocation_();
  if (!loc) throw new Error('Set your location on the Weather screen first');
  const row = wearForecastDays_(loc.lat, loc.lon).find(r => r.date === date);
  if (!row) throw new Error('No forecast for that day yet');
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const ratings = wearRatings_();
    const rec = ratings[date] || {};
    rec.x = feelsIndex_(row.feelsHigh, row.feelsLow);
    if (p.cat !== undefined) {
      if (p.cat === '' || p.cat === null) delete rec.c;
      else if (WEAR_CATS.indexOf(p.cat) >= 0) rec.c = wearCatCode_(p.cat);
      else throw new Error('Unknown category');
    }
    if (p.flags === null) delete rec.f;
    else if (Array.isArray(p.flags)) rec.f = wearFlagCodes_(p.flags.filter(f => WEAR_FLAGS.indexOf(f) >= 0));
    if (rec.c || typeof rec.f === 'string') ratings[date] = rec;
    else delete ratings[date];
    saveWearRatings_(ratings);
  } finally { lock.releaseLock(); }
  return wear_();
}

/** Category + flags for one date (today / tomorrow), for briefings, evening prep, the home screen and Ask Wilma. Never throws. */
function wearForDate_(date) {
  try {
    const w = wear_();
    if (w.needsLocation) return null;
    const d = w.days.find(x => x.date === date);
    if (!d) return null;
    return Object.assign({ unit: w.unit, label: WEAR_LABELS[d.cat], line: wearLine_(d, w.unit) }, d);
  } catch (e) { return null; }
}

/** e.g. "🧥 Light outerwear · 52°/38° · ☔" */
function wearLine_(d) {
  return [WEAR_EMOJI[d.cat] + ' ' + WEAR_LABELS[d.cat], d.high + '°/' + d.low + '°',
    d.flags.map(f => WEAR_FLAG_EMOJI[f]).join('')].filter(Boolean).join(' · ');
}

/** Short weather line for briefings and Ask Wilma context. Never throws. */
function weatherContext_() {
  const d = wearForDate_(today_());
  if (!d) return null;
  return { unit: d.unit, conditions: d.conditions, high: d.high, low: d.low, feelsLow: d.feelsLow, feelsHigh: d.feelsHigh,
    rainChance: d.rainChance, wear: d.label, flags: d.flags.map(f => ({ sun: 'bright/sunny', rain: 'rainy', snow: 'ice/snow' }[f])) };
}

// ---------------------------------------------------------------- trips

/** "123 Main St, Austin, TX 78701, USA" → ["Austin"] (Open-Meteo geocoding only knows place names). */
function cityCandidates_(text) {
  return String(text || '').split(',').map(s => s.trim())
    .filter(s => s && !/^\d/.test(s) && !/^[A-Z]{2}(\s+\d{5}(-\d{4})?)?$/.test(s) && !/^(USA|US|United States)$/i.test(s) && !/\d{5}/.test(s))
    .slice(0, 2);
}

function geocodeCached_(q) {
  q = String(q || '').trim();
  if (q.length < 2) return null;
  return cachedJson_('geo_' + hashKey_(q.toLowerCase()), 21600, () => {
    const hit = safe_(() => geocode_(q)[0], null);
    return hit || { none: true };
  });
}

/** Where a trip is, for weather: saved destination → hotel address → trip destination → arrival city. */
function tripPlace_(trip) {
  const tries = [];
  const dest = trip.destinationId ? safe_(() => readDestinations_().find(d => d.id === trip.destinationId), null) : null;
  if (dest) tries.push.apply(tries, cityCandidates_(dest.address).concat([dest.name]));
  (trip.segments || []).filter(s => s.type === 'hotel' && s.address).forEach(s => tries.push.apply(tries, cityCandidates_(s.address)));
  if (trip.destination) tries.push(String(trip.destination).split(',')[0]);
  const leg = (trip.segments || []).filter(s => s.type === 'flight' || s.type === 'train').sort((a, b) => (a.startDate < b.startDate ? -1 : 1))[0];
  if (leg && leg.to && !/^[A-Z]{3}$/.test(String(leg.to).trim())) tries.push(String(leg.to).split(',')[0]);
  const seen = {};
  for (let i = 0; i < tries.length && i < 6; i++) {
    const q = String(tries[i] || '').trim();
    if (!q || seen[q.toLowerCase()]) continue;
    seen[q.toLowerCase()] = true;
    const g = geocodeCached_(q);
    if (g && !g.none) return g;
  }
  return null;
}

function shiftDate_(date, days) { return fmt_(new Date(new Date(date + 'T12:00:00Z').getTime() + days * 864e5)); }

/**
 * Days per category and flag for a trip, e.g. { shorts: 2, light: 3, bundle: 0, sun: 2, rain: 1, snow: 0 }.
 * Uses the forecast where it reaches, last year's weather (estimate) beyond it. Never throws.
 */
function tripWear_(trip) {
  try {
    const start = trip.startDate, end = trip.endDate || trip.startDate;
    if (!start || end < today_()) return null;
    const place = tripPlace_(trip);
    if (!place) return null;
    const unit = weatherPrefs_().unit;
    const model = fitWearModel_(wearRatings_());
    const byDate = {};
    safe_(() => wearForecastDays_(place.lat, place.lon), []).forEach(r => { byDate[r.date] = r; });
    const dates = [];
    for (let d = start; d <= end && dates.length < 30; d = shiftDate_(d, 1)) dates.push(d);
    const missing = dates.filter(d => !byDate[d]);
    if (missing.length) {
      safe_(() => wearArchiveDays_(place.lat, place.lon, shiftDate_(missing[0], -364), shiftDate_(missing[missing.length - 1], -364)), [])
        .forEach(r => { const d = shiftDate_(r.date, 364); if (!byDate[d]) byDate[d] = Object.assign(r, { date: d }); });
    }
    const days = dates.filter(d => byDate[d]).map(d => dayView_(byDate[d], null, model, unit));
    if (!days.length) return null;
    const counts = { shorts: 0, light: 0, bundle: 0, sun: 0, rain: 0, snow: 0 };
    days.forEach(d => { counts[d.cat]++; d.flags.forEach(f => { counts[f]++; }); });
    return { place: place.name, unit: unit, counts: counts, total: days.length, estimate: days.some(d => d.estimate),
      days: days.map(d => ({ date: d.date, cat: d.cat, flags: d.flags, high: d.high, low: d.low, emoji: d.emoji, estimate: d.estimate })) };
  } catch (e) { return null; }
}

/** "2 shorts · 3 light outerwear · 1 rainy" for prompts and notifications. */
function tripWearText_(tw) {
  if (!tw) return '';
  const c = tw.counts;
  return [c.shorts ? c.shorts + ' shorts' : '', c.light ? c.light + ' light outerwear' : '', c.bundle ? c.bundle + ' bundle up' : '',
    c.sun ? c.sun + ' sunny' : '', c.rain ? c.rain + ' rainy' : '', c.snow ? c.snow + ' ice/snow' : ''].filter(Boolean).join(' · ') +
    (tw.estimate ? ' (estimate from last year)' : '');
}
