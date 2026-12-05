(() => {
  const cfg = window.WILMA_CONFIG || {};
  const $ = (s, el = document) => el.querySelector(s);
  const store = {
    get(k) { try { return localStorage.getItem('wilma.' + k) || ''; } catch { return ''; } },
    set(k, v) { try { localStorage.setItem('wilma.' + k, v); } catch { /* private mode */ } },
    del(k) { try { localStorage.removeItem('wilma.' + k); } catch { /* ignore */ } }
  };

  let code = store.get('code');
  let tab = store.get('tab') || 'today';
  let tasks = [];
  let events = null;
  let briefing;            // undefined = not loaded yet, null = none stored
  let briefingBusy = false;
  let today = localDate(new Date());

  function localDate(d) {
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  }
  function addDays(iso, n) {
    const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return localDate(d);
  }
  function nextMonday(iso) {
    const d = new Date(iso + 'T12:00:00'); const add = ((8 - d.getDay()) % 7) || 7; return addDays(iso, add);
  }

  // ---------- API ----------
  async function api(action, params = {}) {
    if (!cfg.apiUrl || cfg.apiUrl.includes('PASTE_YOUR_DEPLOYMENT_ID')) {
      throw new Error('Wilma isn\'t connected yet: the Apps Script Web app URL still needs to be added to docs/config.js.');
    }
    // text/plain avoids a CORS preflight, which Apps Script does not support
    const res = await fetch(cfg.apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action, code, ...params })
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || 'Request failed');
    return data;
  }

  function showStatus(msg, isErr) {
    const el = $('#status');
    el.textContent = msg;
    el.className = 'status' + (isErr ? ' err' : '');
    el.hidden = !msg;
    if (msg && !isErr) setTimeout(() => { if (el.textContent === msg) el.hidden = true; }, 2500);
  }

  // ---------- Login ----------
  function showLogin(err) {
    $('#app').hidden = true;
    $('#login').hidden = false;
    $('#loginError').hidden = !err;
    $('#loginError').textContent = err || '';
  }

  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    code = $('#loginCode').value.trim();
    try {
      await api('list');
      store.set('code', code);
      start();
    } catch (err) { showLogin(err.message); }
  });

  $('#logoutBtn').addEventListener('click', () => { store.del('code'); code = ''; showLogin(); });

  // ---------- Data ----------
  async function load() {
    try {
      const data = await api('list');
      tasks = data.tasks; today = data.today || today;
      render();
    } catch (err) {
      if (/access code/i.test(err.message)) return showLogin(err.message);
      showStatus(err.message, true);
    }
  }

  async function loadBriefing() {
    try {
      briefing = (await api('briefing')).briefing || null;
      if (tab === 'today') render();
    } catch (err) { briefing = null; }
  }

  async function refreshBriefing() {
    briefingBusy = true; render();
    try {
      briefing = (await api('refreshBriefing')).briefing;
      showStatus('Briefing updated.');
    } catch (err) { showStatus(err.message, true); }
    briefingBusy = false; render();
  }

  function briefingCard(list) {
    const card = document.createElement('section');
    card.className = 'card briefing';
    const head = document.createElement('div'); head.className = 'briefing-head';
    const h = document.createElement('h3'); h.textContent = 'Briefing';
    const btn = document.createElement('button'); btn.className = 'ghost small';
    btn.textContent = briefingBusy ? 'Thinking…' : (briefing ? 'Refresh' : 'Generate');
    btn.disabled = briefingBusy;
    btn.addEventListener('click', refreshBriefing);
    head.append(h, btn); card.append(head);

    const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
    if (briefing === undefined) { card.append(el('p', 'muted', 'Loading…')); list.append(card); return; }
    if (!briefing) {
      card.append(el('p', 'muted', briefingBusy ? 'Wilma is reviewing your day…' : 'No briefing yet today. Tap Generate and Wilma will review your day.'));
      list.append(card); return;
    }
    const b = briefing.data || {};
    const when = new Date(briefing.generatedAt);
    const stale = briefing.date !== today;
    card.append(el('p', 'b-time', (stale ? 'From ' + fmtDate(briefing.date) + ' · ' : 'Updated ') +
      when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })));
    if (b.headline) card.append(el('p', 'b-headline', b.headline));

    const section = (title, items, renderItem) => {
      if (!items || !items.length) return;
      card.append(el('h4', 'b-title', title));
      const ul = el('ul', 'b-list');
      items.forEach(it => { const li = el('li'); renderItem(li, it); ul.append(li); });
      card.append(ul);
    };
    section('Top 3', b.top3, (li, it) => { li.append(el('strong', '', it.title)); if (it.why) li.append(el('span', 'muted', ' — ' + it.why)); });
    section('Heads-up', b.headsUp, (li, it) => { li.textContent = it; });
    section('Focus time', b.focusBlocks, (li, it) => { li.append(el('span', 'b-when', it.time + ' ')); li.append(document.createTextNode(it.suggestion)); });
    section('Follow up', b.followUps, (li, it) => { li.textContent = it; });
    if (b.tomorrow) { card.append(el('h4', 'b-title', 'Tomorrow')); card.append(el('p', '', b.tomorrow)); }
    list.append(card);
  }

  async function loadEvents() {
    try {
      events = (await api('events', { days: 14 })).events;
      render();
    } catch (err) { showStatus(err.message, true); }
  }

  async function act(action, id, extra = {}, msg) {
    try {
      const data = await api(action, { id, ...extra });
      if (action === 'delete') tasks = tasks.filter(t => t.id !== id);
      else {
        const i = tasks.findIndex(t => t.id === id);
        if (i >= 0) tasks[i] = data.task;
      }
      render();
      showStatus(msg || 'Saved.');
    } catch (err) {
      showStatus(err.message, true);
      load();
    }
  }

  // ---------- Views ----------
  const daysBetween = (a, b) => Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 864e5);
  const fmtDate = (d) => new Date(d + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  const prio = { high: 0, normal: 1, low: 2 };
  const sortTasks = (a, b) =>
    (b.focus - a.focus) || (b.needsDecision - a.needsDecision) ||
    ((a.due || '9999') < (b.due || '9999') ? -1 : (a.due || '9999') > (b.due || '9999') ? 1 : 0) ||
    (prio[a.priority] - prio[b.priority]);

  const snoozed = t => t.snoozeUntil && t.snoozeUntil > today;
  const active = () => tasks.filter(t => t.status === 'open' && !snoozed(t));
  const isToday = t => t.focus || (t.due && t.due <= today);

  function badge(text, cls) {
    const s = document.createElement('span');
    s.className = 'badge ' + (cls || '');
    s.textContent = text;
    return s;
  }
  function button(text, onClick, cls, title) {
    const b = document.createElement('button');
    b.textContent = text;
    if (cls) b.className = cls;
    if (title) b.title = title;
    b.addEventListener('click', async () => { b.disabled = true; await onClick(); b.disabled = false; });
    return b;
  }

  function taskEl(t) {
    const el = $('#taskTpl').content.firstElementChild.cloneNode(true);
    const done = t.status === 'done';
    if (done) el.classList.add('done');

    const check = $('.check-btn', el);
    check.textContent = done ? '✓' : '';
    check.title = done ? 'Reopen' : 'Mark done';
    check.addEventListener('click', () => done
      ? act('reopen', t.id, {}, 'Reopened.')
      : act('complete', t.id, {}, 'Task complete.'));

    $('.t-title', el).textContent = t.title;

    const badges = $('.badges', el);
    if (!done) {
      if (t.focus) badges.append(badge('★ Focus', 'focus'));
      if (t.needsDecision) badges.append(badge('Decision', 'decision'));
      if (t.status === 'waiting') badges.append(badge('Waiting on ' + (t.waitingOn || '…'), 'waiting'));
      if (t.due) {
        const d = daysBetween(today, t.due);
        if (d < 0) badges.append(badge('Overdue · ' + fmtDate(t.due), 'overdue'));
        else if (d === 0) badges.append(badge('Today', 'soon'));
        else if (d === 1) badges.append(badge('Tomorrow', 'soon'));
        else badges.append(badge(fmtDate(t.due)));
      }
      if (snoozed(t)) badges.append(badge('Snoozed to ' + fmtDate(t.snoozeUntil)));
      if (t.priority === 'high') badges.append(badge('High', 'high'));
    }
    badges.append(badge(t.category));

    $('.t-details', el).textContent = t.details || '';
    const meta = $('.t-meta', el);
    meta.textContent = done
      ? (t.completedAt ? 'Done ' + new Date(t.completedAt).toLocaleDateString() : 'Done')
      : (t.source || '');
    if (t.sourceRef && /^https:\/\/mail\.google\.com\//.test(t.sourceRef)) {
      const a = document.createElement('a');
      a.href = t.sourceRef; a.target = '_blank'; a.rel = 'noopener'; a.textContent = ' · open email';
      meta.append(a);
    }

    const actions = $('.task-actions', el);
    if (!done) {
      actions.append(button(t.focus ? '☆ Unfocus' : '★ Focus', () =>
        act('update', t.id, { focus: !t.focus }, t.focus ? 'Removed from Today.' : 'Added to Today.')));
      actions.append(button('Tomorrow', () =>
        act('update', t.id, { snoozeUntil: addDays(today, 1), focus: false }, 'Snoozed until tomorrow.'), '', 'Snooze until tomorrow'));
      actions.append(button('Next week', () =>
        act('update', t.id, { snoozeUntil: nextMonday(today), focus: false }, 'Snoozed until Monday.'), '', 'Snooze until next Monday'));
      if (t.status === 'waiting') {
        actions.append(button('Got it', () => act('update', t.id, { status: 'open' }, 'Moved back to your list.'), '', 'No longer waiting'));
      } else {
        actions.append(button('Waiting…', () => {
          const who = prompt('Waiting on whom or what?');
          if (who) return act('update', t.id, { status: 'waiting', waitingOn: who }, 'Moved to Waiting.');
        }));
      }
      actions.append(button('Due…', () => {
        const d = prompt('New due date (YYYY-MM-DD), or leave empty to clear:', t.due || today);
        if (d !== null && (d === '' || /^\d{4}-\d{2}-\d{2}$/.test(d))) return act('update', t.id, { due: d }, 'Due date updated.');
      }));
    }
    actions.append(button('Delete', () => { if (confirm('Delete this task?')) return act('delete', t.id, {}, 'Deleted.'); }, 'ghost'));
    return el;
  }

  function group(title, list, container) {
    if (!list.length) return;
    const h = document.createElement('h2');
    h.className = 'group-title'; h.textContent = title;
    container.append(h);
    list.forEach(t => container.append(taskEl(t)));
  }

  function empty(container, msg) {
    const p = document.createElement('p'); p.className = 'empty'; p.textContent = msg; container.append(p);
  }

  function eventsCard(list, dayEvents, label) {
    const card = document.createElement('div');
    card.className = 'card day';
    const h = document.createElement('h3'); h.textContent = label; card.append(h);
    dayEvents.forEach(e => {
      const row = document.createElement('div'); row.className = 'ev' + (e.editable ? ' editable' : '');
      row.tabIndex = 0; row.setAttribute('role', 'button');
      row.addEventListener('click', () => openEvent(e));
      row.addEventListener('keydown', (k) => { if (k.key === 'Enter') openEvent(e); });
      const time = document.createElement('div'); time.className = 'ev-time'; time.textContent = e.allDay ? 'All day' : e.time;
      const body = document.createElement('div');
      const title = document.createElement('div'); title.textContent = e.title; body.append(title);
      if (e.location) { const loc = document.createElement('div'); loc.className = 'muted'; loc.textContent = e.location; body.append(loc); }
      if (!e.editable) { const ro = document.createElement('div'); ro.className = 'ev-ro'; ro.textContent = e.recurring ? 'Repeats' : e.calendar; body.append(ro); }
      row.append(time, body); card.append(row);
    });
    list.append(card);
  }

  function render() {
    const list = $('#list');
    list.replaceChildren();
    const act_ = active();
    const todayList = act_.filter(isToday).sort(sortTasks);
    const upcoming = act_.filter(t => !isToday(t)).sort(sortTasks);
    const waiting = tasks.filter(t => t.status === 'waiting').sort(sortTasks);
    $('#cToday').textContent = todayList.length || '';
    $('#cUpcoming').textContent = upcoming.length || '';
    $('#cWaiting').textContent = waiting.length || '';
    document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));

    if (tab === 'today') {
      if (events === null) loadEvents();
      briefingCard(list);
      const todays = (events || []).filter(e => e.date === today);
      if (todays.length) eventsCard(list, todays, 'Schedule');
      const chase = waiting.filter(t => t.due && t.due <= today);
      if (!todayList.length && !chase.length) {
        empty(list, 'Nothing due today. Star a task with ★ Focus to plan your day.');
      }
      group('Overdue', todayList.filter(t => t.due && t.due < today), list);
      group('Today', todayList.filter(t => !(t.due && t.due < today)), list);
      group('Follow up today', chase, list);
    } else if (tab === 'upcoming') {
      if (!upcoming.length) return empty(list, 'Nothing else on the list.');
      group('Decisions', upcoming.filter(t => t.needsDecision), list);
      const rest = upcoming.filter(t => !t.needsDecision);
      group('This week', rest.filter(t => t.due && daysBetween(today, t.due) <= 7), list);
      group('Later', rest.filter(t => t.due && daysBetween(today, t.due) > 7), list);
      group('Someday', rest.filter(t => !t.due), list);
      const sn = tasks.filter(t => t.status === 'open' && snoozed(t)).sort(sortTasks);
      group('Snoozed', sn, list);
    } else if (tab === 'waiting') {
      if (!waiting.length) return empty(list, 'You\'re not waiting on anyone.');
      group('Waiting on others', waiting, list);
    } else if (tab === 'done') {
      const done = tasks.filter(t => t.status === 'done')
        .sort((a, b) => (b.completedAt || '').localeCompare(a.completedAt || '')).slice(0, 50);
      if (!done.length) return empty(list, 'Nothing completed yet.');
      group('Recently completed', done, list);
    } else if (tab === 'calendar') {
      const bar = document.createElement('div'); bar.className = 'cal-bar';
      const add = document.createElement('button'); add.className = 'primary'; add.textContent = '+ Event';
      add.addEventListener('click', () => openEvent(null));
      bar.append(add); list.append(bar);
      if (events === null) { empty(list, 'Loading calendar…'); loadEvents(); return; }
      if (!events.length) return empty(list, 'Nothing on the calendar for the next two weeks.');
      const byDay = {};
      events.forEach(e => (byDay[e.date] = byDay[e.date] || []).push(e));
      Object.keys(byDay).sort().forEach(d => eventsCard(list, byDay[d], d === today ? 'Today · ' + fmtDate(d) : fmtDate(d)));
    }
  }

  // ---------- Event editor ----------
  const dlg = $('#eventDialog');
  const ef = $('#eventForm').elements;
  let editing = null;

  function syncAllDay() {
    $('.times', dlg).hidden = ef.allDay.checked;
  }
  ef.allDay.addEventListener('change', syncAllDay);

  function openEvent(e) {
    if (e && !e.editable) {
      showStatus(e.recurring
        ? 'Repeating events can only be changed in Google Calendar.'
        : 'This event is on ' + e.calendar + ', which Wilma can only read.', true);
      return;
    }
    editing = e;
    $('#eventDialogTitle').textContent = e ? 'Edit event' : 'New event';
    $('#eventDelete').hidden = !e;
    $('#eventError').hidden = true;
    ef.title.value = e ? e.title : '';
    ef.date.value = e ? e.date : today;
    ef.allDay.checked = e ? e.allDay : false;
    ef.startTime.value = e && !e.allDay ? e.startHM : '09:00';
    ef.endTime.value = e && !e.allDay ? e.endHM : '10:00';
    ef.location.value = e ? e.location : '';
    ef.notes.value = e ? (e.notes || '') : '';
    syncAllDay();
    if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
    if (!e) setTimeout(() => ef.title.focus(), 50);
  }
  function closeEvent() { if (dlg.close) dlg.close(); else dlg.removeAttribute('open'); editing = null; }

  // keep end after start when the start time moves
  ef.startTime.addEventListener('change', () => {
    if (ef.endTime.value && ef.endTime.value > ef.startTime.value) return;
    const [h, m] = ef.startTime.value.split(':').map(Number);
    const end = Math.min(h * 60 + m + 60, 23 * 60 + 59);
    ef.endTime.value = String(Math.floor(end / 60)).padStart(2, '0') + ':' + String(end % 60).padStart(2, '0');
  });

  async function saveEvent(ev) {
    ev.preventDefault();
    const btn = $('#eventSave'); btn.disabled = true;
    const payload = {
      title: ef.title.value, date: ef.date.value, allDay: ef.allDay.checked,
      startTime: ef.startTime.value, endTime: ef.endTime.value,
      location: ef.location.value, notes: ef.notes.value
    };
    try {
      if (editing) await api('updateEvent', { id: editing.id, start: editing.start, ...payload });
      else await api('addEvent', payload);
      closeEvent();
      showStatus(editing ? 'Event updated.' : 'Event added.');
      events = null; loadEvents();
    } catch (err) {
      $('#eventError').textContent = err.message; $('#eventError').hidden = false;
    }
    btn.disabled = false;
  }
  $('#eventForm').addEventListener('submit', saveEvent);
  $('#eventCancel').addEventListener('click', closeEvent);
  $('#eventDelete').addEventListener('click', async () => {
    if (!editing || !confirm('Delete "' + editing.title + '"?')) return;
    try {
      await api('deleteEvent', { id: editing.id, start: editing.start });
      closeEvent(); showStatus('Event deleted.');
      events = null; loadEvents();
    } catch (err) { $('#eventError').textContent = err.message; $('#eventError').hidden = false; }
  });

  // ---------- Events ----------
  document.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => {
    tab = b.dataset.tab; store.set('tab', tab); render();
  }));
  $('#refreshBtn').addEventListener('click', () => { events = null; load(); loadBriefing(); });

  $('#moreBtn').addEventListener('click', () => {
    const more = $('#moreFields');
    more.hidden = !more.hidden;
    $('#moreBtn').setAttribute('aria-expanded', String(!more.hidden));
  });

  $('#quickAdd').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const f = form.elements;
    try {
      const data = await api('add', {
        title: f.title.value, details: f.details.value, due: f.due.value,
        category: f.category.value, priority: f.priority.value, waitingOn: f.waitingOn.value,
        focus: f.focus.checked, needsDecision: f.needsDecision.checked
      });
      tasks.push(data.task);
      form.reset(); $('#moreFields').hidden = true;
      render(); showStatus('Added.');
    } catch (err) { showStatus(err.message, true); }
  });

  function greeting() {
    const h = new Date().getHours();
    const part = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
    return cfg.userName ? `${part}, ${cfg.userName}` : part;
  }

  function start() {
    $('#login').hidden = true;
    $('#app').hidden = false;
    $('#greeting').textContent = greeting();
    loadBriefing();
    $('#dateline').textContent = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }) + '';
    load();
  }

  setInterval(() => { if (!document.hidden && code) load(); }, 120000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && code) load(); });

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }

  if (code) start(); else showLogin();
})();
