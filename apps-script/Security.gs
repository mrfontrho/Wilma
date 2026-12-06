/**
 * Signed-in devices. Entering the access code gives a device its own random sign-in key, so the access code
 * itself is never kept on a phone. Each device can be signed out from Settings, keys expire after 180 days
 * without use, and changing ACCESS_CODE signs out every device. Only a SHA-256 hash of each key is stored
 * (in the "Devices" tab), so a copy of the sheet cannot be used to sign in.
 */

const DEVICE_COLUMNS = ['id', 'keyHash', 'name', 'createdAt', 'lastUsedAt', 'codeHash'];
const DEVICE_IDLE_DAYS = 180;

function devicesSheet_() { return dataSheet_('Devices', DEVICE_COLUMNS); }

function sha256Hex_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(s), Utilities.Charset.UTF_8)
    .map(b => ('0' + (b & 0xff).toString(16)).slice(-2)).join('');
}

/** Compares two strings in time that does not depend on where they differ. */
function sameSecret_(a, b) {
  a = String(a || ''); b = String(b || '');
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0 && a.length > 0;
}

/**
 * Fingerprint of the current access code; when the code changes, every device key stops working.
 * Mixed with a random secret kept in Script Properties, so the sheet alone can't be used to guess the code.
 */
function codeHash_() {
  let salt = prop_('DEVICE_SECRET', '');
  if (!salt) {
    salt = Utilities.getUuid() + Utilities.getUuid();
    PropertiesService.getScriptProperties().setProperty('DEVICE_SECRET', salt);
  }
  return sha256Hex_(salt + ':' + prop_('ACCESS_CODE', '')).slice(0, 24);
}

/** Creates a sign-in key for a device that has just entered the right access code. */
function deviceSignIn_(name) {
  const key = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  const rec = {
    id: Utilities.getUuid().slice(0, 8), keyHash: sha256Hex_(key), name: String(name || 'Device').slice(0, 80),
    createdAt: nowIso_(), lastUsedAt: nowIso_(), codeHash: codeHash_()
  };
  writeRow_(devicesSheet_(), DEVICE_COLUMNS, rec);
  log_('me', 'sign-in', rec.id, rec.name);
  return { session: key, deviceId: rec.id };
}

/**
 * Returns the device record for a sign-in key, or null. Valid keys are cached for 6 hours so most requests
 * don't read the sheet; last-used is updated at most once every 6 hours.
 */
function deviceFor_(key) {
  if (!key || String(key).length < 40) return null;
  const hash = sha256Hex_(key);
  const cache = CacheService.getScriptCache();
  const code = codeHash_();
  const hit = cache.get('dev_' + hash);
  if (hit) { const d = JSON.parse(hit); if (d.codeHash === code) return d; }
  const sh = devicesSheet_();
  const rec = rows_(sh).find(r => r.keyHash === hash);
  if (!rec || rec.codeHash !== code) return null;
  const idle = Date.now() - new Date(rec.lastUsedAt || rec.createdAt).getTime();
  if (idle > DEVICE_IDLE_DAYS * 864e5) { sh.deleteRow(rec._row); return null; }
  rec.lastUsedAt = nowIso_();
  sh.getRange(rec._row, DEVICE_COLUMNS.indexOf('lastUsedAt') + 1).setValue(rec.lastUsedAt);
  const d = { id: rec.id, name: rec.name, codeHash: rec.codeHash };
  cache.put('dev_' + hash, JSON.stringify(d), 6 * 3600);
  return d;
}

function listDevices_(currentId) {
  const code = codeHash_();
  return rows_(devicesSheet_()).filter(r => r.codeHash === code).map(r => ({
    id: r.id, name: r.name, createdAt: r.createdAt, lastUsedAt: r.lastUsedAt, current: r.id === currentId
  })).sort((a, b) => (a.lastUsedAt < b.lastUsedAt ? 1 : -1));
}

/** Signs out one device (by id), or every device except `keepId` when all is true. */
function revokeDevices_(opts, keepId) {
  const sh = devicesSheet_();
  const cache = CacheService.getScriptCache();
  let n = 0;
  rows_(sh).reverse().forEach(r => {
    const match = opts.all ? r.id !== keepId : r.id === opts.id;
    if (!match) return;
    cache.remove('dev_' + r.keyHash);
    sh.deleteRow(r._row);
    n++;
  });
  log_('me', 'sign-out', opts.id || 'others', n + ' device(s)');
  return n;
}

/** Security checks shown with the system status in Settings. */
function securityIssues_() {
  const issues = [];
  const code = prop_('ACCESS_CODE', '');
  if (code && (code.length < 8 || /^\d{1,7}$/.test(code) || /^(.)\1+$/.test(code))) {
    issues.push({ job: 'security', minor: true, label: 'Access code', message: 'The access code is short or easy to guess. Use at least 8 characters with letters and numbers (change ACCESS_CODE in Script Properties; every device will need the new code).' });
  }
  return issues;
}
