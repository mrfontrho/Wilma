/**
 * Google Maps (Routes API): drive times with live traffic.
 *
 * The key and home address live in Script Properties (GOOGLE_MAPS_KEY, HOME_ADDRESS). They are saved from
 * Wilma's Settings → Google Maps, because the Apps Script editor can't edit properties once a project has
 * more than 50. The key is never sent back to the app. Calls go through UrlFetchApp (no new OAuth scope).
 *
 * Safety: at most MAPS_DAILY_CAP calls a day (counted in MAPS_DAY), and identical trips reuse a cached
 * answer for 15 minutes. A failure is recorded (MAPS_LAST) so Settings can show it; callers get null.
 */

const MAPS_DAILY_CAP = 200;
const MAPS_ROUTES_URL = 'https://routes.googleapis.com/directions/v2:computeRoutes';

function mapsKey_() { return String(prop_('GOOGLE_MAPS_KEY', '')).trim(); }
const MAPS_KEY_RE = /^AIza[0-9A-Za-z_-]{35}$/;   // every Google API key: "AIza" + 35 characters = 39
const MAPS_KEY_HELP = 'A Google API key starts with "AIza" and is 39 characters. In Google Cloud open APIs & Services → Credentials → your key → Show key, and use its Copy button (not the Key ID).';
function homeAddress_() { return String(prop_('HOME_ADDRESS', '')).trim(); }

/** What Settings shows. Never includes the key itself. */
function mapsStatus_() {
  let last = {};
  try { last = JSON.parse(prop_('MAPS_LAST', '{}')); } catch (e) { last = {}; }
  const day = String(prop_('MAPS_DAY', '')).split('|');
  const today = Utilities.formatDate(new Date(), tz_(), 'yyyy-MM-dd');
  return {
    configured: !!mapsKey_(),
    // only the last 4 characters (as Google's own console shows), so the saved key can be compared
    keyHint: mapsKey_() ? '…' + mapsKey_().slice(-4) + ' (' + mapsKey_().length + ' characters)' : '',
    keyLooksWrong: !!mapsKey_() && !MAPS_KEY_RE.test(mapsKey_()),
    home: homeAddress_(),
    callsToday: day[0] === today ? Number(day[1]) || 0 : 0,
    cap: MAPS_DAILY_CAP,
    lastOk: last.ok || '', lastError: last.error || '', errorAt: last.errorAt || ''
  };
}

/** Saves the key and/or home address. An empty key with clearKey removes it. */
function mapsSave_(p) {
  const props = scriptProps_();
  if (p.clearKey) props.deleteProperty('GOOGLE_MAPS_KEY');
  else if (p.key !== undefined && String(p.key).trim()) {
    const k = String(p.key).trim();
    if (!MAPS_KEY_RE.test(k)) throw new Error('That isn\'t a Google API key (' + k.length + ' characters' + (/^AIza/.test(k) ? '' : ', doesn\'t start with AIza') + '). ' + MAPS_KEY_HELP);
    props.setProperty('GOOGLE_MAPS_KEY', k);
    props.deleteProperty('MAPS_LAST');
    log_('me', 'maps-key', '', 'saved');
  }
  if (p.home !== undefined) {
    const h = String(p.home).replace(/\s+/g, ' ').trim().slice(0, 200);
    if (h) props.setProperty('HOME_ADDRESS', h); else props.deleteProperty('HOME_ADDRESS');
  }
  return mapsStatus_();
}

function mapsRecord_(error) {
  let last = {};
  try { last = JSON.parse(prop_('MAPS_LAST', '{}')); } catch (e) { last = {}; }
  const now = new Date().toISOString();
  if (error) { last.error = String(error).slice(0, 300); last.errorAt = now; }
  else { last.ok = now; last.error = ''; last.errorAt = ''; }
  scriptProps_().setProperty('MAPS_LAST', JSON.stringify(last));
}

/** Counts one call against today's cap; false when the cap is reached. */
function mapsTakeCall_() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return false;
  try {
    const today = Utilities.formatDate(new Date(), tz_(), 'yyyy-MM-dd');
    const day = String(scriptProps_().getProperty('MAPS_DAY') || '').split('|');
    const n = day[0] === today ? Number(day[1]) || 0 : 0;
    if (n >= MAPS_DAILY_CAP) return false;
    scriptProps_().setProperty('MAPS_DAY', today + '|' + (n + 1));
    return true;
  } finally { lock.releaseLock(); }
}

/** Google's "1234s" duration → whole minutes. */
function mapsMinutes_(d) { return Math.max(1, Math.round((parseFloat(String(d || '0')) || 0) / 60)); }

/**
 * Drive time from origin to destination (addresses or place names), leaving at departAt (Date, default now).
 * Returns { minutes, typicalMinutes, miles } or throws with a readable message. Use driveTime_ for a null on failure.
 */
function mapsRoute_(origin, destination, departAt) {
  const key = mapsKey_();
  if (!key) throw new Error('Add your Google Maps key in Settings → Google Maps');
  if (!MAPS_KEY_RE.test(key)) throw new Error('The saved key isn\'t a Google API key. ' + MAPS_KEY_HELP);
  const from = String(origin || '').trim(), to = String(destination || '').trim();
  if (!from || !to) throw new Error('Need a start and a destination');
  let when = departAt instanceof Date ? departAt : new Date();
  if (when.getTime() < Date.now() + 60000) when = null;   // Google rejects past times; omit = leave now

  const cache = CacheService.getScriptCache();
  const bucket = when ? Math.floor(when.getTime() / 900000) : Math.floor(Date.now() / 900000);
  const ck = 'rt_' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, from + '|' + to + '|' + bucket)).slice(0, 22);
  const hit = cache.get(ck);
  if (hit) return JSON.parse(hit);

  if (!mapsTakeCall_()) throw new Error('Daily Maps limit reached (' + MAPS_DAILY_CAP + '); travel times resume tomorrow');
  const body = { origin: { address: from }, destination: { address: to }, travelMode: 'DRIVE', routingPreference: 'TRAFFIC_AWARE' };
  if (when) body.departureTime = when.toISOString();
  const res = UrlFetchApp.fetch(MAPS_ROUTES_URL, {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'routes.duration,routes.staticDuration,routes.distanceMeters' },
    payload: JSON.stringify(body)
  });
  const code = res.getResponseCode();
  let data = {};
  try { data = JSON.parse(res.getContentText() || '{}'); } catch (e) { data = {}; }
  if (code !== 200) {
    const msg = (data.error && data.error.message) || ('HTTP ' + code);
    const friendly = /API key not valid/i.test(msg) ? 'Google doesn\'t recognise the saved key (ends ' + key.slice(-4) + '). Check it matches the key in Google Cloud, paste it again and Save. If you just created it, wait 5 minutes.'
      : code === 403 ? 'Google refused the key: ' + msg + ' (check the Routes API is enabled, the key is restricted to it, and billing or the free trial is active)'
      : code === 400 ? 'Google couldn\'t use that request: ' + msg
      : code === 429 ? 'Google\'s limit was reached; try again later'
      : 'Google Maps error: ' + msg;
    mapsRecord_(friendly);
    throw new Error(friendly);
  }
  const r = (data.routes || [])[0];
  if (!r) { mapsRecord_(''); throw new Error('Google found no driving route between those places'); }
  const out = {
    minutes: mapsMinutes_(r.duration),
    typicalMinutes: mapsMinutes_(r.staticDuration || r.duration),
    miles: Math.round((Number(r.distanceMeters) || 0) / 160.934) / 10
  };
  mapsRecord_('');
  try { cache.put(ck, JSON.stringify(out), 900); } catch (e) { /* fine */ }
  return out;
}

/** Same as mapsRoute_ but null on any failure (for background features that must never break). */
function driveTime_(origin, destination, departAt) {
  if (!mapsKey_()) return null;
  try { return mapsRoute_(origin, destination, departAt); } catch (e) { return null; }
}

/** Settings → Google Maps → Test: home (or a given start) to a destination, leaving now. */
function mapsTest_(p) {
  const from = String(p.from || '').trim() || homeAddress_();
  if (!from) throw new Error('Add your home address first');
  const to = String(p.to || '').trim();
  if (!to) throw new Error('Type a place to test a drive to');
  const r = mapsRoute_(from, to.slice(0, 200), null);
  return Object.assign({ route: r, from: from, to: to }, { maps: mapsStatus_() });
}

// ---------------------------------------------------------------------------
// Leave-by: drive time to calendar events that have an address
// ---------------------------------------------------------------------------

const LEAVE_BUFFER_MIN = 5;          // arrive this many minutes early
const LEAVE_WINDOW_H = 3;            // look up drives for events starting within this many hours
const LEAVE_ALERT_CHOICES = [0, 5, 10, 15, 20, 30];
/** Minutes before the leave-by time that the push comes (Settings → Schedule & routines; default 15). */
function leaveAlertMin_() { const n = Number(prop_('LEAVE_ALERT_MIN', '15')); return LEAVE_ALERT_CHOICES.indexOf(n) >= 0 ? n : 15; }

/** A location you drive to (not a video link, phone call, "TBD" or home itself). */
function isPlaceLocation_(loc) {
  const l = String(loc || '').trim();
  if (l.length < 4 || /https?:\/\/|www\.|\bzoom\b|\bteams\b|meet\.google|google meet|webex|facetime|\bphone\b|\bcall\b|dial-?in|\bvirtual\b|\bonline\b|\btbd\b|\btba\b|^home$/i.test(l)) return false;
  const norm = s => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
  const home = homeAddress_();
  return !(home && norm(l) === norm(home));
}

/** Flights, trains, hotel and car bookings have their own alerts; events during a trip don't start from home. */
function leaveSkip_(e, trips) {
  if (/^(✈️|🚆|🏨|🚗 Pick up car)/.test(e.title || '')) return true;
  return (trips || []).some(t => t.startDate && e.date >= t.startDate && e.date <= (t.endDate || t.startDate));
}

function leaveStore_() { try { return JSON.parse(prop_('LEAVE_BY', '{}')) || {}; } catch (e) { return {}; } }
function leaveKey_(e) { return e.id + '|' + e.start; }

/** Start from the previous event's place when it ends within 90 minutes before this one, else from home. */
function leaveOrigin_(e, evs) {
  const start = new Date(e.start).getTime();
  const prev = (evs || []).filter(x => x !== e && !x.allDay && x.end && x.end !== x.start && isPlaceLocation_(x.location) && x.date === e.date &&
    new Date(x.end).getTime() <= start && new Date(x.end).getTime() >= start - 90 * 60000)
    .sort((a, b) => a.end < b.end ? 1 : -1)[0];
  return prev ? { address: prev.location, label: prev.title } : { address: homeAddress_(), label: 'home' };
}

/** Looks up and stores one event's drive. Returns the stored record or null. */
function leaveLookup_(e, evs, store, departAt, final) {
  const from = leaveOrigin_(e, evs);
  if (!from.address) return null;
  const r = driveTime_(from.address, e.location, departAt);
  if (!r) return null;
  // final = the live-traffic check shortly before leaving; nothing is looked up for this trip after it
  const rec = { m: r.minutes, typ: r.typicalMinutes, mi: r.miles, at: Date.now(), from: from.label, final: !!final };
  store[leaveKey_(e)] = rec;
  return rec;
}

function saveLeaveStore_(store) {
  const now = Date.now();
  Object.keys(store).forEach(k => { const s = Date.parse(k.split('|').slice(1).join('|')); if (!(s > now - 3600e3)) delete store[k]; });
  scriptProps_().setProperty('LEAVE_BY', JSON.stringify(store));
}

/** What the app shows on an event row: "22 min drive · leave by 3:40 PM". */
function leaveInfo_(e, store) {
  const rec = (store || leaveStore_())[leaveKey_(e)];
  if (!rec || e.allDay) return null;
  const leave = new Date(new Date(e.start).getTime() - (rec.m + LEAVE_BUFFER_MIN) * 60000);
  return { minutes: rec.m, typical: rec.typ, miles: rec.mi, from: rec.from, leaveBy: fmt_(leave, 'h:mm a'), checked: new Date(rec.at).toISOString() };
}

/**
 * Every 5 minutes (from checkReminders_): for timed events with an address starting within 3 hours, look up the drive
 * (once early, once more about 45 minutes before leaving, for live traffic) and send "Leave by …" 10 minutes before.
 */
function leaveReminders_(reminded, calEvs) {
  if (!mapsKey_() || !homeAddress_() || !auto_('eventLeave')) return;
  const now = Date.now();
  const evs = calEvs.concat(safe_(taskLeaveEvents_, []));
  const soon = evs.filter(e => !e.allDay && e.notify !== 'off' && isPlaceLocation_(e.location) &&
    new Date(e.start).getTime() > now && new Date(e.start).getTime() - now <= LEAVE_WINDOW_H * 3600e3);
  if (!soon.length) return;
  const trips = safe_(upcomingTrips_, []);
  const store = leaveStore_();
  let changed = false;
  soon.forEach(e => {
    if (leaveSkip_(e, trips)) return;
    const start = new Date(e.start).getTime();
    let rec = store[leaveKey_(e)];
    const leaveAt = rec ? start - (rec.m + LEAVE_BUFFER_MIN) * 60000 : 0;
    const refresh = rec && !rec.final && now - rec.at > 30 * 60000 && leaveAt - now < 45 * 60000 && leaveAt - now > -5 * 60000;
    if (!rec || refresh) {
      const depart = rec ? new Date(leaveAt) : new Date(start - 45 * 60000);
      const got = leaveLookup_(e, evs, store, depart, !!rec);
      if (got) { rec = got; changed = true; }
    }
    if (!rec || rec.m < 5 || rec.m > 180) return;     // next door, or too far to be a drive from here
    const leave = start - (rec.m + LEAVE_BUFFER_MIN) * 60000;
    const key = 'leave|' + leaveKey_(e);
    const alertAt = leave - leaveAlertMin_() * 60000;
    if (now < alertAt - 2 * 60000 || now > leave + 10 * 60000 || reminded[key]) return;
    reminded[key] = now;
    const inMin = Math.round((leave - now) / 60000);
    notifyLogged_('🚗 ' + (inMin <= 1 ? 'Leave now' : 'Leave by ' + fmt_(new Date(leave), 'h:mm a') + ' (in ' + inMin + ' min)') + ' · ' + e.title,
      rec.m + ' min drive' + (rec.typ && rec.typ < rec.m - 2 ? ' with traffic (usually ' + rec.typ + ')' : '') +
      (rec.from !== 'home' ? ' from ' + rec.from : '') + ' · starts ' + e.time + ' · ' + e.location,
      { url: './?tab=today', tag: 'leave-' + String(e.id).replace(/[^\w-]/g, '') });
  });
  if (changed) saveLeaveStore_(store);
}

/** The app's "Drive time" button on an event: from home (or the previous event) for the event's start. */
function eventDrive_(p) {
  if (!mapsKey_()) throw new Error('Set up Google Maps in Settings → Google Maps first');
  if (!homeAddress_()) throw new Error('Add your home address in Settings → Google Maps');
  const evs = upcomingEvents_(14);
  const e = evs.find(x => x.id === p.id && (!p.start || x.start === p.start));
  if (!e) throw new Error('Event not found in the next 2 weeks');
  if (e.allDay) throw new Error('All-day events have no start time to drive to');
  if (!isPlaceLocation_(e.location)) throw new Error('This event has no address to drive to');
  const start = new Date(e.start).getTime();
  const store = leaveStore_();
  const from = leaveOrigin_(e, evs);
  const r = mapsRoute_(from.address, e.location, start - 45 * 60000 > Date.now() + 60000 ? new Date(start - 45 * 60000) : null);
  store[leaveKey_(e)] = { m: r.minutes, typ: r.typicalMinutes, mi: r.miles, at: Date.now(), from: from.label, final: false };
  saveLeaveStore_(store);
  return leaveInfo_(e, store);
}

/** Morning briefing (today) or evening wind-down (tomorrow): drive times for that day's events with an address (at most 6 lookups). */
function briefingDrives_(events, day) {
  if (!mapsKey_() || !homeAddress_()) return {};
  const today = day || today_(), now = Date.now();
  const trips = safe_(upcomingTrips_, []);
  const store = leaveStore_();
  const out = {};
  events.filter(e => e.date === today && !e.allDay && isPlaceLocation_(e.location) && new Date(e.start).getTime() > now && !leaveSkip_(e, trips))
    .slice(0, 6).forEach(e => {
      const rec = store[leaveKey_(e)] || leaveLookup_(e, events, store, new Date(new Date(e.start).getTime() - 45 * 60000));
      if (rec) out[leaveKey_(e)] = leaveInfo_(e, store);
    });
  if (Object.keys(out).length) saveLeaveStore_(store);
  return out;
}

// ---------------------------------------------------------------------------
// Tasks with a place: a timed task at an address gets the same leave-by alert as an event
// ---------------------------------------------------------------------------

/** A task as the leave-by code sees an event (id prefixed "task:" so it never clashes with a calendar id). */
function taskLeaveEvent_(t) {
  const start = at_(parseDate_(t.due), t.dueTime);
  return { id: 'task:' + t.id, title: t.title, start: start.toISOString(), end: start.toISOString(), date: t.due,
    time: fmt_(start, 'h:mm a'), location: t.place, allDay: false, notify: t.remind === 'off' ? 'off' : '' };
}

/** Open timed tasks with a place, due today or tomorrow. */
function taskLeaveEvents_() {
  const today = today_(), tmr = fmt_(new Date(Date.now() + 864e5));
  return readTasks_().filter(t => t.status !== 'done' && t.place && t.dueTime && (t.due === today || t.due === tmr) &&
    !(t.snoozeUntil && t.snoozeUntil > today)).map(t => safe_(() => taskLeaveEvent_(t), null)).filter(Boolean);
}

/** After a place or time is set: one early estimate (for leaving 45 minutes before), so the card shows it straight away. */
function taskDriveEstimate_(t) {
  if (!mapsKey_() || !homeAddress_() || !t.place || !t.dueTime || !t.due) return null;
  const e = taskLeaveEvent_(t);
  const start = new Date(e.start).getTime();
  if (start < Date.now() || start > Date.now() + 14 * 864e5 || !isPlaceLocation_(e.location)) return null;
  const store = leaveStore_();
  const evs = safe_(() => upcomingEvents_(1, new Date(start)), []);
  const rec = leaveLookup_(e, evs, store, new Date(start - 45 * 60000), false);
  if (rec) saveLeaveStore_(store);
  return rec;
}

/** The task card's "Drive time" button. */
function taskDrive_(p) {
  if (!mapsKey_()) throw new Error('Set up Google Maps in Settings → Google Maps first');
  if (!homeAddress_()) throw new Error('Add your home address in Settings → Google Maps');
  const t = readTasks_().find(x => x.id === p.id);
  if (!t) throw new Error('Task not found');
  if (!t.place) throw new Error('Add a place to this task first');
  if (!t.due || !t.dueTime) throw new Error('Give the task a date and time to work out when to leave');
  const e = taskLeaveEvent_(t);
  const start = new Date(e.start).getTime();
  const store = leaveStore_();
  const from = leaveOrigin_(e, safe_(() => upcomingEvents_(1, new Date(start)), []));
  const r = mapsRoute_(from.address, t.place, start - 45 * 60000 > Date.now() + 60000 ? new Date(start - 45 * 60000) : null);
  store[leaveKey_(e)] = { m: r.minutes, typ: r.typicalMinutes, mi: r.miles, at: Date.now(), from: from.label, final: false };
  saveLeaveStore_(store);
  return leaveInfo_(e, store);
}
