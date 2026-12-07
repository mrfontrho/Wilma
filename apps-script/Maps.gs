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
