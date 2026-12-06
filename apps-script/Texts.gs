/**
 * Text suggestions: when tasks/reminders involve someone the user would socially be expected to text
 * (birthday wishes, thank-yous, congratulations, check-ins, confirmations...), Wilma drafts the message
 * and sends a push notification at a suitable time. The board opens the draft with the contact filled in
 * and hands it to the phone's Messages app (sms: link), Share, or Copy.
 *
 * Sheets: "Texts" (drafts) and "Contacts" (only numbers the user chose to remember).
 */

const TEXT_COLUMNS = ['id', 'ref', 'person', 'phone', 'sendAt', 'draft', 'reason', 'status', 'createdAt', 'updatedAt', 'taskId'];
const CONTACT_COLUMNS = ['name', 'phone', 'updatedAt'];

function textsSheet_() { return dataSheet_('Texts', TEXT_COLUMNS); }
function contactsSheet_() { return dataSheet_('Contacts', CONTACT_COLUMNS); }

function readTexts_() {
  return rows_(textsSheet_()).map(t => {
    if (t.sendAt && String(t.sendAt).length > 16 && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(t.sendAt)) t.sendAt = fmt_(new Date(t.sendAt), "yyyy-MM-dd'T'HH:mm");
    t.phone = t.phone ? String(t.phone).replace(/^'/, '') : '';
    return t;
  });
}
// Phone numbers are written with a leading apostrophe so Sheets keeps them as text ("+1555…" would otherwise become a number)
const asText_ = (v) => (v ? "'" + String(v).replace(/^'/, '') : '');
function writeText_(t) { writeRow_(textsSheet_(), TEXT_COLUMNS, Object.assign({}, t, { phone: asText_(t.phone), updatedAt: nowIso_() })); }

function readContacts_() { return rows_(contactsSheet_()).map(c => ({ _row: c._row, name: String(c.name), phone: String(c.phone).replace(/^'/, '') })); }

/** Best phone match for a person's name (exact, then first name if unique). */
function phoneFor_(person) {
  const p = String(person || '').trim().toLowerCase();
  if (!p) return '';
  const fromProfile = safe_(() => personPhone_(person), '');
  if (fromProfile) return fromProfile;
  const cs = readContacts_();
  const exact = cs.find(c => c.name.toLowerCase() === p);
  if (exact) return exact.phone;
  const first = p.split(/\s+/)[0];
  const byFirst = cs.filter(c => c.name.toLowerCase().split(/\s+/)[0] === first);
  return byFirst.length === 1 ? byFirst[0].phone : '';
}

function saveContact_(name, phone) {
  name = String(name || '').trim().slice(0, 80);
  phone = String(phone || '').replace(/[^\d+]/g, '').slice(0, 20);
  if (!name || phone.replace(/\D/g, '').length < 7) throw new Error('Need a name and a valid phone number');
  const sh = contactsSheet_();
  const existing = readContacts_().find(c => c.name.toLowerCase() === name.toLowerCase());
  if (existing) sh.getRange(existing._row, 1, 1, 3).setValues([[cellSafe_(name), asText_(phone), nowIso_()]]);
  else sh.appendRow([cellSafe_(name), asText_(phone), nowIso_()]);
  // keep the person's profile in step (if they have one)
  safe_(() => { const pr = findPerson_(name); if (pr && pr.phone !== phone) savePerson_({ id: pr.id, phone: phone }, 'me'); }, null);
  // fill in any pending drafts for this person
  readTexts_().filter(t => !t.phone && String(t.person).toLowerCase() === name.toLowerCase() && ['scheduled', 'notified'].indexOf(t.status) >= 0)
    .forEach(t => { t.phone = phone; writeText_(t); });
  return { name: name, phone: phone };
}

function textScanSchema_() {
  return {
    type: 'object', additionalProperties: false, required: ['drafts'],
    properties: {
      drafts: {
        type: 'array', description: 'Only items where sending a personal text message is socially expected or clearly kind. Usually few or none.',
        items: {
          type: 'object', additionalProperties: false, required: ['ref', 'person', 'sendAt', 'reason', 'draft'],
          properties: {
            ref: { type: 'string', description: 'The ref of the candidate this is for.' },
            person: { type: 'string', description: 'Who to text, as named (e.g. "Sam", "Grandma Rose").' },
            sendAt: { type: 'string', description: 'Local time to send, YYYY-MM-DDTHH:MM. Socially appropriate and outside quiet hours.' },
            reason: { type: 'string', description: 'Few words, e.g. "Birthday", "Thank-you for dinner".' },
            draft: { type: 'string', description: 'The text message, written as the user, 1-3 short sentences.' }
          }
        }
      }
    }
  };
}

/**
 * Looks at tasks created since the last scan and birthdays/anniversaries in the next 2 days, and drafts
 * texts where appropriate. Runs with the inbox job; makes a Claude request only when there are candidates.
 */
function textScan_() {
  if (prop_('TEXT_SUGGESTIONS', 'true') !== 'true') return;
  const props = scriptProps_();
  const since = prop_('TEXT_SCAN_AT', new Date(Date.now() - 2 * 864e5).toISOString());
  const startedAt = nowIso_();
  const existing = readTexts_();
  const haveRef = {};
  existing.forEach(t => { haveRef[t.ref] = true; });
  const candidates = [];
  readTasks_().filter(t => t.status !== 'done' && String(t.createdAt) > since && !haveRef['task:' + t.id]).slice(0, 25).forEach(t => {
    candidates.push({ ref: 'task:' + t.id, kind: 'task', title: t.title, details: String(t.details || '').slice(0, 300), due: t.due, source: t.source });
  });
  safe_(() => upcomingMemoryDates_(2), []).filter(m => m.kind === 'birthday' || m.kind === 'anniversary').forEach(m => {
    const ref = 'mem:' + m.id + ':' + m.when;
    if (!haveRef[ref]) candidates.push({ ref: ref, kind: m.kind, person: m.subject, date: m.when, turning: m.turning, notes: m.detail });
  });
  if (!candidates.length) { props.setProperty('TEXT_SCAN_AT', startedAt); return; }

  const quiet = 'quiet hours ' + prop_('QUIET_START', '22') + ':00-' + prop_('QUIET_END', '7') + ':00';
  const prompt = [
    'It is ' + fmt_(new Date(), "EEEE yyyy-MM-dd HH:mm") + ' (' + tz_() + '). For each candidate below, decide whether the user would',
    'socially be expected to send someone a personal TEXT MESSAGE (e.g. birthday or anniversary wishes, thank-you after an event or',
    'favour, congratulations, get-well or checking in, condolences, confirming plans the day before, good luck before a big day).',
    'Skip anything that is just a chore, a booking, a payment, a business email or a reminder for the user alone.',
    'For each one that qualifies: who to text, a natural draft in the user\'s voice (warm, brief, not cheesy, at most one emoji, no',
    'signature), and the best local send time: birthdays/anniversaries ~9:30-10:30 on the day; thank-yous the next morning ~9:30;',
    'confirmations the afternoon before ~5pm; congratulations / good luck the same day or the morning of; never in ' + quiet + '.',
    'Never schedule in the past: if the ideal moment has passed today, use the next sensible time.',
    'About the user: ' + aboutMe_(),
    'Work schedule (avoid sending during busy work hours unless it\'s a quick reply): ' + (safe_(workScheduleText_, '') || 'not set'),
    'People the user knows: ' + JSON.stringify(safe_(() => peopleForPrompt_().slice(0, 80).map(x => ({ name: x.name, relationship: x.relationship })), [])),
    'Things the user asked Wilma to remember (relationships, names): ' + JSON.stringify(safe_(() => memoryForPrompt_().slice(0, 80), [])),
    '', 'CANDIDATES: ' + JSON.stringify(candidates)
  ].join('\n');
  const res = callClaude_(systemPrompt_(), [{ type: 'text', text: prompt }], textScanSchema_(), 6000, 'texts');
  const nowLocal = fmt_(new Date(Date.now() + 5 * 60000), "yyyy-MM-dd'T'HH:mm");
  const validRef = {};
  candidates.forEach(c => { validRef[c.ref] = c; });
  res.drafts.forEach(d => {
    if (!validRef[d.ref] || haveRef[d.ref] || !String(d.draft || '').trim()) return;
    const sendAt = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(d.sendAt) && d.sendAt > nowLocal ? d.sendAt : nowLocal;
    const t = { id: 'x' + Utilities.getUuid().slice(0, 7), ref: d.ref, person: String(d.person).slice(0, 80), phone: phoneFor_(d.person),
      sendAt: sendAt, draft: String(d.draft).slice(0, 600), reason: String(d.reason || '').slice(0, 60), status: 'scheduled',
      createdAt: nowIso_(), taskId: d.ref.indexOf('task:') === 0 ? d.ref.slice(5) : '' };
    writeText_(t);
    haveRef[d.ref] = true;
  });
  props.setProperty('TEXT_SCAN_AT', startedAt);
}

/** Every 5 minutes (from checkReminders_): notify drafts whose time has come. */
function textReminders_() {
  const nowLocal = fmt_(new Date(), "yyyy-MM-dd'T'HH:mm");
  if (inQuietHours_()) return;
  readTexts_().filter(t => t.status === 'scheduled' && t.sendAt && t.sendAt <= nowLocal).forEach(t => {
    notify_('💬 Text ' + t.person + (t.reason ? ' · ' + t.reason : ''), t.draft, { url: './?text=' + t.id, tag: 'text-' + t.id });
    t.status = 'notified';
    writeText_(t);
  });
}

function pendingTexts_() {
  const horizon = fmt_(new Date(Date.now() + 7 * 864e5), "yyyy-MM-dd'T'HH:mm");
  const cutoff = fmt_(new Date(Date.now() - 3 * 864e5), "yyyy-MM-dd'T'HH:mm");
  return readTexts_().filter(t => ['scheduled', 'notified'].indexOf(t.status) >= 0 && t.sendAt <= horizon && t.sendAt >= cutoff)
    .map(t => { delete t._row; return t; }).sort((a, b) => (a.sendAt < b.sendAt ? -1 : 1));
}

function updateText_(p) {
  const t = readTexts_().find(x => x.id === p.id);
  if (!t) throw new Error('Draft not found');
  if (p.draft !== undefined) t.draft = String(p.draft).slice(0, 600);
  if (p.person !== undefined) t.person = String(p.person).slice(0, 80);
  if (p.phone !== undefined) t.phone = String(p.phone).replace(/[^\d+]/g, '').slice(0, 20);
  if (p.snoozeMinutes) { t.sendAt = fmt_(new Date(Date.now() + Number(p.snoozeMinutes) * 60000), "yyyy-MM-dd'T'HH:mm"); t.status = 'scheduled'; }
  if (['sent', 'dismissed'].indexOf(p.status) >= 0) t.status = p.status;
  writeText_(t);
  if (p.status === 'sent') log_('me', 'text-sent', t.taskId || '', 'Text to ' + t.person);
  delete t._row;
  return t;
}

function rewriteText_(id, style) {
  const t = readTexts_().find(x => x.id === id);
  if (!t) throw new Error('Draft not found');
  const styles = { shorter: 'shorter and simpler', warmer: 'warmer and more heartfelt', funnier: 'lighter, with a touch of humour', formal: 'a bit more polite and formal' };
  const prompt = 'Rewrite this text message to ' + (t.person || 'someone') + ' (' + (t.reason || 'personal') + ') to be ' + (styles[style] || styles.shorter) +
    '. Keep it natural, in the same voice, at most one emoji, no signature. Reply with the message only.\n\nMESSAGE: ' + t.draft;
  const out = String(callClaude_(systemPrompt_(), [{ type: 'text', text: prompt }], null, 1000, 'texts')).trim().replace(/^"|"$/g, '');
  t.draft = out.slice(0, 600);
  writeText_(t);
  delete t._row;
  return t;
}
