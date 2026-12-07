/**
 * Web Push for Wilma's installed app.
 *
 * How it works:
 *   - Wilma creates her own VAPID key pair on first use and keeps it in Script Properties.
 *   - The board subscribes (browser push service) and registers the endpoint here; it gets back a token.
 *   - notify_() queues a message for each subscription and sends an empty "tickle" push.
 *   - The app's service worker wakes up, fetches its queued messages with its token, and shows them.
 *
 * Apps Script has no built-in ECDSA, so the P-256 signing used for VAPID is implemented below
 * (RFC 6979 deterministic nonces, HMAC-SHA256 from Utilities).
 */

// ---------------------------------------------------------------------------
// P-256 / ECDSA (ES256)
// ---------------------------------------------------------------------------

// Initialised lazily so the rest of Wilma still loads even if this runtime lacked BigInt.
let EC_P, EC_A, EC_N, EC_G, N0, N1, N2, N3, N8, N255;
function ecInit_() {
  if (EC_P) return;
  N0 = BigInt(0); N1 = BigInt(1); N2 = BigInt(2); N3 = BigInt(3); N8 = BigInt(8); N255 = BigInt(255);
  EC_P = BigInt('0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff');
  EC_A = EC_P - N3;
  EC_N = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');
  EC_G = {
    x: BigInt('0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296'),
    y: BigInt('0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5')
  };
}

function ecMod_(a, m) { const r = a % m; return r >= N0 ? r : r + m; }
function ecInv_(a, m) {
  let [r0, r1] = [ecMod_(a, m), m], [s0, s1] = [N1, N0];
  while (r1 !== N0) { const q = r0 / r1; [r0, r1] = [r1, r0 - q * r1]; [s0, s1] = [s1, s0 - q * s1]; }
  return ecMod_(s0, m);
}
function ecAdd_(P, Q) {
  if (!P) return Q; if (!Q) return P;
  let l;
  if (P.x === Q.x) {
    if (ecMod_(P.y + Q.y, EC_P) === N0) return null;
    l = ecMod_((N3 * P.x * P.x + EC_A) * ecInv_(N2 * P.y, EC_P), EC_P);
  } else {
    l = ecMod_((Q.y - P.y) * ecInv_(Q.x - P.x, EC_P), EC_P);
  }
  const x = ecMod_(l * l - P.x - Q.x, EC_P);
  return { x: x, y: ecMod_(l * (P.x - x) - P.y, EC_P) };
}
function ecMul_(k, P) {
  let R = null, A = P;
  while (k > N0) { if (k & N1) R = ecAdd_(R, A); A = ecAdd_(A, A); k >>= N1; }
  return R;
}

// Byte helpers (Apps Script byte arrays are signed: -128..127)
function u8_(bytes) { return bytes.map(b => b & 255); }
function s8_(bytes) { return bytes.map(b => (b > 127 ? b - 256 : b)); }
function bytesToBig_(bytes) {
  ecInit_(); return u8_(bytes).reduce((acc, b) => (acc << N8) + BigInt(b), N0); }
function bigToBytes_(n, len) {
  ecInit_();
  const out = new Array(len).fill(0);
  for (let i = len - 1; i >= 0; i--) { out[i] = Number(n & N255); n >>= N8; }
  return out;
}
function hmac256_(key, data) {
  return u8_(Utilities.computeHmacSignature(Utilities.MacAlgorithm.HMAC_SHA_256, s8_(data), s8_(key)));
}
function sha256_(bytes) {
  return u8_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s8_(bytes)));
}
function b64url_(bytes) { return Utilities.base64EncodeWebSafe(s8_(bytes)).replace(/=+$/, ''); }
function strBytes_(s) { return u8_(Utilities.newBlob(s).getBytes()); }

/** RFC 6979 deterministic k for P-256 / SHA-256. */
function rfc6979K_(d, hash) {
  ecInit_();
  const x = bigToBytes_(d, 32);
  const h = bigToBytes_(ecMod_(bytesToBig_(hash), EC_N), 32);
  let V = new Array(32).fill(1), K = new Array(32).fill(0);
  K = hmac256_(K, V.concat([0], x, h)); V = hmac256_(K, V);
  K = hmac256_(K, V.concat([1], x, h)); V = hmac256_(K, V);
  for (;;) {
    V = hmac256_(K, V);
    const k = bytesToBig_(V);
    if (k >= N1 && k < EC_N) return k;
    K = hmac256_(K, V.concat([0])); V = hmac256_(K, V);
  }
}

/** ES256 signature (r || s, 64 bytes) of message bytes with private key d. */
function es256Sign_(d, messageBytes) {
  ecInit_();
  const hash = sha256_(messageBytes);
  const z = bytesToBig_(hash);
  for (;;) {
    const k = rfc6979K_(d, hash);
    const r = ecMod_(ecMul_(k, EC_G).x, EC_N);
    if (r === N0) continue;
    const s = ecMod_(ecInv_(k, EC_N) * (z + r * d), EC_N);
    if (s === N0) continue;
    return bigToBytes_(r, 32).concat(bigToBytes_(s, 32));
  }
}

function es256Verify_(Q, messageBytes, sig) {
  ecInit_();
  const r = bytesToBig_(sig.slice(0, 32)), s = bytesToBig_(sig.slice(32));
  if (r <= N0 || r >= EC_N || s <= N0 || s >= EC_N) return false;
  const z = bytesToBig_(sha256_(messageBytes));
  const w = ecInv_(s, EC_N);
  const X = ecAdd_(ecMul_(ecMod_(z * w, EC_N), EC_G), ecMul_(ecMod_(r * w, EC_N), Q));
  return !!X && ecMod_(X.x, EC_N) === r;
}

// ---------------------------------------------------------------------------
// VAPID keys & JWT
// ---------------------------------------------------------------------------

function vapidKeys_() {
  ecInit_();
  const props = scriptProps_();
  let raw = props.getProperty('VAPID_KEYS');
  if (!raw) {
    let seed = [];
    for (let i = 0; i < 4; i++) seed = seed.concat(sha256_(strBytes_(Utilities.getUuid() + Date.now() + Math.random() + i)));
    const d = ecMod_(bytesToBig_(sha256_(seed)), EC_N - N1) + N1;
    const Q = ecMul_(d, EC_G);
    raw = JSON.stringify({ d: d.toString(16), x: Q.x.toString(16), y: Q.y.toString(16) });
    props.setProperty('VAPID_KEYS', raw);
  }
  const k = JSON.parse(raw);
  const Q = { x: BigInt('0x' + k.x), y: BigInt('0x' + k.y) };
  return {
    d: BigInt('0x' + k.d),
    Q: Q,
    publicKey: b64url_([4].concat(bigToBytes_(Q.x, 32), bigToBytes_(Q.y, 32)))
  };
}

function vapidJwt_(audience, keys) {
  const enc = obj => b64url_(strBytes_(JSON.stringify(obj)));
  const unsigned = enc({ typ: 'JWT', alg: 'ES256' }) + '.' + enc({
    aud: audience,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: prop_('BOARD_URL', 'https://github.com').replace(/\/[^/]*$/, '').replace(/\/+$/, '') || 'https://github.com'
  });
  return unsigned + '.' + b64url_(es256Sign_(keys.d, strBytes_(unsigned)));
}

// ---------------------------------------------------------------------------
// Subscriptions & outbox (Google Sheet tabs "Push" and "Outbox")
// ---------------------------------------------------------------------------

const PUSH_COLUMNS = ['token', 'endpoint', 'createdAt', 'lastSentAt', 'lastStatus', 'device', 'deviceId'];
const OUTBOX_COLUMNS = ['id', 'token', 'title', 'body', 'url', 'tag', 'createdAt', 'deliveredAt'];

const headerChecked_ = {};
const sheetMemo_ = {};
function dataSheet_(name, cols) {
  if (sheetMemo_[name]) return sheetMemo_[name];
  const sh = ensureSheet_(dataSS_(), name, cols);
  if (!headerChecked_[name]) {
    // newer versions may add columns at the end: extend the header row to match
    const width = sh.getLastColumn();
    if (width && width < cols.length) sh.getRange(1, 1, 1, cols.length).setValues([cols]);
    headerChecked_[name] = true;
  }
  sheetMemo_[name] = sh;
  return sh;
}

/**
 * A sheet whose rows are read once per request and reused until something is written through it.
 * Used for tabs that one request reads many times (Memory, People).
 */
const rowsMemo_ = {};
function trackedSheet_(name, cols) {
  if (sheetMemo_['~' + name]) return sheetMemo_['~' + name];
  const sh = dataSheet_(name, cols);
  const dirty = () => { delete rowsMemo_[name]; };
  const t = {
    _memoKey: name, _sheet: sh,
    getLastRow: () => sh.getLastRow(), getLastColumn: () => sh.getLastColumn(), getName: () => sh.getName(),
    getDataRange: () => sh.getDataRange(),
    appendRow(r) { sh.appendRow(r); dirty(); return t; },
    deleteRow(i) { sh.deleteRow(i); dirty(); return t; },
    getRange() {
      const rg = sh.getRange.apply(sh, arguments);
      return {
        getValues: () => rg.getValues(), getValue: () => rg.getValue(),
        setValues(v) { rg.setValues(v); dirty(); return this; },
        setValue(v) { rg.setValue(v); dirty(); return this; },
        clearContent() { rg.clearContent(); dirty(); return this; }
      };
    }
  };
  sheetMemo_['~' + name] = t;
  return t;
}

function rows_(sh) {
  if (sh._memoKey) {
    if (!rowsMemo_[sh._memoKey]) rowsMemo_[sh._memoKey] = readRows_(sh._sheet);
    return rowsMemo_[sh._memoKey].map(r => Object.assign({}, r));   // copies: callers may change them
  }
  return readRows_(sh);
}
function readRows_(sh) {
  const values = sh.getDataRange().getValues();
  const header = values.shift() || [];
  return values.map((row, i) => {
    const o = { _row: i + 2 };
    header.forEach((h, j) => { const v = row[j]; o[h] = v instanceof Date ? v.toISOString() : (typeof v === 'string' && v.charAt(0) === "'" ? v.slice(1) : v); });
    return o;
  });
}

/**
 * Registers this phone's push subscription and returns its token. One row per phone: a newer subscription from
 * the same signed-in device replaces its older ones, and duplicate rows for one endpoint are removed (each
 * extra row meant an extra wake-up, which showed a generic "You have an update" card next to the real one).
 */
function pushSubscribe_(endpoint, device, deviceId, oldEndpoint) {
  if (!/^https:\/\//.test(endpoint || '')) throw new Error('Invalid push subscription');
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sh = dataSheet_('Push', PUSH_COLUMNS);
    const rows = rows_(sh);
    const keep = rows.find(r => r.endpoint === endpoint);
    rows.filter(r => r !== keep && (r.endpoint === endpoint || (oldEndpoint && r.endpoint === oldEndpoint) ||
      (deviceId && r.deviceId === deviceId))).reverse().forEach(r => sh.deleteRow(r._row));
    if (keep) {
      if (deviceId && keep.deviceId !== deviceId) {
        const fresh = rows_(sh).find(r => r.endpoint === endpoint);
        if (fresh) sh.getRange(fresh._row, PUSH_COLUMNS.indexOf('deviceId') + 1).setValue(deviceId);
      }
      return keep.token;
    }
    const token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
    sh.appendRow(rowSafe_([token, endpoint, nowIso_(), '', '', String(device || '').slice(0, 120), deviceId || '']));
    log_('me', 'push-subscribe', '', String(device || ''));
    return token;
  } finally { lock.releaseLock(); }
}

function pushUnsubscribe_(endpoint) {
  const sh = dataSheet_('Push', PUSH_COLUMNS);
  rows_(sh).filter(r => r.endpoint === endpoint).reverse().forEach(r => sh.deleteRow(r._row));
}

/** Messages queued for this phone in the last 2 days that it hasn't fetched yet (under any of its rows' tokens). */
function pushPending_(token) {
  if (!token) throw new Error('Missing token');
  const subs = rows_(dataSheet_('Push', PUSH_COLUMNS));
  const me = subs.find(s => s.token === token);
  if (!me) throw new Error('Unknown device');
  const tokens = subs.filter(s => s.endpoint === me.endpoint).map(s => s.token);
  const sh = dataSheet_('Outbox', OUTBOX_COLUMNS);
  const cutoff = new Date(Date.now() - 2 * 864e5).toISOString();
  const now = nowIso_();
  const out = [];
  rows_(sh).forEach(r => {
    if (tokens.indexOf(r.token) < 0 || r.deliveredAt || r.createdAt < cutoff) return;
    out.push({ title: r.title, body: r.body, url: r.url, tag: r.tag });
    sh.getRange(r._row, OUTBOX_COLUMNS.indexOf('deliveredAt') + 1).setValue(now);
  });
  return out;
}

/** Trim delivered/old outbox rows so the sheet stays small. */
function pruneOutbox_() {
  const sh = dataSheet_('Outbox', OUTBOX_COLUMNS);
  const cutoff = new Date(Date.now() - 3 * 864e5).toISOString();
  rows_(sh).filter(r => r.createdAt < cutoff).reverse().forEach(r => sh.deleteRow(r._row));
}

/**
 * Sends a notification to every subscribed device.
 * opts: { url: 'path within the board, e.g. ./?tab=calendar', tag: 'groups/replaces notifications' }
 */
function notify_(title, body, opts) {
  opts = opts || {};
  const subsSheet = dataSheet_('Push', PUSH_COLUMNS);
  const subs = rows_(subsSheet);
  if (!subs.length) { pushRecord_(title, 0, 0, ''); return 0; }
  const outbox = dataSheet_('Outbox', OUTBOX_COLUMNS);
  const keys = vapidKeys_();
  let sent = 0, lastErr = '';
  const jwtByAud = {};
  const seen = {};
  subs.reverse().forEach(s => {   // reverse so row deletions don't shift unvisited rows
    if (seen[s.endpoint]) return;   // a duplicate row for the same phone: one message, one wake-up
    seen[s.endpoint] = true;
    outbox.appendRow(rowSafe_([Utilities.getUuid().slice(0, 8), s.token, String(title).slice(0, 120),
      String(body || '').slice(0, 400), opts.url || './', opts.tag || '', nowIso_(), '']));
    const aud = s.endpoint.match(/^https:\/\/[^/]+/)[0];
    const jwt = jwtByAud[aud] || (jwtByAud[aud] = vapidJwt_(aud, keys));
    let status;
    try {
      const res = UrlFetchApp.fetch(s.endpoint, {
        method: 'post',
        headers: { TTL: '86400', Urgency: 'high', Authorization: 'vapid t=' + jwt + ', k=' + keys.publicKey },
        payload: '',
        muteHttpExceptions: true
      });
      status = res.getResponseCode();
    } catch (e) {
      status = 'error: ' + e.message;
    }
    if (status === 404 || status === 410) {           // device unsubscribed or app removed
      lastErr = 'subscription expired (' + status + ')';
      subsSheet.deleteRow(s._row);
      return;
    }
    subsSheet.getRange(s._row, 4, 1, 2).setValues([[nowIso_(), String(status)]]);
    if (status >= 200 && status < 300) sent++; else lastErr = String(status);
  });
  pushRecord_(title, sent, Object.keys(seen).length, lastErr);
  return sent;
}

function inQuietHours_() {
  const h = Number(fmt_(new Date(), 'H'));
  const start = Number(prop_('QUIET_START', '22')), end = Number(prop_('QUIET_END', '7'));
  return start > end ? (h >= start || h < end) : (h >= start && h < end);
}

// ---------------------------------------------------------------------------
// Event reminders — runs every 5 minutes
// ---------------------------------------------------------------------------

/** Morning notifications ('morning'): 8 AM, or when quiet hours end if that is later. */
function morningHM_() { return ('0' + Math.max(8, Number(prop_('QUIET_END', '7')) || 0)).slice(-2) + ':00'; }
/** A local date and clock time in the script's time zone. */
function dayAt_(ymd, hm, plusDays) {
  const d = parseDate_(ymd), [h, mi] = hm.split(':').map(Number);
  return new Date(d.y, d.m - 1, d.d + (plusDays || 0), h, mi);
}
/** When a 'morning' / 'eve' notification for a date is due. */
function dayNotifyAt_(ymd, n) { return n === 'morning' ? dayAt_(ymd, morningHM_()) : dayAt_(ymd, '18:00', -1); }

/**
 * Task notifications, every 5 minutes with checkReminders:
 *   timed tasks ("Call parents at 3pm"): at the time, or the chosen minutes before; 'off' silences them.
 *   date-only tasks: only when chosen: 'morning' of the due date or 'eve' (6 PM the day before).
 * A notification more than 30 minutes late (e.g. Wilma was down) is skipped rather than sent stale. Keyed by date
 * + time + setting, so moving a task reminds again.
 */
function taskReminders_(reminded) {
  if (!auto_('taskTimeAlerts')) return;
  const now = Date.now(), today = today_();
  readTasks_().forEach(t => {
    if (t.status === 'done' || !t.due || t.remind === 'off') return;
    if (t.snoozeUntil && t.snoozeUntil > today) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(t.due))) return;
    let when, body, key;
    if (t.dueTime && t.remind === 'eve') {
      if (!/^\d{1,2}:\d{2}$/.test(String(t.dueTime))) return;
      when = dayNotifyAt_(t.due, 'eve').getTime();
      body = 'Tomorrow at ' + fmt_(dayAt_(t.due, t.dueTime), 'h:mm a');
      key = 'task|' + t.id + '|' + t.due + 'T' + t.dueTime + '|eve';
    } else if (t.dueTime) {
      if (!/^\d{1,2}:\d{2}$/.test(String(t.dueTime))) return;
      const lead = remindMins_(t.remind);
      const at = dayAt_(t.due, t.dueTime);
      when = at.getTime() - lead * 60000;
      const mins = Math.round((at.getTime() - Math.max(now, when)) / 60000);
      body = mins > 1 ? 'At ' + fmt_(at, 'h:mm a') + ' · in ' + mins + ' min' : 'Now · ' + fmt_(at, 'h:mm a');
      key = 'task|' + t.id + '|' + t.due + 'T' + t.dueTime + '|' + lead;
    } else if (t.remind === 'morning' || t.remind === 'eve') {
      when = dayNotifyAt_(t.due, t.remind).getTime();
      body = t.remind === 'morning' ? 'Due today' : 'Due tomorrow';
      key = 'task|' + t.id + '|' + t.due + '|' + t.remind;
    } else return;
    if (isNaN(when) || now < when || now > when + 30 * 60000 || reminded[key]) return;
    reminded[key] = now;
    notifyLogged_('⏰ ' + t.title, body + (t.details ? ' · ' + String(t.details).slice(0, 80) : ''), { url: './?tab=today', tag: 'task-' + t.id });
  });
}

/**
 * Today's and the next two days' main-calendar events (with their notification setting) for the 5-minute check,
 * cached for 10 minutes so most runs skip the Calendar call. Wilma's own calendar changes clear the cache
 * (calendarChanged_); an event added elsewhere is seen within 10 minutes, well inside the reminder lead time.
 */
function reminderEvents_() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('REMINDER_EVENTS3');
  if (hit) { try { return JSON.parse(hit); } catch (e) { /* refetch */ } }
  const evs = upcomingEvents_(3).filter(e => !e.allDay || e.notify).map(e => ({ id: e.id, title: e.title, start: e.start, end: e.end, time: e.time,
    date: e.date, location: e.location, allDay: e.allDay, notify: e.notify || '' }));
  try { cache.put('REMINDER_EVENTS3', JSON.stringify(evs), 600); } catch (e) { /* too big: no cache */ }
  return evs;
}
function calendarChanged_() { try { CacheService.getScriptCache().remove('REMINDER_EVENTS3'); } catch (e) { /* ignore */ } }

/** When an event's notification is due (ms), or null for none. */
function eventNotifyAt_(e, defaultLead) {
  const n = e.notify || '';
  if (n === 'off') return null;
  if (n === 'morning' || n === 'eve') return dayNotifyAt_(e.date, n).getTime();
  if (e.allDay) return null;
  return new Date(e.start).getTime() - (n === '' ? defaultLead : Number(n)) * 60000;
}

function checkReminders_() {
  const lead = Number(prop_('REMINDER_MINUTES', '15'));
  const props = scriptProps_();
  const reminded = JSON.parse(props.getProperty('REMINDED_EVENTS') || '{}');
  const now = Date.now();
  const evs = reminderEvents_();
  evs.forEach(e => {
    const when = eventNotifyAt_(e, lead);
    if (when === null || isNaN(when)) return;
    const n = e.notify || '';
    const late = n === 'morning' || n === 'eve' ? 30 : 10;          // minutes a run may be late and still send
    const key = e.id + '|' + e.start + '|' + n;
    if (now < when - 2 * 60000 || now > when + late * 60000 || reminded[key]) return;
    if (!e.allDay && now > new Date(e.start).getTime() + 5 * 60000) return;   // never after it started
    reminded[key] = Date.now();
    const body = e.allDay ? (n === 'eve' ? 'Tomorrow' : 'Today') + ' (all day)' :
      (n === 'eve' ? 'Tomorrow at ' : n === 'morning' ? 'Today at ' : 'Starts at ') + e.time;
    notifyLogged_('⏰ ' + e.title, body + (e.location ? ' · ' + e.location : ''), { url: './?tab=today', tag: 'event-' + e.id });
  });
  try { leaveReminders_(reminded, evs); } catch (e) { log_('wilma', 'error', '', 'Leave-by alerts: ' + e.message); }
  try { taskReminders_(reminded); } catch (e) { log_('wilma', 'error', '', 'Task reminders: ' + e.message); }
  try { travelReminders_(reminded); } catch (e) { log_('wilma', 'error', '', 'Travel reminders: ' + e.message); }
  try { textReminders_(); } catch (e) { log_('wilma', 'error', '', 'Text reminders: ' + e.message); }
  const cutoff = now - 3 * 864e5;
  Object.keys(reminded).forEach(k => { if (reminded[k] < cutoff) delete reminded[k]; });
  props.setProperty('REMINDED_EVENTS', JSON.stringify(reminded));
}

/** Whether the last notification reached any device (PUSH_LAST), so a failure shows in Settings instead of passing silently. */
function pushRecord_(title, sent, devices, err) {
  try {
    scriptProps_().setProperty('PUSH_LAST', JSON.stringify({ at: nowIso_(), title: String(title).slice(0, 60), sent: sent, devices: devices, err: String(err || '').slice(0, 120) }));
  } catch (e) { /* properties full: skip */ }
}

/** Reminders also go in the Log, so "why didn't I get it?" can be answered. */
function notifyLogged_(title, body, opts) {
  let sent = 0, err = '';
  try { sent = notify_(title, body, opts); } catch (e) { err = e.message; pushRecord_(title, 0, 0, err); }
  log_('wilma', 'push', '', String(title).slice(0, 80) + ' → ' + sent + ' device(s)' + (err ? ' · ' + err : ''));
  return sent;
}

/** Settings / status light: the last notification reached no device. */
function pushHealth_() {
  const last = JSON.parse(prop_('PUSH_LAST', '{}') || '{}');
  if (!last.at || last.sent || Date.now() - new Date(last.at).getTime() > 2 * 864e5) return [];
  return [{ job: 'push', label: 'Notifications', since: last.at,
    message: '"' + last.title + '" (' + fmt_(new Date(last.at), 'EEE h:mm a') + ') reached no device' +
      (last.devices ? ' (the push service refused it)' : ': no phone is signed up for notifications') + '. Open Settings → Push notifications → Manage and turn them on again.',
    detail: last.err || '' }];
}

// ---------------------------------------------------------------------------
// Self-test — run from the editor: checks the signing code works in this runtime
// ---------------------------------------------------------------------------

function testPush() {
  const keys = vapidKeys_();
  const msg = strBytes_('wilma-self-test');
  const ok = es256Verify_(keys.Q, msg, es256Sign_(keys.d, msg));
  Logger.log('Signature self-test: ' + (ok ? 'OK' : 'FAILED'));
  const n = notify_('Wilma test', 'Push notifications are working.', { tag: 'test' });
  Logger.log('Sent to ' + n + ' device(s).');
}
