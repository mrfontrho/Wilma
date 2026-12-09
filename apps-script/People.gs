/**
 * People profiles. Each person has a profile ("People" tab) with contact details, and their dated memories
 * (birthday, anniversary) and key facts live in the Memory tab linked by personId — so reminders, gift tasks
 * and text suggestions keep working from the same rows. Each fact is one short bullet that can be edited or
 * deleted on its own; facts arriving from emails are merged into the existing bullets rather than piling up.
 */

const PEOPLE_COLUMNS = ['id', 'name', 'aliases', 'relationship', 'phone', 'email', 'address', 'createdAt', 'updatedAt', 'source'];
const PERSON_FIELD_KINDS = ['phone', 'email', 'address'];   // memory "kinds" that set a profile field instead of adding a row
const MAX_FACT_CHARS = 160;

function peopleSheet_() { return trackedSheet_('People', PEOPLE_COLUMNS); }

function readPeople_() {
  return rows_(peopleSheet_()).map(p => {
    p.name = String(p.name || ''); p.aliases = String(p.aliases || '');
    p.phone = p.phone ? String(p.phone).replace(/^'/, '') : '';
    return p;
  });
}

function writePerson_(p) {
  writeRow_(peopleSheet_(), PEOPLE_COLUMNS, Object.assign({}, p, { phone: p.phone ? "'" + String(p.phone).replace(/^'/, '') : '', updatedAt: nowIso_() }));
}

const normName_ = (s) => String(s || '').toLowerCase().replace(/['’]s\b/g, '').replace(/[^a-z0-9& ]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Finds a person by name or alias; a first name alone matches when only one person has it. */
function findPerson_(name, people) {
  const n = normName_(name);
  if (!n) return null;
  people = people || readPeople_();
  const names = (p) => [p.name].concat(String(p.aliases || '').split(',')).map(normName_).filter(Boolean);
  const exact = people.find(p => names(p).indexOf(n) >= 0);
  if (exact) return exact;
  if (n.indexOf(' ') < 0) {
    const byFirst = people.filter(p => names(p).some(x => x.split(' ')[0] === n));
    if (byFirst.length === 1) return byFirst[0];
  }
  return null;
}

function ensurePerson_(name, source, people) {
  const found = findPerson_(name, people);
  if (found) return found;
  const clean = String(name || '').trim().slice(0, 80);
  if (!clean) throw new Error('A person needs a name');
  const p = { id: 'p' + Utilities.getUuid().slice(0, 7), name: clean, aliases: '', relationship: '', phone: '', email: '', address: '',
    createdAt: nowIso_(), source: source || 'me' };
  writePerson_(p);
  const row = Object.assign({ _row: peopleSheet_().getLastRow() }, p);
  if (people) people.push(row);
  log_(source || 'me', 'person', p.id, 'New profile: ' + clean);
  return row;
}

/** US numbers as "(555) 010-0200"; anything else (international, extensions) kept as typed. */
function formatPhone_(v) {
  const raw = String(v || '').trim().replace(/^'/, '');
  if (!raw) return '';
  let d = raw.replace(/\D/g, '');
  if (raw.charAt(0) !== '+' || /^\+1\D*\d/.test(raw)) {
    if (d.length === 11 && d.charAt(0) === '1') d = d.slice(1);
    if (d.length === 10) return '(' + d.slice(0, 3) + ') ' + d.slice(3, 6) + '-' + d.slice(6);
  }
  return raw.replace(/[^\d+()\- .x]/gi, '').slice(0, 25);
}
function cleanPhone_(v) { return formatPhone_(v); }

/** Once: reformat phone numbers saved before formatting existed (profiles, saved contacts, text drafts). */
function formatSavedPhones_() {
  if (prop_('PHONE_FORMAT_2', '')) return;
  readPeople_().forEach(p => { const f = formatPhone_(p.phone); if (p.phone && f !== p.phone) { p.phone = f; writePerson_(p); } });
  const cs = contactsSheet_();
  readContacts_().forEach(c => { const f = formatPhone_(c.phone); if (c.phone && f !== c.phone) cs.getRange(c._row, 2).setValue(asText_(f)); });
  readTexts_().forEach(t => { const f = formatPhone_(t.phone); if (t.phone && f !== t.phone && ['scheduled', 'notified'].indexOf(t.status) >= 0) { t.phone = f; writeText_(t); } });
  scriptProps_().setProperty('PHONE_FORMAT_2', today_());
}

/**
 * Creates or updates a profile. Fields left out keep their value. birthday / anniversary ('' to remove)
 * are stored as linked Memory rows so the existing reminders handle them.
 */
function savePerson_(p, source) {
  p = p || {};
  const people = readPeople_();
  let rec = p.id ? people.find(x => x.id === p.id) : (p.name ? findPerson_(p.name, people) : null);
  if (p.id && !rec) throw new Error('That person no longer exists.');
  if (!rec) rec = ensurePerson_(p.name, source, people);
  const oldName = rec.name;
  // Without an id the name only finds (or creates) the person; renaming needs the id
  if (p.id && p.name !== undefined && String(p.name).trim()) rec.name = String(p.name).trim().slice(0, 80);
  if (p.aliases !== undefined) rec.aliases = String(p.aliases).split(',').map(s => s.trim()).filter(Boolean).join(', ').slice(0, 200);
  if (p.relationship !== undefined) rec.relationship = String(p.relationship).trim().slice(0, 60);
  if (p.phone !== undefined) rec.phone = cleanPhone_(p.phone);
  if (p.email !== undefined) rec.email = String(p.email).trim().slice(0, 120);
  if (p.address !== undefined) rec.address = String(p.address).trim().slice(0, 300);
  writePerson_(rec);
  // keep linked memory rows labelled with the person's current name
  if (rec.name !== oldName) {
    const sh = memorySheet_();
    readMemory_().filter(m => m.personId === rec.id).forEach(m => { m.subject = rec.name; writeMemoryRow_(sh, m); });
  }
  ['birthday', 'anniversary'].forEach(kind => {
    if (p[kind] === undefined) return;
    const row = readMemory_().find(m => m.personId === rec.id && m.kind === kind);
    if (!String(p[kind]).trim()) { if (row) forget_(row.id); return; }
    remember_({ id: row ? row.id : undefined, kind: kind, subject: rec.name, detail: row ? row.detail : '', date: p[kind], personId: rec.id }, source || 'me');
  });
  log_(source || 'me', 'person', rec.id, 'Updated profile: ' + rec.name);
  return rec;
}

/** Deletes a profile and the birthday, anniversary and facts linked to it. */
function deletePerson_(id) {
  const rec = readPeople_().find(x => x.id === id);
  if (!rec) throw new Error('That person no longer exists.');
  const sh = memorySheet_();
  readMemory_().filter(m => m.personId === id).reverse().forEach(m => sh.deleteRow(m._row));
  peopleSheet_().deleteRow(rec._row);
  // off the tag list straight away
  const pins = pinnedTags_();
  if (pins.indexOf(id) >= 0) scriptProps_().setProperty('TAG_PEOPLE', JSON.stringify(pins.filter(x => x !== id)));
  log_('me', 'person-delete', id, rec.name);
}

/** Profiles with their dates and key facts, for the board. */
/**
 * Keeps profiles complete without any AI: notes whose subject is a person's name or other name get linked to
 * them, and text saved along with a birthday or anniversary becomes a key-fact bullet (where it can be edited).
 */
function tidyLinks_() {
  const people = readPeople_();
  if (!people.length) return;
  const sh = memorySheet_();
  readMemory_().forEach(m => {
    if (!m.personId && (m.kind === 'fact' || m.kind === 'date') && String(m.subject).trim()) {
      const p = findPerson_(m.subject, people);
      if (p) {
        if (m.kind === 'fact' && !String(m.detail || '').trim()) m.detail = String(m.subject);
        m.personId = p.id; m.subject = p.name; writeMemoryRow_(sh, m);
      }
    } else if (m.personId && (m.kind === 'birthday' || m.kind === 'anniversary') && String(m.detail || '').trim()) {
      const note = String(m.detail).trim();
      m.detail = ''; writeMemoryRow_(sh, m);
      remember_({ kind: 'fact', subject: m.subject, detail: note.slice(0, 300), personId: m.personId, _noMerge: true }, m.source || 'me');
    }
  });
}

/** Unlinked notes that mention a person's first name or other names, offered on their profile ("Add to profile"). */
function relatedNotes_(p, mem) {
  const names = [p.name.split(/\s+/)[0]].concat(String(p.aliases || '').split(',')).map(s => s.trim()).filter(s => s.length >= 3);
  if (!names.length) return [];
  const rx = new RegExp('\\b(' + names.map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')\\b', 'i');
  return mem.filter(m => !m.personId && m.kind !== 'expiry' && rx.test(String(m.subject) + ' ' + String(m.detail || '')))
    .slice(0, 10).map(m => ({ id: m.id, kind: m.kind, subject: m.subject, detail: m.detail, date: m.date }));
}

function linkMemory_(id, personId) {
  const person = readPeople_().find(x => x.id === personId);
  if (!person) throw new Error('That person no longer exists.');
  const m = readMemory_().find(x => x.id === id);
  if (!m) throw new Error('That memory no longer exists.');
  if (m.kind === 'fact' && !String(m.detail || '').trim()) m.detail = String(m.subject);
  else if (m.kind === 'fact' && normName_(m.subject) !== normName_(person.name) && !findPerson_(m.subject, [person])) m.detail = m.subject + ': ' + m.detail;
  m.personId = person.id; m.subject = person.name;
  writeMemoryRow_(memorySheet_(), m);
  tidyLinks_();
  return m;
}

function peopleData_() {
  safe_(tidyLinks_, null);
  const mem = readMemory_();
  const today = today_();
  const links = safe_(readLinks_, {});
  return readPeople_().map(p => {
    const mine = mem.filter(m => m.personId === p.id);
    const dated = (kind) => {
      const m = mine.find(x => x.kind === kind);
      if (!m || !m.date) return null;
      const when = nextYearly_(m.date, today);
      const turning = !m.date.startsWith('0000') ? Number(when.slice(0, 4)) - Number(m.date.slice(0, 4)) : null;
      return { id: m.id, date: m.date, next: when, inDays: daysUntil_(today, when), turning: turning, detail: m.detail };
    };
    return {
      id: p.id, name: p.name, aliases: p.aliases, relationship: p.relationship, phone: p.phone, email: p.email, address: p.address,
      birthday: dated('birthday'), anniversary: dated('anniversary'),
      facts: mine.filter(m => m.kind === 'fact').map(m => ({ id: m.id, text: m.detail, updatedAt: m.updatedAt, source: m.source })),
      dates: mine.filter(m => m.kind === 'date' || m.kind === 'expiry').map(m => ({ id: m.id, kind: m.kind, detail: m.detail, date: m.date })),
      related: relatedNotes_(p, mem),
      links: safe_(() => personLinks_(p.id, links), [])
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

function peopleForPrompt_() {
  return readPeople_().slice(0, 200).map(p => {
    const o = { id: p.id, name: p.name };
    ['aliases', 'relationship', 'phone', 'email', 'address'].forEach(k => { if (p[k]) o[k] = p[k]; });
    return o;
  });
}

/**
 * For reading email: PEOPLE plus each child's key facts (school, grade, teacher, team…), so a school email can be
 * tied to the right child even when it doesn't name them.
 */
function peopleWithKidFacts_() {
  const list = peopleForPrompt_().slice(0, 60);
  const kids = list.filter(p => KID_RE.test(String(p.relationship || '')));
  if (!kids.length) return list;
  const mem = safe_(readMemory_, []);
  kids.forEach(k => {
    const facts = mem.filter(m => m.personId === k.id && m.kind === 'fact').map(m => String(m.detail || m.subject || '').slice(0, 120)).filter(Boolean).slice(0, 8);
    if (facts.length) k.facts = facts;
  });
  return list;
}

// ---------------------------------------------------------------------------
// Learned links: details that came with a child's name (teacher, class, grade, school, team, coach, club, the
// original sender). When an email or message names one child and Claude lists the details beside the name, Wilma
// keeps them, so a later email that only says "Mrs. Lopez's class" or "Hornets practice" is tied to the same child.
// Only details learned from a NAMED child count, so a guess never teaches Wilma anything. A detail seen with two
// children (e.g. a shared school) is kept as shared and is not enough on its own. Shown, and removable, on the
// person's profile.
// ---------------------------------------------------------------------------

const PEOPLE_LINKS_MAX = 80;

function linkKey_(s) {
  return String(s || '').toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[^a-z0-9@.' &-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function readLinks_() {
  try { const o = JSON.parse(scriptProps_().getProperty('PEOPLE_LINKS') || '{}'); return o && typeof o === 'object' ? o : {}; } catch (e) { return {}; }
}

function saveLinks_(links) {
  let keys = Object.keys(links);
  if (keys.length > PEOPLE_LINKS_MAX) {
    keys.sort((a, b) => String(links[b].d || '').localeCompare(String(links[a].d || '')));
    keys.slice(PEOPLE_LINKS_MAX).forEach(k => delete links[k]);
  }
  scriptProps_().setProperty('PEOPLE_LINKS', JSON.stringify(links));
}

/**
 * Remember the details that came with one named person. ids: one person id (an event for two children, or for the
 * user, teaches nothing). clues: short phrases from the email or message. Returns how many were kept.
 */
function learnPeopleLinks_(ids, clues) {
  const list = String(ids || '').split(',').filter(Boolean);
  if (list.length !== 1 || list[0] === 'me' || !Array.isArray(clues) || !clues.length) return 0;
  const id = list[0];
  const people = safe_(readPeople_, []);
  const person = people.find(p => p.id === id);
  if (!person) return 0;
  // the person's own names are not clues
  const own = [person.name, person.name.split(' ')[0]].concat(String(person.aliases || '').split(',')).map(linkKey_).filter(Boolean);
  const links = readLinks_();
  let n = 0;
  clues.slice(0, 6).forEach(c => {
    const text = String(c || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const key = linkKey_(text);
    if (key.length < 3 || own.indexOf(key) >= 0 || /^[\d\s:/.-]+$/.test(key)) return;
    if (people.some(p => p.id !== id && linkKey_(p.name.split(' ')[0]) === key)) return;
    const cur = links[key] || { t: text, p: {} };
    cur.p[id] = (cur.p[id] || 0) + 1;
    cur.d = today_();
    links[key] = cur;
    n++;
  });
  if (n) saveLinks_(links);
  return n;
}

/** One person's learned links for their profile: [{ key, text, count }] (shared ones flagged). */
function personLinks_(id, links) {
  links = links || readLinks_();
  return Object.keys(links).filter(k => links[k].p && links[k].p[id])
    .map(k => ({ key: k, text: links[k].t, count: links[k].p[id], shared: Object.keys(links[k].p).length > 1 }))
    .sort((a, b) => b.count - a.count);
}

function forgetPersonLink_(id, key) {
  const links = readLinks_();
  const cur = links[key];
  if (!cur || !cur.p) return false;
  if (id) delete cur.p[id]; else cur.p = {};
  if (!Object.keys(cur.p).length) delete links[key];
  saveLinks_(links);
  return true;
}

/** For prompts: "Sam: Mrs. Lopez (3×), Room 12 | shared by several children (not enough alone): Lincoln Elementary". */
function linksForPrompt_() {
  const links = readLinks_();
  const people = safe_(readPeople_, []);
  const by = {}, shared = [];
  Object.keys(links).forEach(k => {
    const ids = Object.keys(links[k].p || {}).filter(id => people.some(p => p.id === id));
    if (!ids.length) return;
    if (ids.length > 1) { shared.push(links[k].t); return; }
    const name = people.find(p => p.id === ids[0]).name;
    const n = links[k].p[ids[0]];
    (by[name] = by[name] || []).push({ t: links[k].t + (n > 1 ? ' (' + n + '×)' : ''), n });
  });
  const parts = Object.keys(by).map(name => name + ': ' + by[name].sort((a, b) => b.n - a.n).slice(0, 15).map(x => x.t).join(', '));
  if (shared.length) parts.push('shared by several people (not enough alone): ' + shared.slice(0, 15).join(', '));
  return parts.join(' | ');
}

/** The rule shared by the email prompt and Ask Wilma. */
function peopleMatchRule_() {
  const links = safe_(linksForPrompt_, '');
  return [
    'Who an EVENT is for: school and activity events (class parties, spirit days, conferences, field trips, concerts, practices,',
    'games) belong to the child they concern. First look for the child\'s name (or nickname) anywhere in the subject, body,',
    'forwarded text, flier or invite. If you find it, use it (matchedBy "name") and list in clues the details that appear WITH that',
    'name and identify the child\'s world: teacher, class or room, grade, school, team, coach, club, activity, or the original sender',
    '(e.g. "Mrs. Lopez", "Room 12", "2nd grade", "Hornets", "Coach Dan"). Only details from this message; never dates, times or',
    'generic words like "school" or "practice". If no name appears, tie it by a detail that LEARNED LINKS or the kid facts in PEOPLE',
    'link to exactly one child (matchedBy "link", clues empty). Details shared by several people are not enough alone. If nothing',
    'ties it to one person, or you are unsure, leave forPeople empty (matchedBy "none"): never guess.',
    'LEARNED LINKS (details seen before with a child\'s name): ' + (links || 'none yet')
  ].join('\n');
}

/** Phone number from a profile (name, alias or unique first name), if any. */
function personPhone_(name) {
  const p = findPerson_(name);
  return p && p.phone ? p.phone : '';
}

// ---------------------------------------------------------------------------
// Key facts: short bullets, merged when new information arrives
// ---------------------------------------------------------------------------

/** Adds a fact to a person's bullets. With merge, Claude folds it into an existing bullet when they overlap. */
function addPersonFact_(personId, text, source, merge) {
  const person = readPeople_().find(x => x.id === personId);
  if (!person) throw new Error('That person no longer exists.');
  text = String(text || '').trim();
  if (!text) throw new Error('Nothing to add');
  const facts = readMemory_().filter(m => m.personId === personId && m.kind === 'fact');
  if (merge && (facts.length || text.length > MAX_FACT_CHARS)) {
    const res = callClaude_(
      'You maintain a short bullet list of key facts about one person for a personal assistant. Bullets are terse ' +
      '(a few words, at most ' + MAX_FACT_CHARS + ' characters), one fact each, no names repeated unnecessarily.',
      [{ type: 'text', text: 'Person: ' + person.name + (person.relationship ? ' (' + person.relationship + ')' : '') +
        '\nCurrent bullets: ' + JSON.stringify(facts.map(f => ({ id: f.id, text: f.detail }))) +
        '\nNew information: ' + text.slice(0, 1500) +
        '\nDecide: "replace" an existing bullet when the new information updates or overlaps it (give its id and the merged text), ' +
        '"add" a new bullet when it is new, or "skip" when it is already covered. Write the bullet text short.' }],
      { type: 'object', additionalProperties: false, required: ['action', 'id', 'text'],
        properties: { action: { type: 'string', enum: ['add', 'replace', 'skip'] }, id: { type: 'string' }, text: { type: 'string' } } },
      600, 'people');
    if (res.action === 'skip') return { skipped: true };
    const target = res.action === 'replace' ? facts.find(f => f.id === res.id) : null;
    const merged = String(res.text || text).trim().slice(0, 300);
    return remember_({ id: target ? target.id : undefined, kind: 'fact', subject: person.name, detail: merged, personId: personId, _noMerge: true }, source);
  }
  return remember_({ kind: 'fact', subject: person.name, detail: text.slice(0, 300), personId: personId, _noMerge: true }, source);
}

/** Rewrites a person's facts as a short, de-duplicated bullet list. */
function tidyPerson_(personId) {
  const person = readPeople_().find(x => x.id === personId);
  if (!person) throw new Error('That person no longer exists.');
  const facts = readMemory_().filter(m => m.personId === personId && m.kind === 'fact');
  if (facts.length < 2 && !(facts[0] && facts[0].detail.length > MAX_FACT_CHARS)) return { count: facts.length };
  const res = callClaude_(
    'Condense notes about a person into a short bullet list of key facts for a personal assistant. Keep every distinct, ' +
    'useful fact (sizes, preferences, family, work, gift ideas, health notes they shared, important history); merge duplicates; ' +
    'newer information wins over older; each bullet terse (at most ' + MAX_FACT_CHARS + ' characters). Do not invent anything.',
    [{ type: 'text', text: 'Person: ' + person.name + '\nNotes (oldest first): ' +
      JSON.stringify(facts.sort((a, b) => (String(a.updatedAt) < String(b.updatedAt) ? -1 : 1)).map(f => f.detail)) }],
    { type: 'object', additionalProperties: false, required: ['bullets'], properties: { bullets: { type: 'array', items: { type: 'string' } } } },
    1500, 'people');
  const bullets = (res.bullets || []).map(b => String(b).trim()).filter(Boolean).slice(0, 15);
  if (!bullets.length) return { count: facts.length };
  const sh = memorySheet_();
  facts.slice().sort((a, b) => b._row - a._row).forEach(f => sh.deleteRow(f._row));
  bullets.forEach(b => remember_({ kind: 'fact', subject: person.name, detail: b.slice(0, 300), personId: personId, _noMerge: true }, 'tidy'));
  log_('me', 'person-tidy', personId, person.name + ': ' + facts.length + ' → ' + bullets.length + ' bullets');
  return { count: bullets.length };
}

// ---------------------------------------------------------------------------
// One-time setup: profiles for everyone who already has a birthday or anniversary
// ---------------------------------------------------------------------------

function ensurePeopleMigrated_() {
  safe_(fixMemoryDates_, null);
  safe_(formatSavedPhones_, null);
  if (prop_('PEOPLE_MIGRATION_1', '')) return;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;
  try {
    if (prop_('PEOPLE_MIGRATION_1', '')) return;
    const people = readPeople_();
    const sh = memorySheet_();
    const mem = readMemory_();
    let created = 0, linked = 0;
    // 1. birthdays & anniversaries → profiles
    mem.filter(m => (m.kind === 'birthday' || m.kind === 'anniversary') && !m.personId && String(m.subject).trim()).forEach(m => {
      const before = people.length;
      const p = ensurePerson_(m.subject, 'setup', people);
      if (people.length > before) created++;
      m.personId = p.id; m.subject = p.name; writeMemoryRow_(sh, m); linked++;
    });
    // 2. facts whose subject is one of those people → their bullets
    mem.filter(m => m.kind === 'fact' && !m.personId).forEach(m => {
      const p = findPerson_(m.subject, people);
      if (p) { m.personId = p.id; m.subject = p.name; writeMemoryRow_(sh, m); linked++; }
    });
    // 3. phone numbers saved for text messages → profile phone
    safe_(readContacts_, []).forEach(c => {
      const p = findPerson_(c.name, people);
      if (p && !p.phone && c.phone) { p.phone = c.phone; writePerson_(p); }
    });
    scriptProps_().setProperty('PEOPLE_MIGRATION_1', today_());
    log_('wilma', 'people-setup', '', 'Created ' + created + ' profiles; linked ' + linked + ' memories');
  } finally { lock.releaseLock(); }
}

// ---------------------------------------------------------------------------
// Turning older notes about someone into a profile
// ---------------------------------------------------------------------------

/**
 * Links every unlinked memory whose subject is `subject` to a profile (created if needed). Facts become key-fact
 * bullets. name / relationship optionally clean up a subject like "Teacher Paul" → Paul, teacher.
 */
function personFromSubject_(subject, name, relationship, source) {
  const subj = String(subject || '').trim().toLowerCase();
  if (!subj) throw new Error('Which memories?');
  const people = readPeople_();
  const person = ensurePerson_(String(name || subject).trim(), source || 'me', people);
  if (relationship && !person.relationship) { person.relationship = String(relationship).slice(0, 60); writePerson_(person); }
  const sh = memorySheet_();
  let n = 0;
  readMemory_().filter(m => !m.personId && String(m.subject).trim().toLowerCase() === subj).forEach(m => {
    m.personId = person.id;
    if (m.kind === 'fact' && !String(m.detail || '').trim()) m.detail = String(m.subject);
    m.subject = person.name;
    writeMemoryRow_(sh, m);
    n++;
  });
  log_(source || 'me', 'person', person.id, 'Linked ' + n + ' memories from "' + subject + '"');
  return { id: person.id, linked: n };
}

/**
 * One-time (runs from the inbox job, not when the app opens): asks Claude which older memory subjects are people
 * (e.g. "Teacher Paul", "Dr. Kim (dentist)") and gives each a profile with their notes as bullets.
 */
function ensurePeopleMigrated2_() {
  if (prop_('PEOPLE_MIGRATION_2', '') || !prop_('PEOPLE_MIGRATION_1', '')) return;
  const props = scriptProps_();
  const subjects = {};
  readMemory_().filter(m => !m.personId && (m.kind === 'fact' || m.kind === 'date') && String(m.subject).trim())
    .forEach(m => { const k = String(m.subject).trim(); (subjects[k] = subjects[k] || []).push(String(m.detail || '').slice(0, 120)); });
  const list = Object.keys(subjects).slice(0, 150);
  if (!list.length) { props.setProperty('PEOPLE_MIGRATION_2', today_()); return; }
  const res = callClaude_(
    'You sort a personal assistant\'s saved notes. For each subject decide whether it names a specific PERSON the user knows ' +
    '(family, friend, teacher, doctor, coworker, neighbour, babysitter…) as opposed to a thing, place, company, document or topic. ' +
    'For people give a clean name (without the role) and the relationship/role if stated.',
    [{ type: 'text', text: 'SUBJECTS with sample notes: ' + JSON.stringify(list.map(s => ({ subject: s, notes: subjects[s].slice(0, 3) }))) +
      '\nPeople already with profiles: ' + JSON.stringify(readPeople_().map(p => p.name)) +
      '\nIf a subject is the same person as an existing profile, use that exact name.' }],
    { type: 'object', additionalProperties: false, required: ['people'], properties: { people: { type: 'array', items: {
      type: 'object', additionalProperties: false, required: ['subject', 'name', 'relationship'],
      properties: { subject: { type: 'string' }, name: { type: 'string', description: 'e.g. "Paul"' }, relationship: { type: 'string', description: 'e.g. "Leo\'s teacher", or empty' } } } } } },
    3000, 'people');
  let made = 0;
  (res.people || []).forEach(p => {
    if (!subjects[p.subject] || !String(p.name || '').trim()) return;
    try { personFromSubject_(p.subject, p.name, p.relationship, 'setup'); made++; } catch (e) { /* skip one */ }
  });
  props.setProperty('PEOPLE_MIGRATION_2', today_());
  log_('wilma', 'people-setup', '', 'Profiles from older notes: ' + made);
}
