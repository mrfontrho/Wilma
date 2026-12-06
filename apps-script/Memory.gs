/**
 * Memory: people and things to remember (birthdays, sizes, gift ideas, phone numbers,
 * document expiry dates...). Stored in the "Memory" sheet tab; Claude sees it when answering
 * questions and planning, and dates turn into reminders.
 *
 * kinds:
 *   fact      — anything to remember ("Leo's shoe size is 5")
 *   birthday  — yearly; gift reminder task + notification ahead of the date
 *   anniversary — yearly, like birthday
 *   expiry    — one-off date (passport, insurance, warranty); renewal task ahead of it
 *   date      — other one-off date worth a heads-up
 */

const MEMORY_COLUMNS = ['id', 'kind', 'subject', 'detail', 'date', 'createdAt', 'updatedAt', 'source', 'lastReminded', 'personId'];
const MEMORY_KINDS = ['fact', 'birthday', 'anniversary', 'expiry', 'date'];

function memorySheet_() { return trackedSheet_('Memory', MEMORY_COLUMNS); }

function readMemory_() {
  return rows_(memorySheet_()).map(r => {
    if (typeof r.date === 'string') r.date = r.date.replace(/^'/, '');
    if (r.date && String(r.date).length > 10) { r.dateCell = true; r.date = fmt_(new Date(r.date)); }   // an old date cell, not text
    return r;
  });
}

/**
 * One-time repair: birthdays and anniversaries saved without a year were turned into the year 2000 by Sheets.
 * Those (date cells in 2000) go back to "year unknown"; the user is told who, in case someone really was born in 2000.
 * Every other date is rewritten as text so it can't be converted again.
 */
function fixMemoryDates_() {
  if (prop_('MEMORY_DATE_FIX_1', '')) return;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;
  try {
    if (prop_('MEMORY_DATE_FIX_1', '')) return;
    const sh = memorySheet_();
    const fixed = [];
    readMemory_().forEach(m => {
      if (!m.dateCell) return;
      if ((m.kind === 'birthday' || m.kind === 'anniversary') && m.date.slice(0, 4) === '2000') {
        m.date = '0000' + m.date.slice(4);
        m.lastReminded = '';
        fixed.push(m.subject + (m.kind === 'anniversary' ? ' (anniversary)' : ''));
      }
      delete m.dateCell;
      writeMemoryRow_(sh, m);
    });
    scriptProps_().setProperty('MEMORY_DATE_FIX_1', today_());
    if (fixed.length) {
      log_('wilma', 'date-fix', '', 'Year removed (was shown as 2000): ' + fixed.join(', '));
      try {
        notify_('🎂 Fixed ' + fixed.length + ' birthday' + (fixed.length === 1 ? '' : 's') + ' with no year',
          'These were wrongly showing the year 2000: ' + fixed.slice(0, 8).join(', ') + (fixed.length > 8 ? '…' : '') +
          '. If anyone really was born in 2000, add the year back on their profile.', { url: './?tab=memory', tag: 'date-fix' });
      } catch (e) { /* push not set up */ }
    }
  } finally { lock.releaseLock(); }
}

/**
 * Dates are written as text (leading apostrophe, not stored): otherwise Google Sheets turns them into date cells,
 * and reads "0000-12-09" (a birthday with no year) as 9 Dec 2000, inventing a birth year and an age.
 */
function memoryCells_(m) {
  return rowSafe_(MEMORY_COLUMNS.map(c => {
    const v = m[c] === undefined ? '' : m[c];
    return c === 'date' && v ? "'" + String(v).replace(/^'/, '') : v;
  }));
}

function writeMemoryRow_(sh, m) {
  const row = memoryCells_(m);
  if (m._row) sh.getRange(m._row, 1, 1, row.length).setValues([row]);
  else sh.appendRow(row);
}

function normDate_(d) {
  d = String(d || '').trim();
  if (!d) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
  if (/^--\d{2}-\d{2}$/.test(d)) return '0000' + d.slice(1);     // month-day only, e.g. birthday without year
  if (/^\d{2}-\d{2}$/.test(d)) return '0000-' + d;
  throw new Error('Dates must look like YYYY-MM-DD (or MM-DD for a birthday without a year)');
}

/**
 * Adds a memory, or updates one. With an id, fields that are left out keep their current value
 * (so "change Leo's birthday to March 3" only needs id + date); an empty date clears it.
 */
function remember_(m, source) {
  m = Object.assign({}, m);
  if (m.id) {
    const cur = readMemory_().find(x => x.id === m.id);
    if (!cur) throw new Error('That memory no longer exists. It may have been deleted.');
    ['kind', 'subject', 'detail', 'date', 'personId'].forEach(k => { if (m[k] === undefined || m[k] === null) m[k] = cur[k]; });
  }
  // Phone, email and address are profile details, not memory rows
  if (PERSON_FIELD_KINDS.indexOf(m.kind) >= 0) {
    const value = String(m.detail || '').trim();
    if (!value) throw new Error('No ' + m.kind + ' given');
    const p = savePerson_(Object.assign({ id: m.personId || undefined, name: m.personId ? undefined : m.subject }, { [m.kind]: value }), source);
    return { id: p.id, personId: p.id };
  }
  // Link to a person: birthdays and anniversaries always belong to one (a profile is created if needed);
  // facts belong to a person when the subject names one, or when marked aboutPerson.
  if (!m.personId && String(m.subject || '').trim()) {
    const p = (m.kind === 'birthday' || m.kind === 'anniversary' || m.aboutPerson) ? ensurePerson_(m.subject, source) :
      (m.kind === 'fact' || !m.kind ? findPerson_(m.subject) : null);
    if (p) { m.personId = p.id; m.subject = p.name; }
  }
  if (m.personId && !m.id && (m.kind === 'fact' || !m.kind) && !m._noMerge) {
    // new information about a person: email facts are merged into the existing bullets
    return addPersonFact_(m.personId, m.detail || m.subject, source, source === 'email');
  }
  const kind = MEMORY_KINDS.indexOf(m.kind) >= 0 ? m.kind : 'fact';
  const subject = String(m.subject || '').trim().slice(0, 120);
  const detail = String(m.detail || '').trim().slice(0, 1000);
  if (!subject && !detail) throw new Error('Nothing to remember');
  const date = normDate_(m.date);
  if ((kind === 'birthday' || kind === 'anniversary' || kind === 'expiry') && !date) throw new Error('A ' + kind + ' needs a date');
  const sh = memorySheet_();
  const all = readMemory_();
  let existing = m.id ? all.find(x => x.id === m.id) : null;
  if (!existing && (kind === 'birthday' || kind === 'anniversary')) {
    existing = all.find(x => x.kind === kind && (m.personId ? x.personId === m.personId : String(x.subject).toLowerCase() === subject.toLowerCase()));
  }
  if (!existing) {
    existing = all.find(x => x.kind === kind && String(x.subject).toLowerCase() === subject.toLowerCase() &&
      String(x.detail).toLowerCase() === detail.toLowerCase());
  }
  const rec = existing || { id: Utilities.getUuid().slice(0, 8), createdAt: nowIso_(), lastReminded: '' };
  if (existing && String(existing.date) !== date) rec.lastReminded = '';   // date changed: reminders start afresh
  Object.assign(rec, { kind: kind, subject: subject, detail: detail, date: date, updatedAt: nowIso_(), source: source || rec.source || 'me', personId: m.personId || rec.personId || '' });
  writeMemoryRow_(sh, rec);
  log_(source || 'me', 'remember', rec.id, subject + ': ' + detail.slice(0, 80));
  return rec;
}

function forget_(id) {
  if (!id) throw new Error('Which memory?');
  const sh = memorySheet_();
  const rec = readMemory_().find(x => x.id === id);
  if (!rec) throw new Error('Memory not found');
  sh.deleteRow(rec._row);
  log_('me', 'forget', id, rec.subject);
}

function memoryForPrompt_() {
  return readMemory_().slice(0, 400).map(m => {
    const o = { id: m.id, kind: m.kind, subject: m.subject, detail: m.detail };
    if (m.date) o.date = m.date;
    if (m.personId) o.personId = m.personId;
    return o;
  });
}

/** Next occurrence (YYYY-MM-DD) of a yearly date on/after today. */
function nextYearly_(date, today) {
  const md = date.slice(5);
  const y = Number(today.slice(0, 4));
  let candidate = y + '-' + md;
  if (md === '02-29') {
    const leap = (yr) => (yr % 4 === 0 && yr % 100 !== 0) || yr % 400 === 0;
    if (!leap(y)) candidate = y + '-02-28';
  }
  if (candidate < today) return nextYearly_(date, (y + 1) + '-01-01');
  return candidate;
}

/** A memory's subject with the person's other names, e.g. "Paul Racone (Teacher Paul)". */
function displayName_(m) {
  if (!m.personId) return m.subject;
  const p = safe_(readPeople_, []).find(x => x.id === m.personId);   // rows are cached per request
  return p ? (String(p.aliases || '').trim() ? p.name + ' (' + String(p.aliases).trim() + ')' : p.name) : m.subject;
}

function daysUntil_(from, to) {
  const a = new Date(from + 'T12:00:00Z'), b = new Date(to + 'T12:00:00Z');
  return Math.round((b - a) / 864e5);
}

/** Upcoming dated memories within `days`, for briefings and the board. */
function upcomingMemoryDates_(days) {
  const today = today_();
  const out = [];
  readMemory_().forEach(m => {
    if (!m.date) return;
    const yearly = m.kind === 'birthday' || m.kind === 'anniversary';
    if (!yearly && m.date.startsWith('0000')) return;
    const when = yearly ? nextYearly_(m.date, today) : m.date;
    const d = daysUntil_(today, when);
    if (d < 0 || d > days) return;
    const age = yearly && !m.date.startsWith('0000') ? Number(when.slice(0, 4)) - Number(m.date.slice(0, 4)) : null;
    out.push({ id: m.id, kind: m.kind, subject: m.subject, display: displayName_(m), detail: m.detail, when: when, inDays: d, turning: age, personId: m.personId || '' });
  });
  return out.sort((a, b) => a.inDays - b.inDays);
}

/**
 * Daily: creates gift / renewal tasks and sends heads-up notifications.
 * Birthdays & anniversaries: task 10 days ahead (gift/card), notification 10 days ahead and on the day.
 * Expiry: renewal task 60 days ahead, notifications at 60 and 14 days.
 */
function memoryReminders_() {
  const today = today_();
  const sh = memorySheet_();
  readMemory_().forEach(m => {
    if (!m.date) return;
    const yearly = m.kind === 'birthday' || m.kind === 'anniversary';
    if (!yearly && (m.date.startsWith('0000') || (m.kind !== 'expiry' && m.kind !== 'date'))) return;
    const when = yearly ? nextYearly_(m.date, today) : m.date;
    const d = daysUntil_(today, when);
    const stamp = when + ':' + d;
    if (String(m.lastReminded) === stamp) return;
    let sent = false;

    if (yearly && (d === 10 || d === 0 || d === 3)) {
      const label = m.kind === 'birthday' ? 'birthday' : 'anniversary';
      const age = !m.date.startsWith('0000') ? Number(when.slice(0, 4)) - Number(m.date.slice(0, 4)) : null;
      if (d === 10 && auto_('giftTasks')) {
        addTask_({
          title: (m.kind === 'birthday' ? 'Birthday gift / card: ' : 'Anniversary plans: ') + displayName_(m),
          details: label.charAt(0).toUpperCase() + label.slice(1) + ' on ' + when + (age ? ' (turning ' + age + ')' : '') +
            (m.detail ? '. Notes: ' + m.detail : ''),
          due: fmt_(new Date(new Date(when + 'T12:00:00').getTime() - 3 * 864e5)), category: 'family', priority: 'normal',
          needsDecision: false, waitingOn: '', source: 'memory'
        }, 'wilma');
      }
      const Label = label.charAt(0).toUpperCase() + label.slice(1);
      if (auto_('dateAlerts')) notify_(d === 0 ? '🎉 ' + Label + ' today: ' + displayName_(m) : '🎁 ' + Label + ' in ' + d + ' days: ' + displayName_(m),
        (age ? 'Turning ' + age + '. ' : '') + (m.detail || ''), { url: './?tab=memory', tag: 'mem-' + m.id });
      sent = true;
    }
    if (m.kind === 'expiry' && (d === 60 || d === 14 || d === 0)) {
      if (d === 60 && auto_('renewalTasks')) {
        addTask_({
          title: 'Renew ' + m.subject, details: 'Expires ' + when + (m.detail ? '. ' + m.detail : ''),
          due: fmt_(new Date(new Date(when + 'T12:00:00').getTime() - 21 * 864e5)), category: 'personal', priority: 'high',
          needsDecision: false, waitingOn: '', source: 'memory'
        }, 'wilma');
      }
      if (auto_('renewalAlerts')) notify_(d === 0 ? '⚠️ ' + m.subject + ' expires today' : '📄 ' + m.subject + ' expires in ' + d + ' days',
        m.detail || '', { url: './?tab=memory', tag: 'mem-' + m.id });
      sent = true;
    }
    if (m.kind === 'date' && (d === 7 || d === 0)) {
      if (auto_('otherDateAlerts')) notify_(d === 0 ? '📌 Today: ' + m.subject : '📌 In a week: ' + m.subject, m.detail || '', { url: './?tab=memory', tag: 'mem-' + m.id });
      sent = true;
    }
    if (sent) { m.lastReminded = stamp; writeMemoryRow_(sh, m); }
  });
}

/**
 * Bulk import (e.g. birthdays from a contacts file). Skips entries that already exist
 * (same kind + subject); writes all new rows in one go. Returns counts.
 */
function rememberBatch_(items) {
  if (!Array.isArray(items) || !items.length) throw new Error('Nothing to import');
  const sh = memorySheet_();
  const existing = {};
  const people = readPeople_();
  readMemory_().forEach(m => { existing[m.kind + '|' + String(m.subject).toLowerCase()] = true; if (m.personId) existing[m.kind + '|' + m.personId] = true; });
  const rows = [];
  let skipped = 0;
  items.slice(0, 1000).forEach(it => {
    const kind = MEMORY_KINDS.indexOf(it.kind) >= 0 ? it.kind : 'birthday';
    const subject = String(it.subject || '').trim().slice(0, 120);
    let date;
    try { date = normDate_(it.date); } catch (e) { skipped++; return; }
    if (!subject || !date) { skipped++; return; }
    const key = kind + '|' + subject.toLowerCase();
    if (existing[key]) { skipped++; return; }
    const known = findPerson_(subject, people);
    if (known && existing[kind + '|' + known.id]) { skipped++; return; }
    existing[key] = true;
    const person = (kind === 'birthday' || kind === 'anniversary') ? ensurePerson_(subject, 'contacts import', people) : null;
    if (person) existing[kind + '|' + person.id] = true;
    const rec = { id: Utilities.getUuid().slice(0, 8), kind: kind, subject: subject, detail: String(it.detail || '').slice(0, 300),
      date: date, createdAt: nowIso_(), updatedAt: nowIso_(), source: 'contacts import', lastReminded: '', personId: person ? person.id : '' };
    if (person) rec.subject = person.name;
    rows.push(memoryCells_(rec));
  });
  if (rows.length) {
    const start = Math.max(sh.getLastRow(), 1) + 1;
    sh.getRange(start, 1, rows.length, MEMORY_COLUMNS.length).setValues(rows);
    log_('me', 'remember', '', 'Imported ' + rows.length + ' dates from contacts');
  }
  return { added: rows.length, skipped: skipped };
}
