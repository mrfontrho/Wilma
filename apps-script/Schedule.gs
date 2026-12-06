/**
 * General work schedule: which days you work, hours, where (office / home / on site), commute, lunch and notes.
 * Stored in Script Property WORK_SCHEDULE and given to Claude with every brief and request (systemPrompt_), so
 * briefings, the evening wind-down, Ask Wilma and text-send times plan around your working day.
 */

const WEEK_DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const DAY_NAMES = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
const WORK_PLACES = ['office', 'home', 'site', 'varies'];

function workSchedule_() {
  let s = null;
  try { s = JSON.parse(prop_('WORK_SCHEDULE', 'null')); } catch (e) { s = null; }
  const days = {};
  WEEK_DAYS.forEach(d => { days[d] = Object.assign({ on: false, start: '', end: '', where: '' }, s && s.days && s.days[d]); });
  return { set: !!s, days: days, commute: s ? Number(s.commute) || 0 : 0, lunch: s ? s.lunch || '' : '', notes: s ? s.notes || '' : '' };
}

const hm_ = (v) => { const m = String(v || '').trim().match(/^(\d{1,2}):?(\d{2})$/); return m && +m[1] < 24 && +m[2] < 60 ? ('0' + m[1]).slice(-2) + ':' + m[2] : ''; };

/** Saves a full or partial schedule (days merge day by day). */
function saveWorkSchedule_(p) {
  p = p || {};
  const cur = workSchedule_();
  WEEK_DAYS.forEach(d => {
    const x = p.days && p.days[d];
    if (!x) return;
    const day = cur.days[d];
    if (x.on !== undefined) day.on = !!x.on;
    if (x.start !== undefined) day.start = hm_(x.start);
    if (x.end !== undefined) day.end = hm_(x.end);
    if (x.where !== undefined) day.where = WORK_PLACES.indexOf(x.where) >= 0 ? x.where : '';
    if (day.on && (!day.start || !day.end)) { day.start = day.start || '09:00'; day.end = day.end || '17:00'; }
  });
  if (p.commute !== undefined) cur.commute = Math.min(Math.max(Math.round(Number(p.commute) || 0), 0), 240);
  if (p.lunch !== undefined) cur.lunch = String(p.lunch || '').trim().slice(0, 40);
  if (p.notes !== undefined) cur.notes = String(p.notes || '').trim().slice(0, 500);
  scriptProps_().setProperty('WORK_SCHEDULE', JSON.stringify({ days: cur.days, commute: cur.commute, lunch: cur.lunch, notes: cur.notes }));
  return workSchedule_();
}

function fmtHM_(v) {
  const m = String(v || '').match(/^(\d{2}):(\d{2})$/);
  if (!m) return v;
  const h = +m[1], ap = h < 12 ? 'am' : 'pm', h12 = h % 12 || 12;
  return h12 + (m[2] === '00' ? '' : ':' + m[2]) + ap;
}

/** The work day for a date (YYYY-MM-DD), or null when not a work day / no schedule. */
function workDayOn_(date) {
  const s = workSchedule_();
  if (!s.set) return null;
  const d = new Date((date || today_()) + 'T12:00:00');
  const key = WEEK_DAYS[(d.getDay() + 6) % 7];
  const day = s.days[key];
  return day && day.on ? Object.assign({ key: key }, day) : null;
}

/** Plain-language schedule for prompts, e.g. "Mon–Thu 8:30am–5pm at the office; Fri 9am–3pm from home; …". */
function workScheduleText_() {
  const s = workSchedule_();
  if (!s.set) return '';
  const where = (w) => ({ office: 'at the office', home: 'from home', site: 'on site', varies: 'location varies' })[w] || '';
  // group consecutive days with the same hours and place
  const groups = [];
  WEEK_DAYS.forEach(k => {
    const d = s.days[k];
    const sig = d.on ? d.start + '|' + d.end + '|' + d.where : 'off';
    const last = groups[groups.length - 1];
    if (last && last.sig === sig) last.days.push(k); else groups.push({ sig: sig, days: [k], d: d });
  });
  const parts = groups.filter(g => g.sig !== 'off').map(g => {
    const label = g.days.length > 2 ? DAY_NAMES[g.days[0]] + '–' + DAY_NAMES[g.days[g.days.length - 1]] : g.days.map(k => DAY_NAMES[k]).join(', ');
    return label + ' ' + fmtHM_(g.d.start) + '–' + fmtHM_(g.d.end) + (where(g.d.where) ? ' ' + where(g.d.where) : '');
  });
  const off = WEEK_DAYS.filter(k => !s.days[k].on).map(k => DAY_NAMES[k]);
  const today = workDayOn_(today_()), tomorrow = workDayOn_(fmt_(new Date(Date.now() + 864e5)));
  const dayTxt = (w) => w ? fmtHM_(w.start) + '–' + fmtHM_(w.end) + (where(w.where) ? ' ' + where(w.where) : '') : 'not a work day';
  return 'Works ' + (parts.join('; ') || 'no set days') + (off.length ? '. Off: ' + off.join(', ') : '') + '.' +
    (s.commute ? ' Commute about ' + s.commute + ' min each way on office/site days.' : '') +
    (s.lunch ? ' Lunch ' + s.lunch + '.' : '') + (s.notes ? ' Notes: ' + s.notes + '.' : '') +
    ' Today: ' + dayTxt(today) + '. Tomorrow: ' + dayTxt(tomorrow) + '.';
}
