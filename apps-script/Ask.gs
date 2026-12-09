/**
 * "Ask Wilma" — plain-language requests from the board ("move the dentist to Friday at 3",
 * "what does next week look like?", shared screenshots/links). Claude acts through the tools below.
 */

// Built lazily: Apps Script loads files in order, so top-level code here can't rely on Code.gs constants.
function askTools_() { return [
  {
    name: 'add_task',
    description: 'Create a new task on the user\'s list.',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short imperative title.' },
        details: { type: 'string', description: 'Specifics needed to act. From a shared flier or document: its own wording (times, place, cost, what to bring, contacts, links).' },
        due: { type: 'string', description: 'YYYY-MM-DD, or omit.' },
        dueTime: { type: 'string', description: 'HH:MM 24-hour when tied to a clock time ("call parents at 3pm" -> "15:00"). Wilma pushes a reminder at that time. Omit otherwise.' },
        forPeople: { type: 'array', items: { type: 'string' }, description: 'Who the task is for, if it is for a particular person: "me" for the user, or names from PEOPLE (kids, partner, others).' },
        remind: { type: 'integer', enum: [0, 5, 10, 15, 30, 60, 120], description: 'Minutes before dueTime to send the reminder; default 0 (at the time). Only if the user asks for an earlier heads-up.' },
        notify: { type: 'string', enum: ['morning', 'eve', 'off'], description: 'Notification for a task with a date but no time: "morning" (8 AM on the day; use it when the user says "remind me" with a day but no time), "eve" (6 PM the day before). "off" = no notification at all, even for a timed task.' },
        category: { type: 'string', enum: CATEGORIES },
        priority: { type: 'string', enum: ['high', 'normal', 'low'] },
        focus: { type: 'boolean', description: 'Put on today\'s focus list.' },
        needsDecision: { type: 'boolean' },
        waitingOn: { type: 'string', description: 'If the user is waiting on someone, who/what.' },
        repeat: { type: 'string', enum: REPEAT_OPTIONS, description: 'Repeating schedule; requires a due date.' }
      },
      required: ['title']
    }
  },
  {
    name: 'update_task',
    description: 'Change an existing task. Include only the fields to change. snoozeUntil (YYYY-MM-DD) hides it until then; ' +
      'status "waiting" plus waitingOn marks it as waiting on someone; status "open" stops waiting.',
    input_schema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        title: { type: 'string' }, details: { type: 'string' }, due: { type: 'string' },
        dueTime: { type: 'string', description: 'HH:MM 24-hour, or "" to remove the time.' },
        forPeople: { type: 'array', items: { type: 'string' }, description: 'Who the task is for: "me" or names from PEOPLE (replaces the current tags; [] removes them).' },
        remind: { type: 'integer', enum: [0, 5, 10, 15, 30, 60, 120], description: 'Minutes before dueTime to remind.' },
        notify: { type: 'string', enum: ['morning', 'eve', 'off', ''], description: 'For a task without a time: "morning" of the due date, "eve" (6 PM the day before), "" none. "off" silences any task.' },
        category: { type: 'string', enum: CATEGORIES }, priority: { type: 'string', enum: ['high', 'normal', 'low'] },
        focus: { type: 'boolean' }, needsDecision: { type: 'boolean' },
        snoozeUntil: { type: 'string' }, waitingOn: { type: 'string' },
        status: { type: 'string', enum: ['open', 'waiting'] },
        repeat: { type: 'string', enum: REPEAT_OPTIONS }
      },
      required: ['id']
    }
  },
  {
    name: 'complete_task',
    description: 'Mark a task done. Repeating tasks automatically get their next occurrence.',
    input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }
  },
  {
    name: 'delete_task',
    description: 'Delete a task permanently (use complete_task for finished work).',
    input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }
  },
  {
    name: 'find_events',
    description: 'List calendar events between two dates (inclusive), for dates outside the 14 days already provided.',
    input_schema: {
      type: 'object',
      properties: { from: { type: 'string', description: 'YYYY-MM-DD' }, to: { type: 'string', description: 'YYYY-MM-DD' } },
      required: ['from', 'to']
    }
  },
  {
    name: 'add_event',
    description: 'Add an event to the user\'s main calendar (syncs to Skylight).',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string' }, date: { type: 'string', description: 'YYYY-MM-DD' },
        allDay: { type: 'boolean' },
        startTime: { type: 'string', description: 'HH:MM 24h (omit for all-day)' },
        endTime: { type: 'string', description: 'HH:MM 24h; defaults to one hour after start' },
        location: { type: 'string' }, notes: { type: 'string', description: 'From a shared flier or document: its own wording (times, place, cost, what to bring, contacts, links).' },
        forPeople: { type: 'array', items: { type: 'string' }, description: 'Who the event is for: "me" or names from PEOPLE (Wilma puts other people\'s names in front of the title). By the child\'s name, else by a LEARNED LINK to exactly one child; empty if unsure.' },
        clues: { type: 'array', items: { type: 'string' }, description: 'Only when the user\'s text or shared item NAMES one child: up to 4 short details that come with the name (teacher, class/room, grade, school, team, coach, club). Wilma learns them for next time.' },
        notify: { type: 'string', enum: ['', '0', '5', '10', '15', '30', '60', '120', 'morning', 'eve', 'off'], description: 'Notification: "" = default (shortly before a timed event, none for all-day), minutes before as a string, "morning" of the day, "eve" (6 PM the day before), "off". Set it when the user asks to be reminded about the event.' }
      },
      required: ['title', 'date']
    }
  },
  {
    name: 'update_event',
    description: 'Change an existing non-recurring event on the main calendar. id and start come from the event list. ' +
      'Include only the fields to change.',
    input_schema: {
      type: 'object',
      properties: {
        id: { type: 'string' }, start: { type: 'string', description: 'The event\'s current start (ISO) from the list.' },
        title: { type: 'string' }, date: { type: 'string' }, allDay: { type: 'boolean' },
        startTime: { type: 'string' }, endTime: { type: 'string' }, location: { type: 'string' }, notes: { type: 'string' },
        notify: { type: 'string', enum: ['', '0', '5', '10', '15', '30', '60', '120', 'morning', 'eve', 'off'], description: 'Notification (see add_event).' },
        forPeople: { type: 'array', items: { type: 'string' }, description: 'Who the event is for: "me" or names from PEOPLE (replaces the current assignment; [] removes it).' }
      },
      required: ['id', 'start']
    }
  },
  {
    name: 'delete_event',
    description: 'Delete a non-recurring event from the main calendar.',
    input_schema: {
      type: 'object',
      properties: { id: { type: 'string' }, start: { type: 'string' } },
      required: ['id', 'start']
    }
  },
  {
    name: 'remember',
    description: 'Save something to remember (facts about people go on their profile as one short bullet each; sizes, preferences, gift ideas, numbers, ' +
      'birthdays/anniversaries with yearly reminders, expiry dates with renewal reminders), or CHANGE an existing ' +
      'memory by passing its id from MEMORY. When changing, send only the id and the fields that change; ' +
      'others keep their value. Send date "" to remove a date.',
    input_schema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Existing memory id (from MEMORY) to change; omit for a new memory.' },
        kind: { type: 'string', enum: MEMORY_KINDS.concat(PERSON_FIELD_KINDS), description: 'phone / email / address update that person\'s profile (detail = value).' },
        aboutPerson: { type: 'boolean', description: 'True if the subject is a person, so a profile is created if they have none.' },
        subject: { type: 'string', description: 'Who/what it is about, e.g. "Leo", "Passport (Matt)".' },
        detail: { type: 'string' },
        date: { type: 'string', description: 'YYYY-MM-DD, or MM-DD for a birthday without a year.' }
      },
      required: []
    }
  },
  {
    name: 'update_person',
    description: 'Create or update a person\'s profile (from PEOPLE): name, relationship, other names, phone, email, address, ' +
      'birthday or anniversary. Send only fields that change; "" clears one. Use remember for facts about them (key-fact bullets).',
    input_schema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Person id from PEOPLE (required to rename someone); omit to create, or to match by name.' },
        name: { type: 'string' }, relationship: { type: 'string', description: 'e.g. "sister", "Leo\'s teacher", "coworker"' },
        aliases: { type: 'string', description: 'Other names, comma-separated, e.g. "Mom, Linda"' },
        phone: { type: 'string' }, email: { type: 'string' }, address: { type: 'string' },
        birthday: { type: 'string', description: 'YYYY-MM-DD, or MM-DD without a year' },
        anniversary: { type: 'string', description: 'YYYY-MM-DD, or MM-DD' }
      }
    }
  },
  {
    name: 'update_work_schedule',
    description: 'Change the user\'s general work schedule (shown in WORK SCHEDULE). Send only what changes: days as ' +
      '{mon:{on,start,end,where}} with times HH:MM 24h and where office|home|site|varies; commute minutes; lunch text; notes.',
    input_schema: {
      type: 'object',
      properties: {
        days: { type: 'object', description: 'Keys mon..sun, each {on:boolean, start:"HH:MM", end:"HH:MM", where}' },
        commute: { type: 'number' }, lunch: { type: 'string' }, notes: { type: 'string' }
      }
    }
  },
  {
    name: 'save_parking_spot',
    description: 'Save where the user parked for a trip (e.g. "West 5G", "Economy lot B row 12"). Without trip_id it goes on the trip ' +
      'underway or starting soon. Send spot "" to clear it.',
    input_schema: { type: 'object', properties: { spot: { type: 'string' }, trip_id: { type: 'string' } }, required: ['spot'] }
  },
  {
    name: 'forget',
    description: 'Delete a saved memory by id.',
    input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }
  },
  {
    name: 'rate_day',
    description: 'Record what a day called for clothing-wise ("today was a shorts day", "yesterday I needed to bundle up", "it is not really rainy tomorrow"). ' +
      'Wilma learns from these ratings to project the category for other days. Dates: from 30 days ago to 16 days ahead.',
    input_schema: { type: 'object', properties: {
      date: { type: 'string', description: 'YYYY-MM-DD' },
      category: { type: 'string', enum: ['shorts', 'light', 'bundle', 'unchanged'], description: 'light = light outerwear. unchanged = only change flags.' },
      flags: { type: 'array', items: { type: 'string', enum: ['sun', 'rain', 'snow'] }, description: 'Only if the user corrected the flags: the full set that applies (sun = bright/sunny, snow = ice/snow). Omit otherwise.' }
    }, required: ['date', 'category'] }
  },
  {
    name: 'add_travel',
    description: 'Save a travel booking (flight, hotel, car, train). It is grouped into a trip automatically, with calendar entries and reminders.',
    input_schema: (function () { const sch = JSON.parse(JSON.stringify(TRAVEL_ITEM_SCHEMA)); sch.required = ['type', 'title', 'startDate']; delete sch.additionalProperties; return sch; })()
  }
]; }

function eventForAsk_(e) {
  return { id: e.id, start: e.start, date: e.date, time: e.time, endTime: e.endTime, allDay: e.allDay,
    title: e.title, location: e.location, calendar: e.calendar, editable: e.editable, recurring: e.recurring,
    forPeople: e.people ? peopleNames_(e.people) : undefined };
}

function askTool_(name, input) {
  input = input || {};
  switch (name) {
    case 'add_task': {
      const r = mutate_(Object.assign({}, input, { action: 'add', source: askSource_ }));
      if (!r.ok) throw new Error(r.error);
      return { result: { ok: true, id: r.task.id }, changed: true };
    }
    case 'update_task': {
      const r = mutate_(Object.assign({}, input, { action: 'update' }));
      if (!r.ok) throw new Error(r.error);
      return { result: { ok: true }, changed: true };
    }
    case 'complete_task': case 'delete_task': {
      const r = mutate_({ action: name === 'complete_task' ? 'complete' : 'delete', id: input.id });
      if (!r.ok) throw new Error(r.error);
      return { result: { ok: true, next: r.next ? { id: r.next.id, due: r.next.due } : null }, changed: true };
    }
    case 'find_events': {
      const from = parseDate_(input.from), to = parseDate_(input.to);
      const start = new Date(from.y, from.m - 1, from.d);
      const days = Math.min(Math.max(Math.round((new Date(to.y, to.m - 1, to.d) - start) / 864e5) + 1, 1), 120);
      return { result: upcomingEvents_(days, start).map(eventForAsk_), changed: false };
    }
    case 'add_event':
      if ((input.forPeople || []).length === 1 && (input.clues || []).length) safe_(() => learnPeopleLinks_(peopleIds_([], input.forPeople), input.clues), 0);
      return { result: { ok: true, id: addEvent_(input) }, changed: true };
    case 'update_event': {
      const ev = findEvent_(input.id, input.start);
      const allDay = ev.isAllDayEvent();
      const merged = {
        id: input.id, start: input.start,
        title: input.title !== undefined ? input.title : ev.getTitle(),
        date: input.date || (allDay ? allDayYmd_(mainCalendar_(), ev) : fmt_(ev.getStartTime())),
        allDay: input.allDay !== undefined ? input.allDay : allDay,
        startTime: input.startTime || (allDay ? '09:00' : fmt_(ev.getStartTime(), 'HH:mm')),
        endTime: input.endTime || '',
        location: input.location !== undefined ? input.location : ev.getLocation(),
        notes: input.notes !== undefined ? input.notes : ev.getDescription(),
        notify: input.notify,
        forPeople: input.forPeople
      };
      // keep the original duration when only the start moves
      if (!input.endTime && !merged.allDay && !allDay) {
        const dur = ev.getEndTime().getTime() - ev.getStartTime().getTime();
        const dt = parseDate_(merged.date);
        const newStart = at_(dt, merged.startTime);
        merged.endTime = fmt_(new Date(newStart.getTime() + dur), 'HH:mm');
      }
      updateEvent_(merged);
      return { result: { ok: true }, changed: true };
    }
    case 'delete_event':
      deleteEvent_(input);
      return { result: { ok: true }, changed: true };
    case 'remember':
      return { result: { ok: true, id: remember_(input, 'Ask Wilma').id }, changed: true };
    case 'update_work_schedule':
      saveWorkSchedule_(input);
      return { result: { ok: true, schedule: workScheduleText_() }, changed: false };
    case 'save_parking_spot': {
      const t = setTripParking_(input.trip_id, input.spot);
      return { result: { ok: true, trip: t.name, parking: t.parking }, changed: true };
    }
    case 'update_person':
      return { result: { ok: true, id: savePerson_(input, 'Ask Wilma').id }, changed: true };
    case 'forget':
      forget_(input.id);
      return { result: { ok: true }, changed: true };
    case 'rate_day': {
      const w = wearRate_({ date: input.date, cat: input.category === 'unchanged' ? undefined : input.category, flags: Array.isArray(input.flags) ? input.flags : undefined });
      const d = w.days.find(x => x.date === input.date);
      return { result: { ok: true, day: d ? { cat: d.cat, flags: d.flags } : null, learned: w.model }, changed: true };
    }
    case 'add_travel': {
      const r = addTravelSegment_(input, '');
      return { result: { ok: true, trip: r.trip.name, duplicate: r.duplicate }, changed: true };
    }
    default:
      throw new Error('Unknown tool ' + name);
  }
}

function askSystem_() {
  return systemPrompt_() + '\n\n' + [
    'You are now talking with the user directly in the Wilma app.',
    '- Act on requests with the tools; do not just describe what you would do.',
    '- Use ids exactly as given in the context or tool results. Never invent ids.',
    '- If a request is ambiguous (e.g. two events could match), ask one short question instead of guessing.',
    '- Recurring events and events on read-only calendars cannot be changed here; say so and suggest Google Calendar.',
    '- For shared content (screenshots, flyers, links, text), extract the real tasks and dated events, add them, then summarise.',
    '- A message starting "BRAIN DUMP:" is a stream of thoughts: capture every actionable item as tasks (with sensible due dates),',
    '  dated items as events, facts as memories. Do not ask questions; reply with a short list of what you captured.',
    '- "When did I last...?" questions: answer from MAINTENANCE LOG and completed tasks.',
    '- If the user asks you to text/message someone, add a task like "Text Sam happy birthday" with the right due date;',
    '  Wilma then drafts the message and notifies them at a suitable time to send it.',
    '- What to wear: each day has a category (shorts / light outerwear / bundle up) plus flags (bright/sunny, rainy, ice/snow), in WEAR.',
    '  For "what should I wear" answer from WEAR. When the user says what a day called for, use rate_day.',
    '- Travel bookings go through add_travel (not add_event). Facts to keep go through remember; check MEMORY first to update',
    '  rather than duplicate. Answer "what is X\'s size / when is Y\'s birthday" style questions from MEMORY.',
    '- To correct or change a memory ("Leo\'s birthday is actually March 3", "Sam\'s shoe size is now 6", "rename Mom to Linda"),',
    '  call remember with that memory\'s id and only the changed fields. Never add a second birthday for the same person.',
    '- People have profiles (PEOPLE). Contact details, relationship, birthday and anniversary go through update_person. Facts about',
    '  a person are short bullets (a few words each): if a new fact updates or overlaps an existing bullet, change that bullet by id',
    '  instead of adding another. "What do I know about Sam?" → answer from their profile and bullets.',
    '  If several memories could match and it is unclear which, ask. Say what changed, e.g. "Updated Leo\'s birthday to March 3."',
    '- Answer questions about the schedule or tasks from the context; use find_events for other date ranges.',
    '- Reply in plain text, 1-3 short sentences (a short list is fine for schedule questions). No markdown headings.',
    '  Confirm what you changed with natural dates ("Friday at 3 PM").'
  ].join('\n');
}

function askContext_() {
  const now = new Date();
  const tasks = readTasks_().filter(t => t.status !== 'done').slice(0, 150).map(t => ({
    id: t.id, title: t.title, due: t.due, dueTime: t.dueTime || undefined, remind: t.dueTime ? t.remind : undefined, status: t.status, focus: t.focus, priority: t.priority,
    waitingOn: t.waitingOn, snoozeUntil: t.snoozeUntil, repeat: t.repeat, category: t.category,
    forPeople: t.people ? peopleNames_(t.people) : undefined
  }));
  return [
    'Now: ' + fmt_(now, "EEEE, MMMM d, yyyy h:mm a") + ' (' + tz_() + '). Today is ' + today_() + '.',
    'OPEN TASKS: ' + JSON.stringify(tasks),
    'CALENDAR, next 14 days: ' + JSON.stringify(upcomingEvents_(14).map(eventForAsk_)),
    'WEAR (next days; projected = Wilma\'s guess from past ratings, rated = the user said so): ' + JSON.stringify(safe_(() => {
      const w = wear_();
      return w.needsLocation ? null : { unit: w.unit, learned: w.model, days: w.days.filter(d => !d.past).slice(0, 8)
        .map(d => ({ date: d.date, cat: d.cat, rated: d.rated, flags: d.flags, high: d.high, low: d.low, conditions: d.conditions, rainChance: d.rainChance })) };
    }, null)),
    'MAINTENANCE LOG (last done): ' + JSON.stringify(safe_(() => maintenanceLog_().slice(0, 40), [])),
    'PEOPLE (profiles; their birthdays and key-fact bullets are in MEMORY with personId): ' + JSON.stringify(safe_(peopleForPrompt_, [])),
    'LEARNED LINKS (details seen before with a child\'s name; use them to tell who an event is for when the name is missing; ones shared by several people are not enough alone): ' + (safe_(linksForPrompt_, '') || 'none yet'),
    'MEMORY (things the user asked you to remember): ' + JSON.stringify(safe_(memoryForPrompt_, [])),
    'UPCOMING TRIPS: ' + JSON.stringify(safe_(() => upcomingTrips_().map(t => ({ id: t.id, name: t.name, startDate: t.startDate, endDate: t.endDate, parking: t.parking || undefined,
      bookings: t.segments.map(sg => ({ type: sg.type, title: sg.title, startDate: sg.startDate, startTime: sg.startTime, confirmation: sg.confirmation, address: sg.address })) })), []))
  ].join('\n');
}

/**
 * p: { message, history: [{role:'user'|'assistant', text}], attachments: [{kind:'image'|'pdf', mediaType, data(base64), name}] }
 */
let askSource_ = 'Ask Wilma';   // 'flier: …' while handling shared files

function ask_(p) {
  const message = String(p.message || '').trim().slice(0, 4000);
  const attachments = Array.isArray(p.attachments) ? p.attachments.slice(0, MAX_IMAGES) : [];
  if (!message && !attachments.length) throw new Error('Type a request first');

  // Prior conversation as plain text, alternating and starting with the user
  const history = [];
  (Array.isArray(p.history) ? p.history.slice(-8) : []).forEach(h => {
    if (!h || !h.text || (h.role !== 'user' && h.role !== 'assistant')) return;
    if (!history.length && h.role !== 'user') return;
    if (history.length && history[history.length - 1].role === h.role) return;
    history.push({ role: h.role, content: String(h.text).slice(0, 4000) });
  });
  if (history.length && history[history.length - 1].role === 'user') history.pop();

  const content = [];
  attachments.forEach(a => {
    if (!a || !a.data) return;
    if (a.kind === 'pdf') {
      content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: a.data }, title: a.name || 'shared.pdf' });
    } else if (/^image\/(jpeg|png|gif|webp)$/.test(a.mediaType || '')) {
      content.push({ type: 'image', source: { type: 'base64', media_type: a.mediaType, data: a.data } });
    }
  });
  const files = content.length;
  if (files) askSource_ = 'flier: ' + (String(attachments[0].name || '').replace(/\.\w+$/, '').slice(0, 60) || 'shared');
  content.push({ type: 'text', text: askContext_() + (files ? '\n\n' + flierPrompt_(files, 'The user shared').replace('attached image', 'attached file') +
    '\nUse add_event (wording in notes) for the events and add_task (wording in details, with forPeople) for the tasks. Then reply with a short list of what you added.' : '') +
    '\n\nUSER: ' + (message || 'I shared this with you — handle it.') });

  const messages = history.concat([{ role: 'user', content: content }]);
  let changed = false;
  for (let i = 0; i < 8; i++) {
    const body = callClaudeRaw_({
      system: askSystem_(), messages: messages, tools: askTools_(), max_tokens: files ? 16000 : 8000,
      output_config: { effort: 'low' },
      // Automatic prompt caching: the large context is re-sent on every tool round, so later rounds read it from cache
      cache_control: { type: 'ephemeral' }
    }, 'ask');
    messages.push({ role: 'assistant', content: body.content });
    if (body.stop_reason === 'tool_use') {
      const results = body.content.filter(b => b.type === 'tool_use').map(b => {
        try {
          const r = askTool_(b.name, b.input);
          if (r.changed) changed = true;
          return { type: 'tool_result', tool_use_id: b.id, content: JSON.stringify(r.result) };
        } catch (e) {
          return { type: 'tool_result', tool_use_id: b.id, content: 'Error: ' + e.message, is_error: true };
        }
      });
      messages.push({ role: 'user', content: results });
      continue;
    }
    if (body.stop_reason === 'refusal') return { reply: 'I can\'t help with that one.', changed: changed };
    const text = body.content.filter(b => b.type === 'text').map(b => b.text).join('').trim();
    log_('me', 'ask', '', message.slice(0, 200));
    return { reply: text || 'Done.', changed: changed };
  }
  return { reply: 'That took more steps than expected. Check the board to see what changed.', changed: changed };
}
