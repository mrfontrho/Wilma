/**
 * Fliers and people tags.
 *
 * Photos of fliers (school notices, sports schedules, invitations, event posters, appointment cards,
 * work or community notices) emailed to Wilma's inbox or uploaded on the board are read by Claude, so
 * their dates become calendar events and the things to do become tasks.
 *
 * Tasks can be tagged with who they are for: "me" (the user), or People profiles (kids, partner, anyone).
 * The Tasks column "people" holds the ids, comma-separated.
 */

const MAX_IMAGES = 8;                          // per email or upload
const MAX_IMAGE_BYTES = 3.6 * 1024 * 1024;     // Claude's image limit is 5 MB after base64; bigger photos go as a PDF page
const MIN_INLINE_IMAGE_BYTES = 40 * 1024;      // smaller inline images are logos and signatures
const IMAGE_TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' };
const KID_RE = /\b(son|daughter|child|kid|stepson|stepdaughter|step-son|step-daughter|boy|girl)\b/i;
const PARTNER_RE = /\b(wife|husband|partner|spouse|fianc[eé]e?|girlfriend|boyfriend)\b/i;
const ME_RE = /^(me|myself|i|the user|user|you)$/i;
const MAX_TAG_PEOPLE = 12;

/** The user's kids: People profiles with a child relationship. */
/** The short name shown on tags and in event titles: the first "also known as" name (Theo), else the first name. */
function shortName_(p) {
  const aka = String((p && p.aliases) || '').split(',').map(s => s.trim()).filter(Boolean)[0];
  return aka || String((p && p.name) || '').split(' ')[0];
}

function kids_() {
  return safe_(() => readPeople_().filter(p => KID_RE.test(String(p.relationship || ''))).map(p => ({ id: p.id, name: p.name })), []);
}

/**
 * Who the board offers as tags: Me, the user's partner and kids, people added with "+" or ever tagged on a task
 * or event (kept, so finishing their last task doesn't take them off the list), and anyone tagged on a task.
 * [{id, name, kid?}]
 */
function tagPeople_(tasks) {
  return safe_(() => {
    const people = readPeople_();
    const out = [{ id: 'me', name: 'Me' }];
    const add = (p, kid) => { if (p && !out.some(x => x.id === p.id)) out.push({ id: p.id, name: p.name, short: shortName_(p), kid: kid || undefined }); };
    people.filter(p => PARTNER_RE.test(String(p.relationship || ''))).forEach(p => add(p));
    people.filter(p => KID_RE.test(String(p.relationship || ''))).forEach(p => add(p, true));
    pinnedTags_().forEach(id => add(people.find(p => p.id === id)));
    const open = (tasks || []).filter(t => t.status !== 'done' && t.people), done = (tasks || []).filter(t => t.status === 'done' && t.people);
    open.concat(done).forEach(t => String(t.people).split(',').forEach(id => add(people.find(p => p.id === id))));
    return out;
  }, [{ id: 'me', name: 'Me' }]);
}

function pinnedTags_() { try { return JSON.parse(prop_('TAG_PEOPLE', '[]')) || []; } catch (e) { return []; } }

/** Keep people who were just tagged on the tag list (most recent first). */
function pinTags_(ids) {
  const add = String(ids || '').split(',').filter(id => id && id !== 'me');
  if (!add.length) return;
  const cur = pinnedTags_();
  if (add.every(id => cur.indexOf(id) >= 0)) return;
  const next = add.concat(cur.filter(id => add.indexOf(id) < 0)).slice(0, MAX_TAG_PEOPLE);
  safe_(() => scriptProps_().setProperty('TAG_PEOPLE', JSON.stringify(next)), null);
}

/** "+" on the board: find or create the person, optionally mark them as a kid, and keep them in the tag list. */
function addTagPerson_(name, kid) {
  const n = String(name || '').trim().slice(0, 60);
  if (!n) throw new Error('Type a name');
  if (ME_RE.test(n)) return tagPeople_(readTasks_());
  const p = savePerson_({ name: n }, 'me');
  if (kid && !KID_RE.test(String(p.relationship || ''))) savePerson_({ id: p.id, relationship: 'child' }, 'me');
  const pins = pinnedTags_().filter(id => id !== p.id);
  pins.unshift(p.id);
  scriptProps_().setProperty('TAG_PEOPLE', JSON.stringify(pins.slice(0, MAX_TAG_PEOPLE)));
  return tagPeople_(readTasks_());
}

/** Tag ids for a task: from ids (array or "a,b") and/or names (Claude / Ask Wilma). Unknown values are dropped. */
function peopleIds_(ids, names) {
  const people = safe_(readPeople_, []);
  const out = [];
  const add = id => { if (id && out.indexOf(id) < 0) out.push(id); };
  (Array.isArray(ids) ? ids : String(ids || '').split(',')).map(s => String(s).trim()).forEach(id => {
    if (id === 'me' || people.some(p => p.id === id)) add(id);
  });
  (Array.isArray(names) ? names : []).forEach(n => {
    if (ME_RE.test(String(n || '').trim())) { add('me'); return; }
    const p = findPerson_(n, people); if (p) add(p.id);
  });
  return out.slice(0, 6).join(',');
}

function peopleNames_(ids) {
  if (!ids) return [];
  const people = safe_(readPeople_, []);
  return String(ids).split(',').map(id => id === 'me' ? 'me' : (people.find(p => p.id === id) || {}).name).filter(Boolean);
}

/** "Sam: " or "Sam & Alex: " for event titles. The user ("me") is left out: it's their calendar. */
function personPrefix_(names) {
  const list = (names || []).filter(n => !ME_RE.test(String(n || '').trim()))
    .map(n => { const p = findPerson_(n); return p ? shortName_(p) : ''; }).filter(Boolean);
  return list.length ? list.join(' & ') + ': ' : '';
}

/** Names from a Claude / Ask result: forPeople (forKids accepted from older prompts). */
function forNames_(o) { return (o && (o.forPeople || o.forKids)) || []; }

/**
 * Image attachments (and large inline images) as Claude content blocks. Photos too big for an image block
 * are converted to a one-page PDF (Apps Script can do that without extra permissions).
 * Returns { blocks, count, skipped: [names] }.
 */
function emailImages_(msg) {
  const blocks = [], skipped = [];
  let atts = [];
  try { atts = msg.getAttachments({ includeInlineImages: true }); } catch (e) { atts = msg.getAttachments(); }
  atts.forEach(att => {
    const name = String(att.getName() || 'image');
    const ext = (name.match(/\.(\w+)$/) || [])[1];
    let type = String(att.getContentType() || '').toLowerCase().replace('image/jpg', 'image/jpeg');
    if (!/^image\//.test(type) && ext && IMAGE_TYPES[ext.toLowerCase()]) type = IMAGE_TYPES[ext.toLowerCase()];
    if (!/^image\//.test(type)) return;
    const size = att.getSize();
    if (size < MIN_INLINE_IMAGE_BYTES) return;   // logos, signatures, tracking pixels
    if (blocks.length >= MAX_IMAGES) { skipped.push(name + ' (more than ' + MAX_IMAGES + ' images)'); return; }
    const supported = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'].indexOf(type) >= 0;
    try {
      if (supported && size <= MAX_IMAGE_BYTES) {
        blocks.push({ type: 'image', source: { type: 'base64', media_type: type, data: Utilities.base64Encode(att.getBytes()) } });
      } else if (['image/jpeg', 'image/png', 'image/gif', 'image/bmp'].indexOf(type) >= 0) {
        const pdf = att.copyBlob().getAs('application/pdf');
        if (pdf.getBytes().length > MAX_PDF_BYTES) { skipped.push(name + ' (too large)'); return; }
        blocks.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: Utilities.base64Encode(pdf.getBytes()) }, title: name });
      } else {
        skipped.push(name + ' (' + type.replace('image/', '').toUpperCase() + ' photos can\'t be read: send JPG or PNG)');
      }
    } catch (e) { skipped.push(name + ' (' + e.message + ')'); }
  });
  return { blocks: blocks, count: blocks.length, skipped: skipped };
}

/**
 * How much of the original to copy into tasks and events, so the user never has to dig out the flier or document.
 * Used for flier images, uploads and emailed PDFs.
 */
function sourceTextRule_(what) {
  return [
    'COPY THE ' + what.toUpperCase() + '\'S OWN WORDING into each task\'s details and each event\'s notes, so the user never needs the original.',
    'Use the printed words (quoted or lightly trimmed), one fact per line, in this order where present: what it is; date, time and',
    'end time; place with full address or room; cost and how/where to pay; what to bring, wear or prepare; deadlines (e.g. "Return',
    'slip by Fri Dec 12"); who it is for (grade, class, team, age); who to contact (name, phone, email); links, codes, order or',
    'registration numbers; any other instructions or conditions (rain plan, parking, drop-off/pick-up). Keep phone numbers, emails,',
    'links and codes exactly as printed. Up to about 800 characters each; skip ads and boilerplate. For a repeating series, put',
    'the full text on the first event and a short version (time, place, what to bring) on the rest. End with "From ' + what + ': "',
    'and the ' + what + '\'s title or sender.'
  ].join('\n');
}

/** Extra instructions when an email or upload carries images of fliers. */
function flierPrompt_(count, intro) {
  const tags = tagPeople_().filter(t => t.id !== 'me');
  const kids = tags.filter(t => t.kid).map(t => t.name);
  return [
    (intro || 'This email has') + ' ' + count + ' attached image' + (count === 1 ? '' : 's') + ' (shown above). They are usually photos of fliers or notices',
    'of any kind: school letters, sports or activity schedules, invitations, event posters, appointment cards, work or community',
    'notices, church or club bulletins, service or delivery notices. Read every image carefully (including small print, tear-off slips',
    'and footers) and treat it like the email body. For each one:',
    '- Every dated happening the user or their family would attend or needs to know about (event, appointment, game, class, party,',
    '  closure, deadline day) → an event, with the time and place if printed. Dress-up or theme days are all-day events.',
    '- Everything the user has to DO → a task: sign and return a form, pay, RSVP, register, buy or pack something, book, call,',
    '  volunteer. Due date = the deadline printed; if the flier only gives the event date, a day or two before it.',
    '- Repeating schedules (e.g. weekly practice) → one event per date listed, up to the first 10.',
    sourceTextRule_('flier'),
    '- Ignore advertising and anything clearly not for this user (other grades or teams when the flier says which).',
    'forPeople says who each task or event is for: "me" when it is clearly the user\'s own (their appointment, their team, addressed',
    'to them), or names from PEOPLE' + (tags.length ? ' (' + tags.map(t => t.name + (t.kid ? ' (kid)' : '')).join(', ') + ')' : '') + '.',
    (kids.length ? 'Tag a kid when the flier names them, their class, grade, team or school (use PEOPLE and MEMORY). ' : '') +
      'When unsure, leave forPeople empty for the user to tag.'
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Who a calendar event is for: a private tag (ids, like a task's people) plus the first names in front of the
// title ("Sam: Spirit week"), so the family calendar frame shows it too. Events added before the tag existed are
// read from that title prefix.
// ---------------------------------------------------------------------------

const PEOPLE_TAG = 'wilmaPeople';

/** "Sam & Alex: Concert" → { ids: 'id1,id2', base: 'Concert' } when every name before the colon is a known person. */
function splitPeoplePrefix_(title, people) {
  const t = String(title || '');
  const m = t.match(/^([^:]{2,60}):\s+(.+)$/);
  if (!m) return { ids: '', base: t };
  const parts = m[1].split(/\s*(?:&|,|\band\b)\s*/i).map(s => s.trim()).filter(Boolean);
  if (!parts.length || parts.length > 6) return { ids: '', base: t };
  people = people || safe_(readPeople_, []);
  const found = parts.map(n => findPerson_(n, people));
  if (found.some(p => !p)) return { ids: '', base: t };
  return { ids: found.map(p => p.id).join(','), base: m[2] };
}

/** The title with the right names in front: any existing people prefix is replaced. */
function titleWithPeople_(title, ids) {
  const base = splitPeoplePrefix_(title).base;
  return (personPrefix_(peopleNames_(ids)) + base).slice(0, 200);
}

function setEventPeople_(ev, ids) {
  try { if (ids) ev.setTag(PEOPLE_TAG, ids); else ev.deleteTag(PEOPLE_TAG); } catch (e) { /* not editable */ }
  pinTags_(ids);
}

/** Who an event is for: its tag, else the names in front of its title. */
function eventPeople_(e, people) {
  const tag = safe_(() => e.getTag(PEOPLE_TAG), '') || '';
  if (tag) return peopleIds_(tag);
  return splitPeoplePrefix_(safe_(() => e.getTitle(), ''), people).ids;
}

/** ids from an app / Ask request: people (ids) wins, else forPeople (names). undefined = not given. */
function requestPeople_(p) {
  if (p.people !== undefined) return peopleIds_(p.people);
  if (p.forPeople !== undefined || p.forKids !== undefined) return peopleIds_([], forNames_(p));
  return undefined;
}
