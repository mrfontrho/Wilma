/**
 * Home & life maintenance autopilot. A short questionnaire (stored as MAINTENANCE_PROFILE) becomes a set of
 * seasonally timed repeating tasks (source "maintenance"). Completing one logs the date and schedules the next.
 */

function maintenanceSchema_() {
  return {
    type: 'object', additionalProperties: false, required: ['items'],
    properties: {
      items: {
        type: 'array',
        items: {
          type: 'object', additionalProperties: false, required: ['title', 'category', 'repeat', 'firstDue', 'details'],
          properties: {
            title: { type: 'string', description: 'Short imperative, e.g. "Replace HVAC filter".' },
            category: { type: 'string', enum: ['home', 'car', 'health', 'pets', 'finance', 'personal'] },
            repeat: { type: 'string', enum: ['monthly', 'quarterly', 'semiannual', 'yearly'] },
            firstDue: { type: 'string', description: 'YYYY-MM-DD for the first occurrence: seasonally sensible, spread out so they do not all land at once.' },
            details: { type: 'string', description: 'One line: why / how / typical cost or tip.' }
          }
        }
      }
    }
  };
}

function maintenanceItems_() {
  return readTasks_().filter(t => t.source === 'maintenance' && t.status !== 'done');
}

/** Last completion date per maintenance title (for "when did I last...?"). */
function maintenanceLog_() {
  const log = {};
  readTasks_().filter(t => t.source === 'maintenance' && t.status === 'done' && t.completedAt).forEach(t => {
    const k = String(t.title).toLowerCase();
    const d = String(t.completedAt).slice(0, 10);
    if (!log[k] || log[k].date < d) log[k] = { title: t.title, date: d };
  });
  return Object.keys(log).map(k => log[k]).sort((a, b) => (a.date < b.date ? 1 : -1));
}

function setupMaintenance_(answers) {
  answers = answers || {};
  scriptProps_().setProperty('MAINTENANCE_PROFILE', JSON.stringify(answers));
  const existing = maintenanceItems_().map(t => String(t.title).toLowerCase());
  const unwanted = maintenanceExcluded_().map(x => x.title);
  const prompt = [
    'Today is ' + today_() + ' (' + tz_() + '). Create a practical home & life maintenance schedule from this questionnaire.',
    'Only include items that apply. Use common recommended intervals (e.g. HVAC filter every 1-3 months, smoke alarm test monthly',
    'with batteries yearly, gutters in autumn and spring, car oil change by typical interval, dental cleaning every 6 months).',
    'Time the first occurrence seasonally for the user\'s climate (assume northern hemisphere unless told otherwise) and spread',
    'first due dates over the next 1-6 months so the list is not overwhelming. 10-30 items. Skip items already scheduled.',
    '', 'QUESTIONNAIRE: ' + JSON.stringify(answers),
    'ALREADY SCHEDULED: ' + JSON.stringify(existing),
    'TURNED OFF BY THE USER (never include these or close variants): ' + JSON.stringify(unwanted),
    'ABOUT THE USER: ' + aboutMe_()
  ].join('\n');
  const res = callClaude_(systemPrompt_(), [{ type: 'text', text: prompt }], maintenanceSchema_(), 8000, 'maintenance');
  const created = [];
  res.items.forEach(it => {
    if (existing.indexOf(String(it.title).toLowerCase()) >= 0) return;
    if (unwanted.some(u => u.toLowerCase() === String(it.title).toLowerCase())) return;
    const due = /^\d{4}-\d{2}-\d{2}$/.test(it.firstDue) && it.firstDue >= today_() ? it.firstDue : fmt_(new Date(Date.now() + 14 * 864e5));
    const t = addTask_({ title: it.title, details: it.details, due: due, category: it.category, priority: 'normal',
      needsDecision: false, waitingOn: '', repeat: it.repeat, source: 'maintenance' }, 'wilma');
    if (t) { created.push(t.title); existing.push(String(it.title).toLowerCase()); }
  });
  log_('me', 'maintenance-setup', '', created.length + ' items');
  return { created: created };
}

function maintenanceSummary_() {
  const log = maintenanceLog_();
  const last = {};
  log.forEach(l => { last[l.title.toLowerCase()] = l.date; });
  return {
    profile: JSON.parse(prop_('MAINTENANCE_PROFILE', 'null')),
    items: maintenanceItems_().map(t => ({ id: t.id, title: t.title, details: t.details, due: t.due, category: t.category,
      repeat: t.repeat, lastDone: last[String(t.title).toLowerCase()] || '' })).sort((a, b) => (a.due < b.due ? -1 : 1)),
    log: log.slice(0, 50),
    excluded: maintenanceExcluded_()
  };
}

// ---------------------------------------------------------------------------
// Turning recommended items off (and back on)
// ---------------------------------------------------------------------------

function maintenanceExcluded_() {
  try { return JSON.parse(prop_('MAINTENANCE_EXCLUDED', '[]')) || []; } catch (e) { return []; }
}

/** Removes a recommended maintenance item and keeps it out of future schedules. */
function excludeMaintenance_(id) {
  const t = readTasks_().find(x => x.id === id && x.source === 'maintenance');
  if (!t) throw new Error('That maintenance item no longer exists.');
  const list = maintenanceExcluded_().filter(x => x.title.toLowerCase() !== String(t.title).toLowerCase());
  list.push({ title: String(t.title).slice(0, 80), category: t.category, repeat: t.repeat, details: String(t.details || '').slice(0, 120) });
  scriptProps_().setProperty('MAINTENANCE_EXCLUDED', JSON.stringify(list.slice(-60)));
  mutate_({ action: 'delete', id: id });
  log_('me', 'maintenance-off', id, t.title);
  return list;
}

/** Puts a turned-off item back on the schedule, first due in two weeks. */
function includeMaintenance_(title) {
  const list = maintenanceExcluded_();
  const it = list.find(x => x.title.toLowerCase() === String(title || '').toLowerCase());
  if (!it) throw new Error('That item isn\'t turned off.');
  scriptProps_().setProperty('MAINTENANCE_EXCLUDED', JSON.stringify(list.filter(x => x !== it)));
  addTask_({ title: it.title, details: it.details, due: fmt_(new Date(Date.now() + 14 * 864e5)), category: it.category || 'home', priority: 'normal',
    needsDecision: false, waitingOn: '', repeat: it.repeat || 'yearly', source: 'maintenance' }, 'me');
  log_('me', 'maintenance-on', '', it.title);
  return maintenanceExcluded_();
}
