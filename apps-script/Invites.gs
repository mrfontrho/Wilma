/**
 * Calendar invites: the date, time and place of an invite live in its .ics attachment (text/calendar), which a
 * plain-text read of the email misses (Outlook invites often have no date in the body at all). The events are read
 * here and given to Claude as the authoritative date and time, and used to fill in a date Claude couldn't find.
 */

const MAX_INVITE_EVENTS = 10;

/** Unfolds and splits iCalendar text into [{ name, params, value }]. */
function icsLines_(text) {
  return String(text || '').replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '').split('\n').map(l => {
    const i = l.indexOf(':');
    if (i < 0) return null;
    const head = l.slice(0, i).split(';');
    const params = {};
    head.slice(1).forEach(p => { const j = p.indexOf('='); if (j > 0) params[p.slice(0, j).toUpperCase()] = p.slice(j + 1).replace(/^"|"$/g, ''); });
    return { name: head[0].toUpperCase(), params: params, value: l.slice(i + 1) };
  }).filter(Boolean);
}

function icsText_(v) { return String(v || '').replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1').trim(); }

/** An ICS date-time in the script's time zone: { date: 'YYYY-MM-DD', time: 'HH:MM' or '' for all-day }. */
function icsWhen_(line) {
  if (!line) return null;
  const v = String(line.value || '').trim();
  const m = v.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
  if (!m) return null;
  if (!m[4] || line.params.VALUE === 'DATE') return { date: m[1] + '-' + m[2] + '-' + m[3], time: '' };
  const stamp = m[1] + m[2] + m[3] + 'T' + m[4] + m[5] + (m[6] || '00');
  let d;
  if (m[7]) d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)));
  else {
    const zone = icsZone_(line.params.TZID);
    d = Utilities.parseDate(stamp, zone || tz_(), "yyyyMMdd'T'HHmmss");
  }
  return { date: fmt_(d), time: fmt_(d, 'HH:mm') };
}

/** Outlook writes Windows zone names ("Eastern Standard Time"); map the common US ones to IANA names. */
function icsZone_(tzid) {
  const z = String(tzid || '').trim();
  if (!z) return '';
  if (/^[A-Za-z]+\/[A-Za-z_\/-]+$/.test(z)) return z;
  const win = { 'eastern standard time': 'America/New_York', 'central standard time': 'America/Chicago', 'mountain standard time': 'America/Denver',
    'us mountain standard time': 'America/Phoenix', 'pacific standard time': 'America/Los_Angeles', 'alaskan standard time': 'America/Anchorage',
    'hawaiian standard time': 'Pacific/Honolulu', 'gmt standard time': 'Europe/London', 'utc': 'UTC' };
  return win[z.toLowerCase()] || '';
}

/** Events in iCalendar text (cancelled ones are marked, not dropped). */
function parseIcs_(text) {
  const lines = icsLines_(text);
  const method = (lines.find(l => l.name === 'METHOD') || {}).value || '';
  const out = [];
  let cur = null;
  lines.forEach(l => {
    if (l.name === 'BEGIN' && /^VEVENT$/i.test(l.value)) cur = [];
    else if (l.name === 'END' && /^VEVENT$/i.test(l.value)) { if (cur) out.push(cur); cur = null; }
    else if (cur) cur.push(l);
  });
  return out.slice(0, MAX_INVITE_EVENTS).map(ls => {
    const get = n => ls.find(l => l.name === n);
    const start = safe_(() => icsWhen_(get('DTSTART')), null);
    if (!start) return null;
    const end = safe_(() => icsWhen_(get('DTEND')), null);
    const status = String((get('STATUS') || {}).value || '').toUpperCase();
    return {
      title: icsText_((get('SUMMARY') || {}).value).slice(0, 200),
      date: start.date, startTime: start.time,
      endDate: end ? end.date : '', endTime: end && start.time ? end.time : '',
      location: icsText_((get('LOCATION') || {}).value).slice(0, 300),
      repeats: get('RRULE') ? String(get('RRULE').value).slice(0, 120) : '',
      cancelled: /CANCEL/i.test(method) || status === 'CANCELLED',
      notes: icsText_((get('DESCRIPTION') || {}).value).slice(0, 600)
    };
  }).filter(Boolean);
}

/** Invite events from a message's .ics / text/calendar attachments. */
function emailInvites_(msg) {
  const out = [];
  safe_(() => msg.getAttachments({ includeInlineImages: false }), []).forEach(att => {
    const type = String(safe_(() => att.getContentType(), '')).toLowerCase();
    const name = String(safe_(() => att.getName(), '')).toLowerCase();
    if (!/text\/calendar|application\/ics/.test(type) && !/\.ics$/.test(name)) return;
    if (safe_(() => att.getSize(), 0) > 512 * 1024) return;
    safe_(() => parseIcs_(att.getDataAsString()), []).forEach(e => out.push(e));
  });
  return out.slice(0, MAX_INVITE_EVENTS);
}

/** Prompt lines for the invites, or '' when there are none. */
function invitePrompt_(invites) {
  if (!invites || !invites.length) return '';
  return 'CALENDAR INVITE (read from the attached invite file; its date, time and place are authoritative, already in the user\'s time zone):\n' +
    JSON.stringify(invites.map(e => ({ title: e.title, date: e.date, startTime: e.startTime, endTime: e.endTime, endDate: e.endDate !== e.date ? e.endDate : '',
      location: e.location, repeats: e.repeats, cancelled: e.cancelled }))) +
    '\nAdd each invite as an event with exactly that date and time (unless cancelled: then add nothing for it).';
}

/**
 * After Claude: an event with no usable date gets the date (and missing times) from the matching invite, or the only
 * invite. Returns the events list, fixed.
 */
function fillFromInvites_(events, invites) {
  if (!invites || !invites.length) return events;
  const live = invites.filter(i => !i.cancelled);
  const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return (events || []).map(ev => {
    if (/^\d{4}-\d{2}-\d{2}$/.test(ev.date || '')) return ev;
    const t = norm(ev.title);
    const inv = live.find(i => norm(i.title) && t && (norm(i.title).indexOf(t.slice(0, 10)) >= 0 || t.indexOf(norm(i.title).slice(0, 10)) >= 0)) ||
      (live.length === 1 ? live[0] : null);
    if (!inv) return ev;
    return Object.assign({}, ev, { date: inv.date, startTime: ev.startTime || inv.startTime, endTime: ev.endTime || inv.endTime, location: ev.location || inv.location });
  });
}
