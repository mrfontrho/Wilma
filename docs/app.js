(() => {
  const cfg = window.WILMA_CONFIG || {};
  const $ = (s, el = document) => el.querySelector(s);
  const store = {
    get(k) { try { return localStorage.getItem('wilma.' + k) || ''; } catch { return ''; } },
    set(k, v) { try { localStorage.setItem('wilma.' + k, v); } catch { /* private mode */ } },
    del(k) { try { localStorage.removeItem('wilma.' + k); } catch { /* ignore */ } }
  };

  let code = store.get('code');
  const applyTextSize = (v) => document.documentElement.style.setProperty('--text-scale', v || '1');
  applyTextSize(store.get('textScale'));
  let tab = 'home';
  let tasks = [];
  let events = null;
  let briefing;            // undefined = not loaded yet, null = none stored
  let briefingBusy = false;
  let health = { ok: true, issues: [] };
  let chat = [];            // Ask Wilma conversation (this session only)
  let attachments = [];     // files shared to Wilma / attached
  let memory = null;        // { items, upcoming }
  let trips = null;
  let memQuery = '';
  let weather = null;       // weather + outfit from the backend
  let evening = null;       // { prep, hour }
  let maint = null;         // maintenance summary
  let brainReply = '';      // last brain-dump result, kept across re-renders
  let manualSource = '';
  let settingsData = null;  // usage, models, schedule prefs    // 'maintenance' when the manual form is opened from Maintenance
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

  let statusTimer = null;
  function showStatus(msg, isErr) {
    const el = $('#status');
    clearTimeout(statusTimer);
    el.textContent = msg;
    el.className = 'status' + (isErr ? ' err' : '');
    el.hidden = !msg;
    if (msg && !isErr) statusTimer = setTimeout(() => { el.hidden = true; }, 2500);
  }
  /** Status message with an Undo button (shown for 7 seconds). */
  function showUndo(msg, undoFn) {
    const el = $('#status');
    clearTimeout(statusTimer);
    el.className = 'status undo';
    el.replaceChildren(document.createTextNode(msg + ' '));
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'undo-btn'; b.textContent = 'Undo';
    b.addEventListener('click', async () => {
      clearTimeout(statusTimer);
      b.disabled = true; b.textContent = 'Undoing…';
      try { await undoFn(); showStatus('Undone.'); } catch (err) { showStatus('Could not undo: ' + err.message, true); }
      load();
    });
    el.append(b);
    el.hidden = false;
    statusTimer = setTimeout(() => { el.hidden = true; }, 7000);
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
      if (data.health) { health = data.health; renderHealth(); }
      render();
    } catch (err) {
      if (/access code/i.test(err.message)) return showLogin(err.message);
      showStatus(err.message, true);
    }
  }

  async function loadBriefing() {
    try {
      briefing = (await api('briefing')).briefing || null;
      if (tab === 'today' || tab === 'home') render();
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
    const before = tasks.find(t => t.id === id);
    const prev = before ? Object.assign({}, before) : null;
    try {
      const data = await api(action, { id, ...extra });
      if (action === 'delete') tasks = tasks.filter(t => t.id !== id);
      else {
        const i = tasks.findIndex(t => t.id === id);
        if (i >= 0) tasks[i] = data.task;
        if (data.next) { tasks.push(data.next); msg = 'Done. Next one due ' + fmtDate(data.next.due) + '.'; }
      }
      render();
      // Undo for the actions that are easy to regret
      const snoozing = action === 'update' && extra.snoozeUntil !== undefined;
      if (prev && action === 'complete') {
        const next = data.next;
        showUndo(msg || 'Task complete.', async () => {
          await api('reopen', { id });
          if (next) await api('delete', { id: next.id });
        });
      } else if (prev && action === 'delete') {
        showUndo(msg || 'Deleted.', () => api('restore', { task: prev }));
      } else if (prev && snoozing) {
        showUndo(msg || 'Snoozed.', () => api('update', { id, snoozeUntil: prev.snoozeUntil || '', focus: !!prev.focus }));
      } else {
        showStatus(msg || 'Saved.');
      }
    } catch (err) {
      showStatus(err.message, true);
      load();
    }
  }

  // ---------- Swipe: right = complete, left = snooze to tomorrow ----------
  function enableSwipe(card, t) {
    let x0 = 0, y0 = 0, dx = 0, active = false, decided = false, horizontal = false;
    const THRESHOLD = 90;
    card.classList.add('swipeable');
    card.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1 || e.target.closest('input, select, textarea')) return;
      x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; dx = 0; active = true; decided = false; horizontal = false;
    }, { passive: true });
    card.addEventListener('touchmove', (e) => {
      if (!active) return;
      const mx = e.touches[0].clientX - x0, my = e.touches[0].clientY - y0;
      if (!decided && (Math.abs(mx) > 10 || Math.abs(my) > 10)) {
        decided = true; horizontal = Math.abs(mx) > Math.abs(my) * 1.3;
      }
      if (!horizontal) return;
      e.preventDefault();
      dx = mx;
      card.style.transform = 'translateX(' + dx + 'px)';
      card.classList.toggle('swipe-done', dx > 30);
      card.classList.toggle('swipe-snooze', dx < -30);
      card.classList.toggle('swipe-ready', Math.abs(dx) > THRESHOLD);
    }, { passive: false });
    const end = () => {
      if (!active) return;
      active = false;
      const commit = horizontal && Math.abs(dx) > THRESHOLD;
      if (horizontal && Math.abs(dx) > 20) {
        // a real swipe must never also "tap" the button it started on (the click fires right after touchend)
        const block = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
        card.addEventListener('click', block, { capture: true, once: true });
        setTimeout(() => card.removeEventListener('click', block, { capture: true }), 350);
      }
      card.style.transition = 'transform .18s ease';
      card.style.transform = commit ? 'translateX(' + (dx > 0 ? 110 : -110) + '%)' : '';
      setTimeout(() => { card.style.transition = ''; card.classList.remove('swipe-done', 'swipe-snooze', 'swipe-ready'); }, 200);
      if (!commit) return;
      if (navigator.vibrate) navigator.vibrate(15);
      if (dx > 0) act('complete', t.id, {}, 'Task complete.');
      else act('update', t.id, { snoozeUntil: addDays(today, 1), focus: false }, 'Snoozed until tomorrow.');
    };
    card.addEventListener('touchend', end);
    card.addEventListener('touchcancel', end);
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
      if (t.repeat) badges.append(badge('↻ ' + t.repeat, 'repeat'));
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

    if (!done) enableSwipe(el, t);
    const actions = $('.task-actions', el);
    if (!done && t.needsDecision) actions.append(button('🧭 Decide', () => openDecision(t), 'primary'));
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
    const upcoming = act_.filter(t => !isToday(t) && !(t.source === 'maintenance' && t.due && daysBetween(today, t.due) > 14)).sort(sortTasks);
    const waiting = tasks.filter(t => t.status === 'waiting').sort(sortTasks);
    const view = VIEWS[tab] ? tab : 'home';
    $('#viewBar').hidden = view === 'home';
    $('#viewTitle').textContent = view === 'home' ? '' : VIEWS[view].label;
    document.body.dataset.view = view;

    if (view === 'home') {
      renderHome(list, { todayList, upcoming, waiting });
    } else if (tab === 'today') {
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
    } else if (tab === 'weather') {
      renderWeather(list);
    } else if (tab === 'wardrobe') {
      renderWardrobe(list);
    } else if (tab === 'settings') {
      renderSettings(list);
    } else if (tab === 'tomorrow') {
      renderTomorrow(list);
    } else if (tab === 'maintenance') {
      renderMaintenance(list);
    } else if (tab === 'decisions') {
      const ds = tasks.filter(t => t.status !== 'done' && t.needsDecision).sort(sortTasks);
      if (!ds.length) empty(list, 'No open decisions.');
      group('Open decisions', ds, list);
    } else if (tab === 'memory') {
      renderMemory(list);
    } else if (tab === 'trips') {
      renderTrips(list);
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

  // ---------- Home tiles ----------
  const ICONS = {
    today: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    upcoming: '<path d="M4 6h11M4 12h11M4 18h7"/><path d="M17 15l3 3-3 3M20 18h-6"/>',
    waiting: '<path d="M7 3h10M7 21h10M8 3c0 5 8 5 8 9s-8 4-8 9M16 3c0 5-8 5-8 9s8 4 8 9"/>',
    calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/><path d="M8 14h3M13 14h3M8 17.5h3"/>',
    trips: '<path d="M2.5 16.5l19-7.5-4-2.5-5.5 2.2L6.5 5 4.8 6l3.4 4.6-3.7 1.5-2-1.3-1.3.7 1.8 3.4z"/><path d="M3 20.5h18"/>',
    memory: '<path d="M9.5 3.5a3.5 3.5 0 0 0-3.4 4.3A3.5 3.5 0 0 0 4 14a3.6 3.6 0 0 0 3 5.4 3 3 0 0 0 5-1V5.5a2.5 2.5 0 0 0-2.5-2z"/><path d="M14.5 3.5a3.5 3.5 0 0 1 3.4 4.3A3.5 3.5 0 0 1 20 14a3.6 3.6 0 0 1-3 5.4 3 3 0 0 1-5-1"/><path d="M12 8h-1.5M12 13h-2M12 13h2M12 8h1.5"/>',
    done: '<circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.8 2.8L16.5 9.5"/>',
    tomorrow: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/><path d="M16 3.5v2M15 4.5h2M19.5 8v1.6M18.7 8.8h1.6"/>',
    maintenance: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.1L3.8 16.9a1.6 1.6 0 0 0 2.3 2.3l5.5-5.5a4 4 0 0 0 5.1-5.4l-2.4 2.4-2.1-.4-.4-2.1z"/>',
    decisions: '<circle cx="12" cy="12" r="9"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/>',
    wardrobe: '<path d="M12 6.5a2 2 0 1 1 2-2"/><path d="M12 6.5v1.8L3.6 14.6A1.3 1.3 0 0 0 4.4 17h15.2a1.3 1.3 0 0 0 .8-2.4L12 8.3"/><path d="M7 20h10"/>',
    weather: '<path d="M7.5 18.5h9.2a3.8 3.8 0 0 0 .3-7.6 5.2 5.2 0 0 0-10-1A4.3 4.3 0 0 0 7.5 18.5z"/><path d="M16.5 3.5v1.6M20.6 5.4l-1.1 1.1M22 9.5h-1.6"/>'
  };
  const VIEWS = {
    home: { label: 'Home' },
    today: { label: 'Today' }, upcoming: { label: 'Upcoming' }, waiting: { label: 'Waiting on' },
    weather: { label: 'Weather & wear' }, wardrobe: { label: 'Wardrobe' }, settings: { label: 'Settings' },
    tomorrow: { label: 'Tomorrow' }, maintenance: { label: 'Maintenance' }, decisions: { label: 'Decisions' },
    calendar: { label: 'Calendar' }, trips: { label: 'Trips' }, memory: { label: 'Memory' }, done: { label: 'Done' }
  };
  function icon(name) {
    const span = document.createElement('span');
    span.className = 'tile-icon';
    span.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICONS[name] + '</svg>';
    return span;
  }
  function tile(view, opts) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tile card' + (opts.wide ? ' wide' : '') + (opts.alert ? ' alert' : '');
    b.addEventListener('click', () => go(view));
    const top = document.createElement('div'); top.className = 'tile-top';
    top.append(icon(view));
    if (opts.count !== undefined && opts.count !== null && opts.count !== '') {
      const n = document.createElement('span'); n.className = 'tile-count'; n.textContent = opts.count; top.append(n);
    }
    const label = document.createElement('span'); label.className = 'tile-label'; label.textContent = VIEWS[view].label;
    const sub = document.createElement('span'); sub.className = 'tile-sub'; sub.textContent = opts.sub || '';
    b.append(top, label, sub);
    return b;
  }

  function renderHome(list, d) {
    if (events === null) loadEvents();
    if (memory === null) loadMemory();
    if (trips === null) loadTrips();
    const overdue = d.todayList.filter(t => t.due && t.due < today).length;
    const grid = document.createElement('div'); grid.className = 'tiles';

    // Today (wide): briefing headline or counts
    const headline = briefing && briefing.data && briefing.date === today ? briefing.data.headline : '';
    grid.append(tile('today', {
      wide: true, count: d.todayList.length || '', alert: overdue > 0,
      sub: headline || (overdue ? overdue + ' overdue · ' : '') + (d.todayList.length ? d.todayList.length + ' to do today' : 'Nothing due today')
    }));

    // Tomorrow: wide and near the top in the evening
    if (evening === null) loadEvening();
    const isEvening = new Date().getHours() >= 17;
    const prep = evening && evening.prep;
    const tomorrowTile = tile('tomorrow', {
      wide: isEvening, count: '',
      sub: evening === null ? 'Loading…' : prep && prep.date > today
        ? prep.data.headline + (prep.data.firstCommitment ? '\nFirst: ' + prep.data.firstCommitment + (prep.data.leaveBy ? ' · leave ' + prep.data.leaveBy : '') : '')
        : 'Ready at ' + fmtHour(evening.hour) + ' · tap to prepare now'
    });
    if (isEvening) grid.append(tomorrowTile);

    // Weather (wide)
    if (weather === null) loadWeather();
    let wxSub = 'Loading…', wxCount = '';
    if (weather && weather.needsLocation) wxSub = 'Tap to set your location for weather-based outfit advice';
    else if (weather && weather.current) {
      wxCount = weather.current.temp + '°';
      wxSub = (weather.locations && weather.locations.length > 1 ? weather.locations.map(l => l.name).join(' → ') + '\n' : '') + weather.current.emoji + ' ' + weather.current.conditions + ' · H ' + weather.today.high + '° L ' + weather.today.low + '°' +
        (weather.today.rainChance >= 40 ? ' · ' + weather.today.rainChance + '% rain' : '') +
        (weather.outfit ? '\nWear: ' + weather.outfit.summary : '');
    } else if (weather && weather.error) wxSub = weather.error;
    grid.append(tile('weather', { wide: true, count: wxCount, sub: wxSub }));

    // Calendar: next event from now
    const nowMs = Date.now();
    const next = (events || []).find(e => (e.allDay ? e.date >= today : new Date(e.end || e.start).getTime() > nowMs));
    grid.append(tile('calendar', {
      count: events ? (events.filter(e => e.date === today).length || '') : '',
      sub: events === null ? 'Loading…' : next ? (next.date === today ? (next.allDay ? 'Today' : next.time) : fmtDate(next.date)) + ' · ' + next.title : 'Nothing scheduled'
    }));

    grid.append(tile('upcoming', {
      count: d.upcoming.length || '',
      sub: d.upcoming.length ? 'Next: ' + d.upcoming[0].title : 'All clear'
    }));

    grid.append(tile('waiting', {
      count: d.waiting.length || '',
      sub: d.waiting.length ? d.waiting.length === 1 ? 'On ' + (d.waiting[0].waitingOn || '…') : d.waiting.length + ' follow-ups' : 'Nobody to chase'
    }));

    const nextTrip = (trips || []).filter(t => (t.endDate || t.startDate) >= today)[0];
    let tripSub = trips === null ? 'Loading…' : 'No trips planned';
    if (nextTrip) {
      const dd = daysBetween(today, nextTrip.startDate);
      tripSub = nextTrip.name.replace(/^Trip to /, '') + (dd > 0 ? ' · in ' + dd + 'd' : ' · now');
    }
    grid.append(tile('trips', { count: nextTrip && daysBetween(today, nextTrip.startDate) > 0 ? daysBetween(today, nextTrip.startDate) + 'd' : '', sub: tripSub }));

    const nextDate = memory && memory.upcoming && memory.upcoming[0];
    grid.append(tile('memory', {
      count: memory ? (memory.items.length || '') : '',
      sub: memory === null ? 'Loading…' : nextDate
        ? (nextDate.kind === 'birthday' ? '🎂 ' : nextDate.kind === 'expiry' ? '📄 ' : '📌 ') + nextDate.subject + (nextDate.inDays === 0 ? ' · today' : ' · ' + nextDate.inDays + 'd')
        : (memory.items.length ? memory.items.length + ' things remembered' : 'Nothing saved yet')
    }));

    if (!isEvening) grid.append(tomorrowTile);
    const decisionsOpen = tasks.filter(t => t.status !== 'done' && t.needsDecision);
    if (decisionsOpen.length) {
      grid.append(tile('decisions', { count: decisionsOpen.length, alert: decisionsOpen.some(t => t.due && t.due <= today),
        sub: decisionsOpen.sort(sortTasks)[0].title }));
    }
    if (maint === null) loadMaint();
    const nextMaint = maint && maint.items && maint.items[0];
    grid.append(tile('maintenance', {
      count: maint && maint.items ? (maint.items.filter(i => i.due && daysBetween(today, i.due) <= 7).length || '') : '',
      sub: maint === null ? 'Loading…' : !maint.profile ? 'Set up your home & life schedule' : nextMaint ? 'Next: ' + nextMaint.title + ' · ' + fmtDate(nextMaint.due) : 'All up to date'
    }));
    if (wardrobe === null) loadWardrobe();
    grid.append(tile('wardrobe', {
      count: wardrobe ? (wardrobe.length || '') : '',
      sub: wardrobe === null ? 'Loading…' : wardrobe.length ? wardrobe.length + ' items · 📸 add from a selfie' : 'Build it from outfit selfies 📸'
    }));

    const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString();
    const doneWeek = tasks.filter(t => t.status === 'done' && (t.completedAt || '') >= weekAgo).length;
    grid.append(tile('done', { count: doneWeek || '', sub: doneWeek ? doneWeek + ' finished this week' : 'Nothing finished this week' }));

    list.append(grid);
  }

  // ---------- Weather & what to wear ----------
  async function loadWeather() {
    weather = weather || { loading: true };
    try { weather = await api('weather'); } catch (err) { weather = { error: err.message }; }
    if (tab === 'weather' || tab === 'home') render();
  }

  const DAY_LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
  const elx = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

  // ----- Outfit photo (selfie) review -----
  let reviewing = false;
  function pickPhoto() {
    return new Promise(resolve => {
      const inp = document.createElement('input');
      inp.type = 'file'; inp.accept = 'image/*';
      inp.addEventListener('change', () => resolve(inp.files[0] || null));
      inp.click();
    });
  }
  async function reviewOutfit() {
    const file = await pickPhoto();
    if (!file) return;
    reviewing = true; render();
    showStatus('Wilma is looking at your outfit…');
    try {
      const small = await shrinkImage(file);
      const data = await blobToBase64(small);
      const r = await api('outfitReview', { image: { mediaType: small.type || 'image/jpeg', data } });
      if (!r.review.isOutfitPhoto) showStatus('Wilma couldn\'t see an outfit in that photo. Try a mirror selfie showing your clothes.', true);
      else {
        weather = Object.assign(weather || {}, { review: { date: today, review: r.review } });
        wardrobe = null;
        showStatus('Reviewed. Wardrobe: ' + r.added + ' new, ' + r.updated + ' recognised.');
      }
    } catch (err) { showStatus(err.message, true); }
    reviewing = false; render();
  }
  function reviewCard(rv) {
    const card = elx('section', 'card wx-review');
    const head = elx('div', 'briefing-head');
    head.append(elx('h3', '', 'Outfit review'));
    head.append(button('📸 New photo', reviewOutfit, 'ghost small'));
    card.append(head);
    const score = elx('div', 'wx-score');
    const v = rv.verdict || 'okay';
    score.append(elx('span', 'wx-score-n v-' + v, (rv.weatherFit || '?') + '/10'), elx('span', 'badge v-' + v, v));
    card.append(score);
    card.append(elx('p', 'b-headline', rv.summary || ''));
    const sec = (title, items, cls) => {
      if (!items || !items.length) return;
      card.append(elx('h4', 'b-title', title));
      const ul = elx('ul', 'b-list ' + (cls || '')); items.forEach(t => ul.append(elx('li', '', t))); card.append(ul);
    };
    sec('Works well', rv.good, 'good');
    sec('Consider', rv.improve);
    sec('Later today', rv.later);
    if (rv.woreSummary) card.append(elx('p', 'muted wx-why', 'Wearing: ' + rv.woreSummary));
    return card;
  }

  function renderWeather(list) {
    const el = elx;
    if (weather === null || weather.loading) { empty(list, 'Checking the sky…'); if (weather === null) loadWeather(); return; }
    if (weather.fromHome) { weather.fromHome = false; loadWeather(); }   // fetch today's advice + feedback
    if (weather.error) { list.append(el('p', 'status err', weather.error)); }
    const prefs = weather.prefs || {};
    const locs = prefs.locations || [];

    // Where are you today?
    if (locs.length > 1) {
      const bar = el('div', 'wx-where');
      bar.append(el('span', 'b-title', 'Today:'));
      locs.forEach(l => {
        const on = (weather.todayIds || []).indexOf(l.id) >= 0;
        const b = el('button', 'chip' + (on ? ' on' : ''), (l.type === 'work' ? '💼 ' : '🏠 ') + l.name);
        b.type = 'button';
        b.addEventListener('click', async () => {
          const ids = new Set(weather.todayIds || []);
          if (on) ids.delete(l.id); else ids.add(l.id);
          if (!ids.size) return showStatus('Pick at least one location.', true);
          try { await api('todayLocations', { ids: Array.from(ids) }); weather = null; render(); }
          catch (err) { showStatus(err.message, true); }
        });
        bar.append(b);
      });
      list.append(bar);
    }

    if (weather.current) {
      const primary = (weather.locations || [])[0] || {};
      const now = el('section', 'card wx-now');
      const big = el('div', 'wx-big');
      big.append(el('span', 'wx-emoji', weather.current.emoji), el('span', 'wx-temp', weather.current.temp + '°'));
      const info = el('div', 'wx-info');
      info.append(el('div', 'wx-cond', weather.current.conditions));
      info.append(el('div', 'muted', 'Feels like ' + weather.current.feels + '° · wind ' + weather.current.wind + (weather.unit === 'C' ? ' km/h' : ' mph')));
      info.append(el('div', 'muted', 'Today H ' + weather.today.high + '° L ' + weather.today.low + '° · ' + (weather.today.rainChance || 0) + '% chance of ' + (weather.today.snow > 0 ? 'snow' : 'rain')));
      info.append(el('div', 'b-time', (primary.type === 'work' ? '💼 ' : '🏠 ') + (primary.name || '') + (weather.today.sunset ? ' · sunset ' + weather.today.sunset : '')));
      now.append(big, info);
      const parts = el('div', 'wx-parts');
      (weather.today.parts || []).forEach(p => {
        const c = el('div', 'wx-part');
        c.append(el('div', 'b-title', p.label), el('div', 'wx-part-emoji', p.emoji), el('div', 'wx-part-temp', p.temp + '°'),
          el('div', 'muted', 'feels ' + p.feels + '°'), el('div', 'muted', p.rainChance + '% 💧'));
        parts.append(c);
      });
      now.append(parts);
      list.append(now);

      // Other locations today
      (weather.locations || []).slice(1).forEach(l => {
        const c = el('section', 'card wx-other-loc');
        if (l.error) { c.append(el('p', 'muted', l.name + ': weather unavailable')); list.append(c); return; }
        c.append(el('div', 'b-time', (l.type === 'work' ? '💼 ' : '🏠 ') + l.name));
        c.append(el('p', '', l.current.emoji + ' ' + l.current.temp + '° now (feels ' + l.current.feels + '°) · H ' + l.today.high + '° L ' + l.today.low + '° · ' + (l.today.rainChance || 0) + '% rain'));
        list.append(c);
      });

      // Outfit
      const of = el('section', 'card wx-outfit');
      const head = el('div', 'briefing-head');
      head.append(el('h3', '', 'What to wear'));
      const tools = el('div', 'trip-tools');
      tools.append(button(weather.outfit ? 'Refresh' : 'Suggest', async () => {
        showStatus('Wilma is picking your outfit…');
        try { const r = await api('weatherRefresh'); weather.outfit = r.outfit; weather.outfitAt = r.outfitAt; render(); showStatus('Updated.'); }
        catch (err) { showStatus(err.message, true); }
      }, 'ghost small'));
      head.append(tools);
      of.append(head);
      if (weather.outfitError) of.append(el('p', 'error', weather.outfitError));
      const o = weather.outfit;
      if (o) {
        of.append(el('p', 'b-headline', o.summary));
        const ul = el('ul', 'b-list');
        (o.items || []).forEach(it => { const li = el('li'); li.append(el('strong', '', it.item)); if (it.note) li.append(el('span', 'muted', ' — ' + it.note)); ul.append(li); });
        of.append(ul);
        if (o.carry && o.carry.length) {
          of.append(el('h4', 'b-title', 'Bring'));
          const chips = el('div', 'badges');
          o.carry.forEach(c => chips.append(badge(c, 'soon')));
          of.append(chips);
        }
        if (o.timing && o.timing.length) {
          of.append(el('h4', 'b-title', 'Through the day'));
          const tl = el('ul', 'b-list'); o.timing.forEach(t => tl.append(el('li', '', t))); of.append(tl);
        }
        if (o.why) of.append(el('p', 'muted wx-why', o.why));
      } else if (!weather.outfitError) {
        of.append(el('p', 'muted', 'Tap Suggest for today\'s outfit.'));
      }
      const snap = button(reviewing ? 'Reviewing…' : '📸 Review my outfit', reviewOutfit, 'primary wx-snap');
      snap.disabled = reviewing;
      of.append(snap);
      list.append(of);

      // Selfie review
      const rv = weather.review && weather.review.date === today ? weather.review.review : null;
      if (rv && rv.isOutfitPhoto !== false) list.append(reviewCard(rv));

      // Feedback: how you felt in what you actually wore
      const fbCard = el('section', 'card wx-feedback');
      const f0 = weather.feedback && weather.feedback.date === today ? weather.feedback : null;
      const LABELS = { cold: '🥶 Too cold', right: '👍 Just right', warm: '🥵 Too warm' };
      const send = async (rating, wore) => {
        const note = rating === 'right' ? '' : (prompt('Anything specific? (optional, e.g. "fine until the evening game")') || '');
        try { const r = await api('weatherFeedback', { rating, note, wore: wore || '' }); weather.feedback = r.feedback; render(); showStatus('Got it. Future advice will adjust.'); }
        catch (err) { showStatus(err.message, true); }
      };
      const fromPhoto = !!rv;
      if (f0) {
        fbCard.append(el('h4', 'b-title', 'Thanks — Wilma will remember'));
        fbCard.append(el('p', 'muted wx-fb-given', 'You felt ' + LABELS[f0.rating].replace(/^\S+ /, '').toLowerCase() + ' in ' +
          (f0.followedAdvice === false ? f0.outfit : 'the suggested outfit') + '. Tap again to change.'));
      } else {
        fbCard.append(el('h4', 'b-title', fromPhoto ? 'In the outfit from your photo, I felt:' : 'In today\'s outfit, I felt:'));
      }
      const row = el('div', 'wx-fb-row');
      Object.keys(LABELS).forEach(val => row.append(button(LABELS[val], () => send(val, ''),
        f0 && f0.rating === val ? 'primary small' : 'ghost small')));
      if (!fromPhoto) {
        row.append(button('👕 Wore something else', async () => {
          const box = fbCard.querySelector('.wx-other'); box.hidden = !box.hidden;
          if (!box.hidden) box.querySelector('input').focus();
        }, 'ghost small'));
      }
      fbCard.append(row);
      const otherBox = el('div', 'wx-other'); otherBox.hidden = true;
      const wore = el('input'); wore.placeholder = 'What did you wear? e.g. "fleece and jeans, no hat"'; wore.maxLength = 300;
      const row2 = el('div', 'wx-fb-row');
      otherBox.append(el('p', 'muted', 'What did you wear, and how did you feel in it? (Or tap 📸 Review my outfit.)'), wore, row2);
      Object.keys(LABELS).forEach(val => row2.append(button(LABELS[val], () => {
        if (!wore.value.trim()) { wore.focus(); return showStatus('Tell Wilma what you wore first.', true); }
        return send(val, wore.value.trim());
      }, 'ghost small')));
      fbCard.append(otherBox);
      list.append(fbCard);

      // Tomorrow
      if (weather.tomorrow) {
        const t = weather.tomorrow;
        const tm = el('section', 'card wx-tomorrow');
        tm.append(el('h3', 'b-title', 'Tomorrow'));
        tm.append(el('p', '', t.emoji + ' ' + t.conditions + ' · H ' + t.high + '° L ' + t.low + '° · feels ' + t.feelsLow + '–' + t.feelsHigh + '° · ' + (t.rainChance || 0) + '% ' + (t.snow > 0 ? 'snow' : 'rain')));
        list.append(tm);
      }
    }

    list.append(weatherSettings(prefs));
  }

  // ----- Weather settings: locations (personal / work), dress codes, comfort -----
  function weatherSettings(prefs) {
    const el = elx;
    const pf = el('details', 'card wx-prefs');
    if (weather.needsLocation) pf.open = true;
    pf.append(el('summary', 'b-title', weather.needsLocation ? 'Set up weather' : 'Locations & preferences'));
    let locs = JSON.parse(JSON.stringify(prefs.locations || []));
    const form = el('form', 'wx-form');
    form.innerHTML = `
      <div class="b-title">Locations</div>
      <div class="wx-locs"></div>
      <label>Add a location<div class="wx-loc"><input name="locq" placeholder="Town, city or address area" autocomplete="off"><button type="button" class="ghost small" data-act="search">Search</button><button type="button" class="ghost small" data-act="gps">📍 Here</button></div></label>
      <div class="wx-results"></div>
      <div class="row2">
        <label>Units<select name="unit"><option value="F">°F / mph</option><option value="C">°C / km/h</option></select></label>
        <label>I usually feel<select name="runs"><option value="cold">Colder than most</option><option value="neutral">About average</option><option value="warm">Warmer than most</option></select></label>
      </div>
      <label>💼 Work dress code<textarea name="workStyle" rows="2" placeholder="e.g. Business casual: chinos or trousers, collared shirt, no sneakers"></textarea></label>
      <label>🏠 Personal style<textarea name="personalStyle" rows="2" placeholder="e.g. Jeans, hoodies, sneakers; dress up a bit for dinners out"></textarea></label>
      <label>Other preferences<textarea name="style" rows="2" placeholder="e.g. Hate carrying umbrellas — prefer a hood. Bike to work Tue/Thu."></textarea></label>
      <label>Clothes not yet in your wardrobe (optional)<textarea name="wardrobe" rows="2" placeholder="Anything Wilma hasn't seen in a photo yet"></textarea></label>
      <div class="sheet-actions"><span class="spacer"></span><button class="primary" type="submit">Save</button></div>`;
    const f = form.elements;
    f.unit.value = prefs.unit || 'F'; f.runs.value = prefs.runs || 'neutral';
    f.workStyle.value = prefs.workStyle || ''; f.personalStyle.value = prefs.personalStyle || '';
    f.style.value = prefs.style || ''; f.wardrobe.value = prefs.wardrobe || '';
    const locBox = form.querySelector('.wx-locs');
    const drawLocs = () => {
      locBox.replaceChildren();
      if (!locs.length) locBox.append(el('p', 'muted', 'No locations yet — add your home first.'));
      locs.forEach((l, i) => {
        const card = el('div', 'wx-loc-card');
        const top = el('div', 'wx-loc-top');
        const name = el('input'); name.value = l.name; name.maxLength = 100; name.addEventListener('input', () => { l.name = name.value; });
        const type = el('select'); type.innerHTML = '<option value="personal">🏠 Personal</option><option value="work">💼 Work</option>'; type.value = l.type || 'personal';
        type.addEventListener('change', () => { l.type = type.value; });
        const del = el('button', 'chip-x', '×'); del.type = 'button'; del.title = 'Remove location';
        del.addEventListener('click', () => { locs.splice(i, 1); drawLocs(); });
        top.append(name, type, del);
        const days = el('div', 'wx-days');
        days.append(el('span', 'muted', 'Usually here:'));
        DAY_LETTERS.forEach((d, di) => {
          const on = (l.days || []).indexOf(di) >= 0;
          const b = el('button', 'day' + (on ? ' on' : ''), d); b.type = 'button';
          b.title = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][di];
          b.addEventListener('click', () => {
            l.days = l.days || [];
            const k = l.days.indexOf(di);
            if (k >= 0) l.days.splice(k, 1); else l.days.push(di);
            b.classList.toggle('on');
          });
          days.append(b);
        });
        const notes = el('input'); notes.placeholder = 'Notes (e.g. client-facing, outdoor site, 15-min walk from train)'; notes.value = l.notes || ''; notes.maxLength = 300;
        notes.addEventListener('input', () => { l.notes = notes.value; });
        card.append(top, days, notes);
        locBox.append(card);
      });
    };
    drawLocs();
    const results = form.querySelector('.wx-results');
    const addLoc = (place) => {
      const isFirst = !locs.length;
      const name = (prompt('Name this location', isFirst ? 'Home' : place.name.split(',')[0]) || place.name).slice(0, 100);
      locs.push({ name, lat: place.lat, lon: place.lon, type: isFirst ? 'personal' : 'work', days: isFirst ? [0, 1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5], notes: '' });
      results.replaceChildren(); f.locq.value = '';
      drawLocs();
      showStatus('Added ' + name + '. Set work/personal and days, then tap Save.');
    };
    form.querySelector('[data-act=search]').addEventListener('click', async () => {
      results.replaceChildren(el('p', 'muted', 'Searching…'));
      try {
        const { places } = await api('geocode', { query: f.locq.value });
        results.replaceChildren();
        if (!places.length) results.append(el('p', 'muted', 'No matches. Try the town name.'));
        places.forEach(pl => { const b = el('button', 'ghost small wx-place', pl.name); b.type = 'button'; b.addEventListener('click', () => addLoc(pl)); results.append(b); });
      } catch (err) { results.replaceChildren(el('p', 'error', err.message)); }
    });
    form.querySelector('[data-act=gps]').addEventListener('click', () => {
      if (!navigator.geolocation) return showStatus('Location is not available on this device.', true);
      navigator.geolocation.getCurrentPosition(pos => addLoc({ name: 'Here', lat: Math.round(pos.coords.latitude * 100) / 100, lon: Math.round(pos.coords.longitude * 100) / 100 }),
        err => showStatus('Could not get your location: ' + err.message, true), { timeout: 15000 });
    });
    f.locq.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); form.querySelector('[data-act=search]').click(); } });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!locs.length) return showStatus('Add at least one location first.', true);
      try {
        await api('weatherPrefs', { unit: f.unit.value, runs: f.runs.value, workStyle: f.workStyle.value, personalStyle: f.personalStyle.value,
          style: f.style.value, wardrobe: f.wardrobe.value, locations: locs });
        showStatus('Saved. Updating your forecast…');
        weather = null; render();
      } catch (err) { showStatus(err.message, true); }
    });
    pf.append(form);
    return pf;
  }

  // ---------- Wardrobe ----------
  let wardrobe = null;
  const CAT_ORDER = ['outerwear', 'layer', 'top', 'dress', 'bottom', 'footwear', 'activewear', 'accessory', 'other'];
  const CAT_LABEL = { outerwear: 'Outerwear', layer: 'Layers', top: 'Tops', dress: 'Dresses', bottom: 'Bottoms', footwear: 'Footwear', activewear: 'Activewear', accessory: 'Accessories', other: 'Other' };
  async function loadWardrobe() {
    try { wardrobe = (await api('wardrobe')).items; } catch (err) { wardrobe = []; showStatus(err.message, true); }
    if (tab === 'wardrobe' || tab === 'home') render();
  }
  function wardrobeForm(item) {
    const el = elx;
    const form = el('form', 'card mem-form wd-form');
    form.innerHTML = `
      <label>Item<input name="name" required maxlength="100" placeholder="e.g. Navy rain shell"></label>
      <div class="row2">
        <label>Type<select name="category">${CAT_ORDER.map(c => `<option value="${c}">${CAT_LABEL[c]}</option>`).join('')}</select></label>
        <label>Colour<input name="color" maxlength="40"></label>
      </div>
      <div class="row2">
        <label>Warmth<select name="warmth"><option value="0">0 · minimal</option><option value="1">1</option><option value="2">2</option><option value="3">3</option><option value="4">4</option><option value="5">5 · very warm</option></select></label>
        <label>Formality<select name="formality"><option>casual</option><option>smart casual</option><option>business</option><option>formal</option><option>athletic</option></select></label>
      </div>
      <label class="check"><input type="checkbox" name="waterproof"> Waterproof</label>
      <label>Notes<input name="notes" maxlength="300"></label>
      <div class="sheet-actions"><span class="spacer"></span><button type="button" class="ghost wd-cancel">Cancel</button><button class="primary" type="submit">Save</button></div>`;
    const f = form.elements;
    if (item) { f.name.value = item.name; f.category.value = item.category; f.color.value = item.color || ''; f.warmth.value = String(item.warmth || 0); f.formality.value = item.formality || 'casual'; f.waterproof.checked = !!item.waterproof; f.notes.value = item.notes || ''; }
    form.querySelector('.wd-cancel').addEventListener('click', () => form.remove());
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('wardrobeSave', { item: { id: item ? item.id : undefined, name: f.name.value, category: f.category.value, color: f.color.value,
          warmth: Number(f.warmth.value), formality: f.formality.value, waterproof: f.waterproof.checked, notes: f.notes.value } });
        showStatus('Saved.'); wardrobe = null; render();
      } catch (err) { showStatus(err.message, true); }
    });
    return form;
  }
  function renderWardrobe(list) {
    const el = elx;
    if (wardrobe === null) { empty(list, 'Loading…'); loadWardrobe(); return; }
    const bar = el('div', 'mem-bar wd-bar');
    const snap = button(reviewing ? 'Reviewing…' : '📸 Add from outfit photo', async () => { await reviewOutfit(); }, 'primary');
    const add = button('+ Item', () => { const fm = wardrobeForm(null); bar.after(fm); fm.elements.name.focus(); }, 'ghost');
    bar.append(snap, add); list.append(bar);
    if (!wardrobe.length) {
      empty(list, 'Your wardrobe is empty. Take an outfit selfie each day (📸) and Wilma will build it automatically, or add items by hand.');
      return;
    }
    list.append(el('p', 'muted wd-count', wardrobe.length + ' items · used for outfit advice and trip packing lists'));
    CAT_ORDER.forEach(cat => {
      const items = wardrobe.filter(w => w.category === cat).sort((a, b) => (b.timesWorn || 0) - (a.timesWorn || 0));
      if (!items.length) return;
      const card = el('section', 'card mem-card');
      card.append(el('h3', 'mem-subject', CAT_LABEL[cat] + ' · ' + items.length));
      items.forEach(w => {
        const row = el('div', 'mem-row wd-row');
        const text = el('div', 'mem-text');
        text.append(el('div', 'wd-name', w.name));
        const chips = el('div', 'badges');
        if (w.color) chips.append(badge(w.color));
        chips.append(badge('warmth ' + '●'.repeat(w.warmth || 0) + '○'.repeat(5 - (w.warmth || 0)), 'wd-warm'));
        if (w.waterproof) chips.append(badge('💧 waterproof', 'soon'));
        chips.append(badge(w.formality));
        text.append(chips);
        text.append(el('div', 'muted wd-worn', (w.timesWorn ? 'Worn ' + w.timesWorn + '×' : 'Not worn yet') + (w.lastWorn ? ' · last ' + fmtDate(w.lastWorn) : '') + (w.notes ? ' · ' + w.notes : '')));
        const tools = el('div', 'wd-tools');
        tools.append(button('Edit', () => { const fm = wardrobeForm(w); row.after(fm); }, 'ghost small'));
        const del = el('button', 'chip-x', '×'); del.title = 'Remove from wardrobe';
        del.addEventListener('click', async () => {
          if (!confirm('Remove "' + w.name + '" from your wardrobe?')) return;
          try { await api('wardrobeDelete', { id: w.id }); wardrobe = wardrobe.filter(x => x.id !== w.id); render(); } catch (err) { showStatus(err.message, true); }
        });
        tools.append(del);
        row.append(text, tools); card.append(row);
      });
      list.append(card);
    });
  }

  // ---------- Tomorrow (evening wind-down) ----------
  function fmtHour(h) { h = Number(h) || 20; return new Date(2000, 0, 1, h).toLocaleTimeString([], { hour: 'numeric' }); }
  async function loadEvening() {
    evening = evening || { loading: true };
    try { evening = await api('evening'); } catch (err) { evening = { prep: null, hour: 20, error: err.message }; }
    if (tab === 'tomorrow' || tab === 'home') render();
  }
  function checklist(card, title, items, key) {
    if (!items || !items.length) return;
    card.append(elx('h4', 'b-title', title));
    let ticks = {};
    try { ticks = JSON.parse(localStorage.getItem(key) || '{}'); } catch (e) { /* storage unavailable */ }
    items.forEach((it, i) => {
      const lab = elx('label', 'check pack-item' + (ticks[i] ? ' done' : ''));
      const cb = elx('input'); cb.type = 'checkbox'; cb.checked = !!ticks[i];
      cb.addEventListener('change', () => {
        ticks[i] = cb.checked; lab.classList.toggle('done', cb.checked);
        try { localStorage.setItem(key, JSON.stringify(ticks)); } catch (e) { /* ignore */ }
      });
      lab.append(cb, document.createTextNode(it));
      card.append(lab);
    });
  }
  function renderTomorrow(list) {
    const el = elx;
    if (evening === null || evening.loading) { empty(list, 'Loading…'); if (evening === null) loadEvening(); return; }
    const prep = evening.prep && evening.prep.date > today ? evening.prep : null;
    const prepare = button(prep ? 'Refresh' : 'Prepare tomorrow now', async () => {
      showStatus('Wilma is preparing tomorrow…');
      try { evening = await api('eveningNow'); render(); showStatus('Tomorrow is handled.'); } catch (err) { showStatus(err.message, true); }
    }, prep ? 'ghost small' : 'primary');

    if (!prep) {
      const c = el('section', 'card');
      c.append(el('p', 'b-headline', 'Wilma prepares tomorrow every evening at ' + fmtHour(evening.hour) + ' and sends you a notification.'));
      c.append(prepare);
      list.append(c);
    } else {
      const d = prep.data;
      const c = el('section', 'card briefing');
      const head = el('div', 'briefing-head');
      head.append(el('h3', '', fmtDate(prep.date)), prepare);
      c.append(head);
      c.append(el('p', 'b-headline', d.headline));
      if (d.firstCommitment) {
        const fc = el('div', 'ev');
        fc.append(el('div', 'ev-time', d.leaveBy ? 'Leave ' + d.leaveBy : 'First'), el('div', '', d.firstCommitment));
        c.append(fc);
      }
      if (prep.weather) c.append(el('p', 'muted', prep.weather.emoji + ' ' + prep.weather.conditions + ' · H ' + prep.weather.high + '° L ' + prep.weather.low + '° · ' +
        (prep.weather.rainChance || 0) + '% rain' + (prep.weather.locations && prep.weather.locations.length ? ' · ' + prep.weather.locations.join(' → ') : '')));
      list.append(c);

      const o = el('section', 'card wx-outfit');
      o.append(el('h3', '', 'Lay out tonight'));
      o.append(el('p', 'b-headline', d.outfit.summary));
      const ul = el('ul', 'b-list');
      (d.outfit.items || []).forEach(it => { const li = el('li'); li.append(el('strong', '', it.item)); if (it.note) li.append(el('span', 'muted', ' — ' + it.note)); ul.append(li); });
      o.append(ul);
      list.append(o);

      const k = el('section', 'card');
      checklist(k, '🎒 Pack your bag', d.bag, 'wilma.bag.' + prep.date);
      checklist(k, 'Tonight', d.tonight, 'wilma.tonight.' + prep.date);
      if (d.dueTomorrow && d.dueTomorrow.length) {
        k.append(el('h4', 'b-title', 'Due tomorrow'));
        const dl = el('ul', 'b-list'); d.dueTomorrow.forEach(t => dl.append(el('li', '', t))); k.append(dl);
      }
      if (k.childNodes.length) list.append(k);
    }

    // Brain dump
    const bd = el('section', 'card brain');
    bd.append(el('h3', 'b-title', '🧠 Brain dump'));
    bd.append(el('p', 'muted', 'Anything on your mind? Type or speak it all. Wilma will sort it into tasks, events and things to remember.'));
    const ta = el('textarea'); ta.rows = 4; ta.placeholder = 'e.g. call the dentist, Leo needs new cleats before Saturday, book flights for March, Sam\'s birthday is the 15th…';
    const send = button('Sort it', async () => {
      const text = ta.value.trim();
      if (!text) return showStatus('Write something first.', true);
      send.textContent = 'Sorting…';
      try {
        const r = await api('ask', { message: 'BRAIN DUMP: ' + text, history: [] });
        ta.value = '';
        brainReply = r.reply;
        out.textContent = r.reply; out.hidden = false;
        if (r.changed) { memory = null; events = null; maint = null; load(); }
      } catch (err) { showStatus(err.message, true); }
      send.textContent = 'Sort it';
    }, 'primary');
    const out = el('p', 'brain-out'); out.hidden = !brainReply; out.textContent = brainReply;
    bd.append(ta, send, out);
    list.append(bd);

    // Evening time
    const st = el('section', 'card');
    const lab = el('label', 'trip-purpose');
    lab.append(document.createTextNode('Evening wind-down at '));
    const sel = el('select');
    for (let h = 15; h <= 23; h++) { const op = el('option', '', fmtHour(h)); op.value = h; sel.append(op); }
    sel.value = String(evening.hour || 20);
    sel.addEventListener('change', async () => {
      try { const r = await api('eveningHour', { hour: Number(sel.value) }); evening.hour = r.hour; showStatus('Evening wind-down set for ' + fmtHour(r.hour) + '.'); }
      catch (err) { showStatus(err.message, true); }
    });
    lab.append(sel); st.append(lab);
    list.append(st);
  }

  // ---------- Decision assistant ----------
  const decDlg = $('#decisionDialog');
  let decTask = null;
  async function openDecision(t) {
    decTask = t;
    const body = $('#decisionBody');
    body.replaceChildren(elx('p', 'muted', 'Loading…'));
    $('#decisionRegen').hidden = true;
    if (decDlg.showModal) decDlg.showModal(); else decDlg.setAttribute('open', '');
    try {
      let r = await api('decision', { id: t.id });
      if (!r.brief) {
        body.replaceChildren(elx('p', 'muted', 'Wilma is reading the details and preparing your options… (up to a minute)'));
        r = await api('decisionBrief', { id: t.id });
      }
      drawDecision(r.brief);
    } catch (err) { body.replaceChildren(elx('p', 'error', err.message)); }
  }
  $('#decisionRegen').addEventListener('click', async () => {
    if (!decTask) return;
    $('#decisionBody').replaceChildren(elx('p', 'muted', 'Rebuilding the brief…'));
    try { drawDecision((await api('decisionBrief', { id: decTask.id })).brief); }
    catch (err) { $('#decisionBody').replaceChildren(elx('p', 'error', err.message)); }
  });
  function drawDecision(b) {
    const el = elx;
    const body = $('#decisionBody'); body.replaceChildren();
    $('#decisionRegen').hidden = false;
    body.append(el('p', 'b-headline', b.question));
    body.append(el('p', 'muted', (b.deadline ? '⏳ Decide by ' + fmtDate(b.deadline) + ' · ' : '') + (b.deadlineNote || '')));
    if (b.recommendation && b.recommendation.option) {
      const rec = el('div', 'dec-rec');
      rec.append(el('div', 'b-title', 'Wilma suggests · ' + b.recommendation.confidence + ' confidence'));
      rec.append(el('div', 'dec-rec-opt', b.recommendation.option));
      rec.append(el('div', 'muted', b.recommendation.reason));
      body.append(rec);
    }
    (b.options || []).forEach((o, i) => {
      const card = el('div', 'dec-opt' + (b.recommendation && b.recommendation.option === o.label ? ' recommended' : ''));
      const top = el('div', 'dec-opt-top');
      top.append(el('strong', '', o.label));
      if (o.cost) top.append(badge(o.cost, 'soon'));
      card.append(top);
      if (o.summary) card.append(el('p', 'muted', o.summary));
      const pc = el('div', 'dec-pc');
      if (o.pros && o.pros.length) { const ul = el('ul', 'b-list good'); o.pros.forEach(x => ul.append(el('li', '', x))); pc.append(ul); }
      if (o.cons && o.cons.length) { const ul = el('ul', 'b-list cons'); o.cons.forEach(x => ul.append(el('li', '', x))); pc.append(ul); }
      card.append(pc);
      if (o.followUps && o.followUps.length) card.append(el('p', 'muted dec-next', 'Then: ' + o.followUps.map(f => f.title).join(' · ')));
      card.append(button('Choose ' + o.label, async () => {
        if (!confirm('Go with "' + o.label + '"? Wilma will close this decision and add the follow-up tasks.')) return;
        try {
          const r = await api('decide', { id: decTask.id, option: i, note: '' });
          if (decDlg.close) decDlg.close(); else decDlg.removeAttribute('open');
          showStatus('Decided: ' + r.chosen + (r.created.length ? '. Added ' + r.created.length + ' follow-up task' + (r.created.length === 1 ? '' : 's') + '.' : '.'));
          load();
        } catch (err) { showStatus(err.message, true); }
      }, 'primary small'));
      body.append(card);
    });
    const sec = (title, items) => {
      if (!items || !items.length) return;
      body.append(el('h4', 'b-title', title));
      const ul = el('ul', 'b-list'); items.forEach(x => ul.append(el('li', '', x))); body.append(ul);
    };
    sec('Questions that decide it', b.keyQuestions);
    if (b.ifNoDecision) { body.append(el('h4', 'b-title', 'If you do nothing')); body.append(el('p', '', b.ifNoDecision)); }
    sec('Not known yet', b.missingInfo);
  }

  // ---------- Maintenance ----------
  const MAINT_CAT = { home: '🏠 Home', car: '🚗 Car', health: '🩺 Health', pets: '🐾 Pets', finance: '💳 Finance', personal: '• Personal' };
  async function loadMaint() {
    maint = maint || { loading: true };
    try { maint = await api('maintenance'); } catch (err) { maint = { items: [], log: [], profile: null, error: err.message }; }
    if (tab === 'maintenance' || tab === 'home') render();
  }
  function maintQuestionnaire(profile) {
    const el = elx;
    const p = profile || {};
    const f = el('form', 'card wx-form maint-form');
    const feats = ['Central heating / AC (HVAC)', 'Furnace or boiler', 'Water heater', 'Gutters', 'Lawn / garden', 'Sprinklers', 'Pool or hot tub',
      'Fireplace / chimney', 'Septic system', 'Well water', 'Dryer vent', 'Fridge water filter', 'Generator', 'Snow blower', 'Water softener', 'Solar panels'];
    f.innerHTML = `
      <h3 class="b-title">About your home & life</h3>
      <label>Home<select name="home"><option value="own house">I own a house</option><option value="own condo/apartment">I own a condo / apartment</option><option value="rent">I rent</option></select></label>
      <div class="b-title">Your home has</div>
      <div class="maint-feats">${feats.map(x => `<label class="check"><input type="checkbox" name="feat" value="${x}"> ${x}</label>`).join('')}</div>
      <label>Vehicles<input name="vehicles" placeholder="e.g. 2019 Honda CR-V (gas), Tesla Model 3 (EV)"></label>
      <label>Pets<input name="pets" placeholder="e.g. dog (Max, 5), cat"></label>
      <label>Health checkups for<input name="people" placeholder="e.g. me, partner, kids aged 8 and 12"></label>
      <label>Region / climate<input name="region" placeholder="e.g. Massachusetts — cold, snowy winters"></label>
      <label>Anything else<input name="other" placeholder="e.g. boat, rental property, bikes"></label>
      <div class="sheet-actions"><span class="spacer"></span><button class="primary" type="submit">Build my schedule</button></div>`;
    const e = f.elements;
    if (p.home) e.home.value = p.home;
    (p.features || []).forEach(x => { const cb = f.querySelector('input[value="' + x.replace(/"/g, '') + '"]'); if (cb) cb.checked = true; });
    ['vehicles', 'pets', 'people', 'region', 'other'].forEach(k => { if (p[k]) e[k].value = p[k]; });
    f.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const answers = { home: e.home.value, features: Array.from(f.querySelectorAll('input[name=feat]:checked')).map(x => x.value),
        vehicles: e.vehicles.value, pets: e.pets.value, people: e.people.value, region: e.region.value, other: e.other.value };
      const btn = f.querySelector('button[type=submit]'); btn.disabled = true; btn.textContent = 'Building…';
      try {
        const r = await api('maintenanceSetup', { answers });
        showStatus('Added ' + r.created.length + ' maintenance item' + (r.created.length === 1 ? '' : 's') + '.');
        maint = null; load(); render();
      } catch (err) { showStatus(err.message, true); btn.disabled = false; btn.textContent = 'Build my schedule'; }
    });
    return f;
  }
  function renderMaintenance(list) {
    const el = elx;
    if (maint === null || maint.loading) { empty(list, 'Loading…'); if (maint === null) loadMaint(); return; }
    if (!maint.profile) {
      list.append(el('p', 'muted maint-intro', 'Answer a few questions and Wilma will build a seasonal schedule (filters, gutters, car service, checkups…) as repeating tasks, so you never have to remember them.'));
      list.append(maintQuestionnaire(null));
      return;
    }
    const bar = el('div', 'mem-bar wd-bar');
    bar.append(button('Update questionnaire', () => { const q = maintQuestionnaire(maint.profile); bar.after(q); q.scrollIntoView({ behavior: 'smooth' }); }, 'ghost'));
    bar.append(button('+ Item', () => { go('home'); setTimeout(() => { manualSource = 'maintenance'; $('#moreBtn').click(); const f = $('#manualAdd').elements; f.repeat.value = 'yearly'; f.category.value = 'home'; }, 200); }, 'ghost'));
    list.append(bar);
    const byCat = {};
    maint.items.forEach(i => (byCat[i.category] = byCat[i.category] || []).push(i));
    if (!maint.items.length) empty(list, 'No maintenance items yet.');
    Object.keys(MAINT_CAT).concat(Object.keys(byCat).filter(c => !MAINT_CAT[c])).forEach(cat => {
      const items = byCat[cat]; if (!items || !items.length) return;
      const card = el('section', 'card mem-card');
      card.append(el('h3', 'mem-subject', (MAINT_CAT[cat] || cat) + ' · ' + items.length));
      items.forEach(i => {
        const row = el('div', 'mem-row wd-row');
        const text = el('div', 'mem-text');
        text.append(el('div', 'wd-name', i.title));
        const chips = el('div', 'badges');
        const dd = daysBetween(today, i.due);
        chips.append(badge(dd < 0 ? 'Overdue · ' + fmtDate(i.due) : dd <= 7 ? 'Due ' + fmtDate(i.due) : 'Next ' + fmtDate(i.due), dd < 0 ? 'overdue' : dd <= 7 ? 'soon' : ''));
        if (i.repeat) chips.append(badge('↻ ' + (i.repeat === 'semiannual' ? 'every 6 months' : i.repeat), 'repeat'));
        text.append(chips);
        text.append(el('div', 'muted wd-worn', (i.lastDone ? 'Last done ' + fmtDate(i.lastDone) : 'Not logged yet') + (i.details ? ' · ' + i.details : '')));
        const tools = el('div', 'wd-tools');
        tools.append(button('Done', async () => {
          try {
            const r = await api('complete', { id: i.id });
            showStatus('Logged. Next one ' + (r.next ? fmtDate(r.next.due) : 'scheduled') + '.');
            maint = null; load(); render();
          } catch (err) { showStatus(err.message, true); }
        }, 'primary small'));
        row.append(text, tools); card.append(row);
      });
      list.append(card);
    });
    if (maint.log && maint.log.length) {
      const d = el('details', 'past-trips');
      d.append(el('summary', 'group-title', 'History (' + maint.log.length + ')'));
      const c = el('section', 'card');
      maint.log.forEach(l => { const r = el('div', 'ev'); r.append(el('div', 'ev-time', fmtDate(l.date)), el('div', '', l.title)); c.append(r); });
      d.append(c); list.append(d);
    }
  }

  // ---------- Settings: usage & costs, models, schedule ----------
  const MODEL_LABEL = { 'claude-opus-5-5': 'Best · Opus 5.5', 'claude-sonnet-5-5': 'Balanced · Sonnet 5.5 (≈½ cost)', 'claude-haiku-5-5': 'Economy · Haiku 5.5 (≈¹⁄₄₀ cost)' };
  const MODEL_FACTOR = { 'claude-opus-5-5': 1, 'claude-sonnet-5-5': 0.5, 'claude-haiku-5-5': 0.025 };
  const money = (n) => n >= 1 ? '$' + n.toFixed(2) : n >= 0.01 ? '$' + n.toFixed(2) : n > 0 ? '<$0.01' : '$0.00';
  async function loadSettings() {
    try { settingsData = await api('settings'); } catch (err) { settingsData = { error: err.message }; }
    if (tab === 'settings') render();
  }
  async function saveSettings(patch, msg) {
    try { settingsData = Object.assign({ }, settingsData, await api('settingsSave', patch)); showStatus(msg || 'Saved.'); render(); }
    catch (err) { showStatus(err.message, true); }
  }
  function hourSelect(value, from, to, onChange) {
    const sel = elx('select');
    for (let h = from; h <= to; h++) { const o = elx('option', '', fmtHour(h)); o.value = h; sel.append(o); }
    sel.value = String(value);
    sel.addEventListener('change', () => onChange(Number(sel.value)));
    return sel;
  }
  function settingRow(label, control, hint) {
    const row = elx('div', 'set-row');
    const l = elx('div', 'set-label'); l.append(elx('div', '', label)); if (hint) l.append(elx('div', 'muted set-hint', hint));
    row.append(l, control);
    return row;
  }
  function renderSettings(list) {
    const el = elx;
    if (settingsData === null) { empty(list, 'Loading…'); loadSettings(); return; }
    if (settingsData.error) { list.append(el('p', 'status err', settingsData.error)); return; }
    const u = settingsData.usage;
    const groupCost = {};
    u.bySource.forEach(s => { groupCost[s.group] = (groupCost[s.group] || 0) + s.cost; });

    // Usage & cost
    const c = el('section', 'card usage');
    c.append(el('h3', 'b-title', 'Usage & cost · ' + new Date(u.month + '-15').toLocaleDateString(undefined, { month: 'long', year: 'numeric' })));
    const kpis = el('div', 'kpis');
    [['This month', money(u.total)], ['Projected', money(u.projected)], ['Last month', money(u.lastMonth)]].forEach(([k, v]) => {
      const d = el('div', 'kpi'); d.append(el('div', 'kpi-v', v), el('div', 'b-title', k)); kpis.append(d);
    });
    c.append(kpis);
    // daily bars
    const max = Math.max.apply(null, u.daily.map(d => d.cost).concat([0.0001]));
    const bars = el('div', 'daybars'); bars.setAttribute('aria-label', 'Daily cost, last 30 days');
    u.daily.forEach(d => { const b = el('span', 'daybar'); b.style.height = Math.max(2, Math.round(d.cost / max * 48)) + 'px'; b.title = fmtDate(d.date) + ': ' + money(d.cost); bars.append(b); });
    c.append(bars, el('div', 'muted set-hint', 'Last 30 days · tap a bar for the day'));
    bars.addEventListener('click', (e) => { if (e.target.title) showStatus(e.target.title); });
    // by source
    c.append(el('h4', 'b-title', 'By source'));
    if (!u.bySource.length) c.append(el('p', 'muted', 'No AI usage recorded yet this month.'));
    u.bySource.forEach(s => {
      const row = el('div', 'src-row');
      const top = el('div', 'src-top');
      top.append(el('span', '', s.label), el('strong', '', money(s.cost)));
      const bar = el('div', 'src-bar'); const fill = el('span'); fill.style.width = (u.total ? Math.round(s.cost / u.total * 100) : 0) + '%'; bar.append(fill);
      const meta = el('div', 'muted set-hint', s.calls + ' request' + (s.calls === 1 ? '' : 's') + ' · ' + Math.round((s.input + s.cacheRead + s.cacheWrite) / 1000) + 'k in / ' +
        Math.round(s.output / 1000) + 'k out tokens' + (s.cacheRead ? ' · ' + Math.round(s.cacheRead / Math.max(1, s.input + s.cacheRead) * 100) + '% from cache' : ''));
      row.append(top, bar, meta); c.append(row);
    });
    const other = el('div', 'src-row');
    const ot = el('div', 'src-top'); ot.append(el('span', '', 'Weather (Open-Meteo), Google Apps Script, Gmail, Calendar, Sheets, GitHub Pages'), el('strong', '', '$0.00'));
    other.append(ot); c.append(other);
    c.append(el('p', 'muted set-hint', 'Estimates from each request\'s token counts × list prices' + (u.trackingSince ? ', tracked since ' + fmtDate(u.trackingSince) : '') +
      '. Your exact bill is on the Usage page at console.anthropic.com.'));
    list.append(c);

    // Models per feature
    const m = el('section', 'card');
    m.append(el('h3', 'b-title', 'AI model by feature'));
    m.append(el('p', 'muted set-hint', 'Best gives the most careful judgement. Balanced is very good at about half the cost. Economy is far cheaper but may miss nuance.'));
    Object.keys(settingsData.modelGroups).forEach(g => {
      const sel = el('select');
      Object.keys(MODEL_LABEL).forEach(k => { const o = el('option', '', MODEL_LABEL[k]); o.value = k; sel.append(o); });
      sel.value = settingsData.models[g];
      const spent = groupCost[g] || 0;
      const base = spent / (MODEL_FACTOR[settingsData.models[g]] || 1);
      const hint = spent ? 'This month ' + money(spent) + ' · on Balanced ≈ ' + money(base * 0.5) + ' · on Economy ≈ ' + money(base * 0.025) : 'No usage yet this month';
      sel.addEventListener('change', () => saveSettings({ models: { [g]: sel.value } }, settingsData.modelGroups[g] + ' now uses ' + MODEL_LABEL[sel.value].split(' ·')[0] + '.'));
      const rowEl = settingRow(settingsData.modelGroups[g], sel, hint); rowEl.classList.add('stack'); m.append(rowEl);
    });
    list.append(m);

    // Cost savers
    const cs = el('section', 'card');
    cs.append(el('h3', 'b-title', 'Cost savers'));
    const tog = el('input'); tog.type = 'checkbox'; tog.checked = !!settingsData.prefs.skipPromotions;
    tog.addEventListener('change', () => saveSettings({ prefs: { skipPromotions: tog.checked } }, tog.checked ? 'Promotions & Social emails will be skipped.' : 'All inbox emails will be processed.'));
    cs.append(settingRow('Skip Gmail Promotions & Social', tog, 'Wilma ignores emails Gmail files under those tabs. Forwarded emails are usually in Primary, but check nothing important lands in Promotions first.'));
    list.append(cs);

    // Schedule & notifications
    const sc = el('section', 'card');
    sc.append(el('h3', 'b-title', 'Schedule & notifications'));
    const pr = settingsData.prefs;
    sc.append(settingRow('Morning briefing', hourSelect(pr.briefingHour, 4, 11, h => saveSettings({ prefs: { briefingHour: h } }, 'Morning briefing at ' + fmtHour(h) + '.'))));
    sc.append(settingRow('Evening wind-down', hourSelect(pr.eveningHour, 15, 23, h => saveSettings({ prefs: { eveningHour: h } }, 'Evening wind-down at ' + fmtHour(h) + '.'))));
    const q = el('div', 'set-pair');
    q.append(hourSelect(pr.quietStart, 0, 23, h => saveSettings({ prefs: { quietStart: h } })), el('span', 'muted', 'to'), hourSelect(pr.quietEnd, 0, 23, h => saveSettings({ prefs: { quietEnd: h } })));
    sc.append(settingRow('Quiet hours', q, 'No "new from email" notifications during these hours.'));
    const rm = el('select'); [5, 10, 15, 20, 30, 45, 60].forEach(n => { const o = el('option', '', n + ' min before'); o.value = n; rm.append(o); }); rm.value = String(pr.reminderMinutes);
    rm.addEventListener('change', () => saveSettings({ prefs: { reminderMinutes: Number(rm.value) } }));
    sc.append(settingRow('Event reminders', rm));
    const ap = el('select'); [1.5, 2, 2.5, 3, 3.5].forEach(n => { const o = el('option', '', n + ' hours before'); o.value = n; ap.append(o); }); ap.value = String(pr.airportHours);
    ap.addEventListener('change', () => saveSettings({ prefs: { airportHours: Number(ap.value) } }));
    sc.append(settingRow('Head-to-airport alert', ap));
    sc.append(settingRow('Push notifications', button('Manage', () => $('#bellBtn').click(), 'ghost small')));
    const ts = el('select');
    [['1', 'Normal'], ['1.12', 'Large'], ['1.25', 'Extra large']].forEach(([v, l]) => { const o = el('option', '', l); o.value = v; ts.append(o); });
    ts.value = store.get('textScale') || '1';
    ts.addEventListener('change', () => { store.set('textScale', ts.value); applyTextSize(ts.value); showStatus('Text size: ' + ts.options[ts.selectedIndex].text + '.'); });
    sc.append(settingRow('Text size', ts, 'This device only.'));
    list.append(sc);

    // Status & account
    const st = el('section', 'card');
    st.append(el('h3', 'b-title', 'System status'));
    const h = settingsData.health || { ok: true, issues: [] };
    if (h.ok) st.append(el('p', '', '● All systems normal'));
    else h.issues.forEach(i => st.append(el('p', 'error', i.label + ': ' + i.message)));
    st.append(settingRow('Lock Wilma on this device', button('Lock', () => $('#logoutBtn').click(), 'ghost small'), 'You\'ll need the access code to open it again.'));
    list.append(st);
  }

  // ---------- Memory ----------
  const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const KIND_ICON = { fact: '•', birthday: '🎂', anniversary: '💍', expiry: '📄', date: '📌' };

  async function loadMemory() {
    try { memory = await api('memory'); } catch (err) { memory = { items: [], upcoming: [] }; showStatus(err.message, true); }
    if (tab === 'memory' || tab === 'home') render();
  }

  function fmtMemDate(m) {
    if (!m.date) return '';
    if (m.date.startsWith('0000')) return new Date('2000' + m.date.slice(4) + 'T12:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    return new Date(m.date + 'T12:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function renderMemory(list) {
    if (memory === null) { empty(list, 'Loading…'); loadMemory(); return; }
    const bar = mk('div', 'mem-bar');
    const search = mk('input'); search.placeholder = 'Search memory…'; search.value = memQuery; search.type = 'search';
    search.addEventListener('input', () => { memQuery = search.value; const pos = search.selectionStart; render(); const s2 = $('.mem-bar input'); if (s2) { s2.focus(); s2.setSelectionRange(pos, pos); } });
    const add = mk('button', 'primary', '+ Remember');
    add.addEventListener('click', () => { const f = $('#memForm'); f.hidden = !f.hidden; if (!f.hidden) f.elements.subject.focus(); });
    const imp = mk('button', 'ghost', 'Import');
    imp.title = 'Import birthdays from a contacts file (.vcf or .csv)';
    imp.addEventListener('click', () => $('#contactsFile').click());
    bar.append(search, imp, add); list.append(bar);

    // Add form
    const form = mk('form', 'card mem-form'); form.id = 'memForm'; form.hidden = true;
    form.innerHTML = `
      <div class="row2">
        <label>Type<select name="kind"><option value="fact">Fact / note</option><option value="birthday">Birthday</option>
          <option value="anniversary">Anniversary</option><option value="expiry">Expiry / renewal</option><option value="date">Other date</option></select></label>
        <label>Date<input name="date" type="date"></label>
      </div>
      <label>About<input name="subject" required maxlength="120" placeholder="e.g. Leo, Passport (Matt), Plumber"></label>
      <label>Detail<input name="detail" maxlength="1000" placeholder="e.g. Shoe size 5 · Joe 555-0100 · loves Lego"></label>
      <div class="sheet-actions"><span class="spacer"></span><button type="button" class="ghost mem-cancel">Cancel</button><button class="primary" type="submit">Save</button></div>`;
    form.querySelector('.mem-cancel').addEventListener('click', () => { form.reset(); form.hidden = true; });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = form.elements;
      try {
        await api('remember', { kind: f.kind.value, subject: f.subject.value, detail: f.detail.value, date: f.date.value });
        showStatus('Saved to memory.'); memory = null; render();
      } catch (err) { showStatus(err.message, true); }
    });
    list.append(form);

    const q = memQuery.trim().toLowerCase();
    const items = memory.items.filter(m => !q || (m.subject + ' ' + m.detail).toLowerCase().includes(q));

    if (!q && memory.upcoming.length) {
      const card = mk('section', 'card mem-upcoming');
      card.append(mk('h3', 'b-title', 'Coming up'));
      memory.upcoming.slice(0, 8).forEach(u => {
        const row = mk('div', 'ev');
        row.append(mk('div', 'ev-time', u.inDays === 0 ? 'Today' : u.inDays === 1 ? 'Tomorrow' : 'In ' + u.inDays + 'd'));
        const body = mk('div');
        body.append(mk('div', '', (KIND_ICON[u.kind] || '') + ' ' + u.subject + (u.kind === 'birthday' ? '\'s birthday' : u.kind === 'anniversary' ? ' anniversary' : u.kind === 'expiry' ? ' expires' : '')));
        const sub = [fmtDate(u.when), u.turning ? 'turning ' + u.turning : '', u.detail].filter(Boolean).join(' · ');
        body.append(mk('div', 'muted', sub));
        row.append(body); card.append(row);
      });
      list.append(card);
    }

    if (!items.length) {
      empty(list, q ? 'Nothing matches.' : 'Nothing saved yet. Tell Wilma "remember Leo\'s shoe size is 5" or tap + Remember.');
      return;
    }
    const bySubject = {};
    items.forEach(m => (bySubject[m.subject] = bySubject[m.subject] || []).push(m));
    Object.keys(bySubject).sort((a, b) => a.localeCompare(b)).forEach(subject => {
      const card = mk('section', 'card mem-card');
      card.append(mk('h3', 'mem-subject', subject));
      bySubject[subject].forEach(m => {
        const row = mk('div', 'mem-row');
        const text = mk('div', 'mem-text');
        text.append(mk('span', 'mem-icon', KIND_ICON[m.kind] || '•'));
        const label = m.kind === 'fact' ? m.detail : [m.kind === 'birthday' ? 'Birthday' : m.kind === 'anniversary' ? 'Anniversary' : m.kind === 'expiry' ? 'Expires' : 'Date', fmtMemDate(m), m.detail].filter(Boolean).join(' · ');
        text.append(document.createTextNode(label));
        const del = mk('button', 'chip-x', '×'); del.title = 'Forget this'; del.setAttribute('aria-label', 'Forget this');
        del.addEventListener('click', async () => {
          if (!confirm('Forget this?')) return;
          try { await api('forget', { id: m.id }); memory.items = memory.items.filter(x => x.id !== m.id); render(); showStatus('Forgotten.'); }
          catch (err) { showStatus(err.message, true); }
        });
        row.append(text, del); card.append(row);
      });
      list.append(card);
    });
  }

  // ---------- Contacts import (birthdays & anniversaries) ----------
  // Parsed entirely on the phone: only names and dates are sent to Wilma.
  function vcardDate(v) {
    v = String(v || '').trim().replace(/T.*$/, '');
    let m;
    if ((m = v.match(/^--(\d{2})-?(\d{2})$/))) return '--' + m[1] + '-' + m[2];
    if ((m = v.match(/^(\d{4})-?(\d{2})-?(\d{2})$/))) return m[1] === '1604' ? '--' + m[2] + '-' + m[3] : m[1] + '-' + m[2] + '-' + m[3]; // 1604 = "no year" on Apple
    if ((m = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/))) return m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0'); // US M/D/YYYY
    return '';
  }
  function parseVcf(text) {
    const lines = text.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '').split('\n');   // unfold continuation lines
    const out = []; let cur = null;
    for (const line of lines) {
      const u = line.toUpperCase();
      if (u.startsWith('BEGIN:VCARD')) { cur = {}; continue; }
      if (u.startsWith('END:VCARD')) { if (cur) out.push(cur); cur = null; continue; }
      if (!cur) continue;
      const idx = line.indexOf(':'); if (idx < 0) continue;
      const key = line.slice(0, idx).split(';')[0].replace(/^item\d+\./i, '').toUpperCase();
      const val = line.slice(idx + 1).replace(/\\,/g, ',').replace(/\\;/g, ';').trim();
      if (key === 'FN') cur.name = val;
      else if (key === 'N' && !cur.nName) { const p = val.split(';'); cur.nName = [p[1], p[2], p[0]].filter(Boolean).join(' ').trim(); }
      else if (key === 'BDAY') cur.bday = vcardDate(val);
      else if (key === 'ANNIVERSARY' || key === 'X-ANNIVERSARY' || key === 'X-MS-ANNIVERSARY') cur.anniv = vcardDate(val);
    }
    return out.map(c => ({ name: (c.name || c.nName || '').trim(), bday: c.bday, anniv: c.anniv }));
  }
  function parseCsv(text) {
    const rows = []; let row = [], field = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) { if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (ch === '"') q = false; else field += ch; }
      else if (ch === '"') q = true;
      else if (ch === ',') { row.push(field); field = ''; }
      else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(field); rows.push(row); row = []; field = ''; }
      else field += ch;
    }
    if (field || row.length) { row.push(field); rows.push(row); }
    const head = (rows.shift() || []).map(h => h.trim().toLowerCase());
    const col = (...names) => head.findIndex(h => names.includes(h));
    const iName = col('name', 'display name', 'full name'), iFirst = col('first name', 'given name'), iLast = col('last name', 'family name');
    const iB = col('birthday'), iA = col('anniversary');
    return rows.filter(r => r.some(Boolean)).map(r => ({
      name: (iName >= 0 && r[iName]) ? r[iName].trim() : [r[iFirst], r[iLast]].filter(Boolean).join(' ').trim(),
      bday: iB >= 0 ? vcardDate(r[iB]) : '', anniv: iA >= 0 ? vcardDate(r[iA]) : ''
    }));
  }

  let importItems = [];
  const idlg = $('#importDialog');
  $('#contactsFile').addEventListener('change', async (e) => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const contacts = /BEGIN:VCARD/i.test(text) ? parseVcf(text) : parseCsv(text);
      if (memory === null) memory = await api('memory');
      const have = new Set(memory.items.map(m => m.kind + '|' + String(m.subject).toLowerCase()));
      importItems = [];
      contacts.forEach(c => {
        if (!c.name) return;
        if (c.bday) importItems.push({ kind: 'birthday', subject: c.name, date: c.bday, exists: have.has('birthday|' + c.name.toLowerCase()) });
        if (c.anniv) importItems.push({ kind: 'anniversary', subject: c.name, date: c.anniv, exists: have.has('anniversary|' + c.name.toLowerCase()) });
      });
      importItems.sort((a, b) => a.subject.localeCompare(b.subject));
      const fresh = importItems.filter(i => !i.exists).length;
      $('#importSummary').textContent = contacts.length + ' contacts read · ' + importItems.length + ' dates found' +
        (importItems.length - fresh ? ' · ' + (importItems.length - fresh) + ' already saved' : '') + '. Only names and dates are sent to Wilma.';
      const listEl = $('#importList'); listEl.replaceChildren();
      if (!importItems.length) listEl.append(mk('p', 'muted', 'No birthdays or anniversaries were found in that file. Check that your contacts have birthdays filled in.'));
      importItems.forEach((it, i) => {
        const lab = mk('label', 'check import-item' + (it.exists ? ' done' : ''));
        const cb = mk('input'); cb.type = 'checkbox'; cb.checked = !it.exists; cb.disabled = it.exists; cb.dataset.i = i;
        const md = it.date.startsWith('--') ? it.date.slice(2) : it.date.slice(5);
        const label = new Date('2000-' + md + 'T12:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) +
          (it.date.startsWith('--') ? '' : ' ' + it.date.slice(0, 4));
        lab.append(cb, document.createTextNode((it.kind === 'birthday' ? '🎂 ' : '💍 ') + it.subject + ' — ' + label + (it.exists ? ' (saved)' : '')));
        listEl.append(lab);
      });
      $('#importGo').disabled = !fresh;
      $('#importError').hidden = true;
      if (idlg.showModal) idlg.showModal(); else idlg.setAttribute('open', '');
    } catch (err) { showStatus('Could not read that file: ' + err.message, true); }
  });
  $('#importAll').addEventListener('click', () => $('#importList').querySelectorAll('input:not(:disabled)').forEach(c => { c.checked = true; }));
  $('#importNone').addEventListener('click', () => $('#importList').querySelectorAll('input:not(:disabled)').forEach(c => { c.checked = false; }));
  $('#importGo').addEventListener('click', async () => {
    const chosen = Array.from($('#importList').querySelectorAll('input:checked:not(:disabled)')).map(c => importItems[Number(c.dataset.i)]);
    if (!chosen.length) { $('#importError').textContent = 'Nothing selected.'; $('#importError').hidden = false; return; }
    const btn = $('#importGo'); btn.disabled = true; btn.textContent = 'Importing…';
    try {
      const r = await api('rememberBatch', { items: chosen.map(c => ({ kind: c.kind, subject: c.subject, date: c.date.startsWith('--') ? c.date.slice(2) : c.date })) });
      if (idlg.close) idlg.close(); else idlg.removeAttribute('open');
      memory = null; render();
      showStatus('Imported ' + r.added + ' date' + (r.added === 1 ? '' : 's') + (r.skipped ? ' (' + r.skipped + ' skipped)' : '') + '.');
    } catch (err) { $('#importError').textContent = err.message; $('#importError').hidden = false; }
    btn.disabled = false; btn.textContent = 'Import';
  });

  // ---------- Trips ----------
  const SEG_ICON = { flight: '✈️', hotel: '🏨', car: '🚗', train: '🚆', other: '📍' };

  async function loadTrips() {
    try { trips = (await api('trips')).trips; } catch (err) { trips = []; showStatus(err.message, true); }
    if (tab === 'trips' || tab === 'home') render();
  }

  function fmtTime(hm) {
    if (!hm) return '';
    const [h, m] = hm.split(':').map(Number);
    return new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  function renderTrips(list) {
    if (trips === null) { empty(list, 'Loading…'); loadTrips(); return; }
    const upcoming = trips.filter(t => (t.endDate || t.startDate) >= today);
    const past = trips.filter(t => (t.endDate || t.startDate) < today).reverse();
    if (!upcoming.length) {
      empty(list, 'No upcoming trips. Forward flight, hotel or rental confirmations to Wilma, or tell her "add my flight UA 123 on Jan 5 at 8am".');
    }
    upcoming.forEach(t => list.append(tripCard(t)));
    if (past.length) {
      const d = mk('details', 'past-trips');
      d.append(mk('summary', 'group-title', 'Past trips (' + past.length + ')'));
      past.forEach(t => d.append(tripCard(t, true)));
      list.append(d);
    }
  }

  function tripCard(t, isPast) {
    const card = mk('section', 'card trip');
    const head = mk('div', 'trip-head');
    const title = mk('div');
    title.append(mk('h3', 'trip-name', t.name));
    const days = daysBetween(today, t.startDate);
    const range = fmtDate(t.startDate) + (t.endDate && t.endDate !== t.startDate ? ' – ' + fmtDate(t.endDate) : '');
    title.append(mk('p', 'b-time', range + (isPast ? '' : days > 0 ? ' · in ' + days + ' day' + (days === 1 ? '' : 's') : ' · underway')));
    const tools = mk('div', 'trip-tools');
    tools.append(button('Rename', async () => {
      const name = prompt('Trip name', t.name);
      if (!name) return;
      try { await api('tripRename', { id: t.id, name }); t.name = name; render(); } catch (err) { showStatus(err.message, true); }
    }, 'ghost small'));
    tools.append(button('Delete', async () => {
      if (!confirm('Delete "' + t.name + '" and its bookings from Wilma? (Calendar entries stay.)')) return;
      try { await api('tripDelete', { id: t.id }); trips = trips.filter(x => x.id !== t.id); render(); showStatus('Trip deleted.'); } catch (err) { showStatus(err.message, true); }
    }, 'ghost small'));
    head.append(title, tools); card.append(head);
    if (!isPast) {
      const pw = mk('label', 'trip-purpose');
      pw.append(document.createTextNode('Purpose '));
      const sel = mk('select'); sel.innerHTML = '<option value="personal">🏠 Personal</option><option value="work">💼 Work</option><option value="mixed">Mixed</option>';
      sel.value = t.purpose || 'personal';
      sel.addEventListener('change', async () => {
        try {
          await api('tripPurpose', { id: t.id, purpose: sel.value }); t.purpose = sel.value;
          showStatus(t.packing ? 'Saved. Tap Regenerate on the packing list to apply it.' : 'Saved.');
        } catch (err) { showStatus(err.message, true); }
      });
      pw.append(sel); card.append(pw);
    }

    // Bookings
    t.segments.forEach(sg => {
      const row = mk('div', 'seg');
      row.append(mk('div', 'seg-icon', SEG_ICON[sg.type] || '📍'));
      const body = mk('div', 'seg-body');
      body.append(mk('div', 'seg-title', sg.title));
      const when = [fmtDate(sg.startDate) + (sg.startTime ? ' ' + fmtTime(sg.startTime) : ''),
        sg.endDate || sg.endTime ? '→ ' + (sg.endDate && sg.endDate !== sg.startDate ? fmtDate(sg.endDate) + ' ' : '') + fmtTime(sg.endTime) : ''].filter(Boolean).join(' ');
      body.append(mk('div', 'muted', when));
      if (sg.confirmation) {
        const c = mk('button', 'conf', 'Conf ' + sg.confirmation + ' ⧉'); c.type = 'button'; c.title = 'Copy confirmation number';
        c.addEventListener('click', async () => {
          try { await navigator.clipboard.writeText(sg.confirmation); showStatus('Copied ' + sg.confirmation + '.'); } catch (e) { showStatus(sg.confirmation); }
        });
        body.append(c);
      }
      if (sg.address) {
        const a = mk('a', 'addr', sg.address); a.href = 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(sg.address); a.target = '_blank'; a.rel = 'noopener';
        body.append(a);
      }
      if (sg.details) body.append(mk('div', 'muted seg-details', sg.details));
      const del = mk('button', 'chip-x', '×'); del.title = 'Remove booking'; del.setAttribute('aria-label', 'Remove booking');
      del.addEventListener('click', async () => {
        if (!confirm('Remove this booking from the trip?')) return;
        try { await api('segmentDelete', { id: sg.id }); trips = null; render(); } catch (err) { showStatus(err.message, true); }
      });
      row.append(body, del); card.append(row);
    });

    // Packing list
    if (!isPast) {
      const pk = mk('div', 'packing');
      const p = t.packing;
      const head2 = mk('div', 'briefing-head');
      const total = p ? p.sections.reduce((n, s) => n + s.items.length, 0) : 0;
      const done = p ? p.sections.reduce((n, s) => n + s.items.filter(i => i.done).length, 0) : 0;
      head2.append(mk('h4', 'b-title', p ? 'Packing · ' + done + '/' + total : 'Packing list'));
      head2.append(button(p ? 'Regenerate' : 'Create list', async () => {
        if (p && !confirm('Replace the packing list (ticks will be cleared)?')) return;
        showStatus('Wilma is building your packing list…');
        try { t.packing = (await api('packing', { id: t.id })).packing; render(); showStatus('Packing list ready.'); } catch (err) { showStatus(err.message, true); }
      }, 'ghost small'));
      pk.append(head2);
      if (!p) pk.append(mk('p', 'muted', 'Wilma creates this automatically a week before the trip.'));
      else {
        if (p.weatherNote) pk.append(mk('p', 'muted weather', '☁ ' + p.weatherNote + (p.forecast ? ' (forecast)' : ' (typical for the season)')));
        p.sections.forEach((sec, si) => {
          pk.append(mk('div', 'pack-sec', sec.name));
          sec.items.forEach((it, ii) => {
            const lab = mk('label', 'check pack-item' + (it.done ? ' done' : ''));
            const cb = mk('input'); cb.type = 'checkbox'; cb.checked = !!it.done;
            cb.addEventListener('change', async () => {
              it.done = cb.checked; lab.classList.toggle('done', cb.checked);
              try { await api('packingToggle', { id: t.id, section: si, index: ii, done: cb.checked }); render(); }
              catch (err) { showStatus(err.message, true); }
            });
            lab.append(cb, document.createTextNode(it.text));
            pk.append(lab);
          });
        });
      }
      card.append(pk);
    }
    return card;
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
      const ev = editing;
      await api('deleteEvent', { id: ev.id, start: ev.start });
      closeEvent();
      showUndo('Event deleted.', async () => {
        await api('addEvent', { title: ev.title, date: ev.date, allDay: ev.allDay, startTime: ev.startHM, endTime: ev.endHM,
          location: ev.location || '', notes: ev.notes || '' });
        events = null; loadEvents();
      });
      events = null; loadEvents();
    } catch (err) { $('#eventError').textContent = err.message; $('#eventError').hidden = false; }
  });

  // ---------- Events ----------
  // Navigation: each section has its own #hash so the phone's back gesture returns home
  function go(view) {
    if (view === 'home') { if (location.hash) history.back(); return; }
    location.hash = view;
  }
  function syncFromHash() {
    const h = location.hash.replace('#', '');
    tab = VIEWS[h] ? h : 'home';
    $('#status').hidden = true;
    render();
    window.scrollTo(0, 0);
  }
  window.addEventListener('hashchange', syncFromHash);
  $('#homeBtn').addEventListener('click', () => {
    if (history.length > 1 && location.hash) history.back();
    else { history.replaceState(null, '', location.pathname); syncFromHash(); }
  });
  $('#refreshBtn').addEventListener('click', () => {
    if (tab === 'settings') { settingsData = null; render(); return; }
    loadHome();
  });
  $('#settingsBtn').addEventListener('click', () => go('settings'));

  // ---------- Manual add ----------
  $('#moreBtn').addEventListener('click', () => {
    const form = $('#manualAdd');
    form.hidden = !form.hidden;
    $('#moreBtn').setAttribute('aria-expanded', String(!form.hidden));
    if (!form.hidden) setTimeout(() => form.elements.title.focus(), 50);
  });
  $('#manualCancel').addEventListener('click', () => { $('#manualAdd').reset(); $('#manualAdd').hidden = true; manualSource = ''; });

  $('#manualAdd').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const f = form.elements;
    try {
      const data = await api('add', {
        title: f.title.value, details: f.details.value, due: f.due.value,
        category: f.category.value, priority: f.priority.value, waitingOn: f.waitingOn.value,
        repeat: f.repeat.value, focus: f.focus.checked, needsDecision: f.needsDecision.checked, source: manualSource || undefined
      });
      if (manualSource) { manualSource = ''; maint = null; }
      tasks.push(data.task);
      form.reset(); form.hidden = true;
      render(); showStatus('Added.');
    } catch (err) { showStatus(err.message, true); }
  });

  // ---------- Ask Wilma ----------
  const askForm = $('#askForm');
  const askInput = askForm.elements.message;

  function renderReply(busy) {
    const box = $('#askReply');
    box.replaceChildren();
    const last = chat.slice(-2);
    if (!last.length && !busy) { box.hidden = true; return; }
    box.hidden = false;
    last.forEach(m => {
      const p = document.createElement('p');
      p.className = m.role === 'user' ? 'you' : 'wilma';
      p.textContent = m.text;
      box.append(p);
    });
    if (busy) {
      const p = document.createElement('p'); p.className = 'wilma thinking';
      p.textContent = 'Working on it';
      box.append(p);
    }
    const close = document.createElement('button');
    close.type = 'button'; close.className = 'ghost small reply-close'; close.textContent = 'Clear';
    close.addEventListener('click', () => { chat = []; renderReply(false); });
    if (!busy) box.append(close);
  }

  function renderAttachments() {
    const box = $('#askAttach');
    box.replaceChildren();
    box.hidden = !attachments.length;
    attachments.forEach((a, i) => {
      const chip = document.createElement('span'); chip.className = 'badge attach-chip';
      chip.textContent = (a.kind === 'pdf' ? '📄 ' : '🖼 ') + (a.name || 'attachment');
      const x = document.createElement('button'); x.type = 'button'; x.className = 'chip-x'; x.textContent = '×';
      x.setAttribute('aria-label', 'Remove attachment');
      x.addEventListener('click', () => { attachments.splice(i, 1); renderAttachments(); });
      chip.append(x); box.append(chip);
    });
  }

  async function askWilma(message) {
    if (!message && !attachments.length) return;
    const history = chat.slice(-8);
    const sending = attachments;
    chat.push({ role: 'user', text: message || ('Shared ' + sending.map(a => a.name).join(', ')) });
    attachments = []; renderAttachments();
    askInput.value = ''; askInput.disabled = true;
    renderReply(true);
    try {
      const data = await api('ask', { message, history, attachments: sending });
      chat.push({ role: 'assistant', text: data.reply });
      if (data.changed) { events = null; memory = null; trips = null; maint = null; load(); if (tab === 'calendar' || tab === 'today') loadEvents(); }
    } catch (err) {
      chat.push({ role: 'assistant', text: '⚠ ' + err.message });
      attachments = sending; renderAttachments();
    }
    askInput.disabled = false;
    renderReply(false);
  }

  askForm.addEventListener('submit', (e) => { e.preventDefault(); askWilma(askInput.value.trim()); });

  // Voice input (Chrome on Android supports this; hidden where unavailable)
  const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (Speech) {
    const mic = $('#micBtn');
    mic.hidden = false;
    let rec = null;
    mic.addEventListener('click', () => {
      if (rec) { rec.stop(); return; }
      rec = new Speech();
      rec.lang = navigator.language || 'en-US';
      rec.interimResults = true;
      mic.classList.add('listening');
      rec.onresult = (ev) => {
        const text = Array.from(ev.results).map(r => r[0].transcript).join('');
        askInput.value = text;
        if (ev.results[ev.results.length - 1].isFinal) askWilma(text.trim());
      };
      rec.onerror = (ev) => { if (ev.error !== 'no-speech' && ev.error !== 'aborted') showStatus('Microphone: ' + ev.error, true); };
      rec.onend = () => { mic.classList.remove('listening'); rec = null; };
      rec.start();
    });
  }

  // ---------- Shared content ("Share to Wilma" from other apps) ----------
  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(',')[1]);
      r.onerror = reject;
      r.readAsDataURL(blob);
    });
  }
  async function shrinkImage(blob) {
    // Keep uploads small: max 1600px, JPEG
    try {
      const bmp = await createImageBitmap(blob);
      const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas');
      c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      return await new Promise(res => c.toBlob(res, 'image/jpeg', 0.85));
    } catch (e) { return blob; }
  }
  async function toAttachment(file) {
    if (file.type === 'application/pdf') {
      if (file.size > 8 * 1024 * 1024) throw new Error('PDF is larger than 8 MB');
      return { kind: 'pdf', mediaType: 'application/pdf', name: file.name || 'document.pdf', data: await blobToBase64(file) };
    }
    if (!/^image\//.test(file.type)) throw new Error('Only images and PDFs can be shared');
    const small = await shrinkImage(file);
    return { kind: 'image', mediaType: small.type || 'image/jpeg', name: file.name || 'image', data: await blobToBase64(small) };
  }
  async function loadShared() {
    try {
      const cache = await caches.open('wilma-share');
      const metaRes = await cache.match('shared/meta');
      if (!metaRes) return;
      const meta = await metaRes.json();
      for (let i = 0; i < (meta.files || 0); i++) {
        const res = await cache.match('shared/file-' + i);
        if (!res) continue;
        const blob = await res.blob();
        try {
          attachments.push(await toAttachment(new File([blob], res.headers.get('X-Name') || 'shared', { type: blob.type })));
        } catch (e) { showStatus(e.message, true); }
      }
      await caches.delete('wilma-share');
      const text = [meta.title, meta.text, meta.url].filter(Boolean).join(' — ');
      askInput.value = text;
      renderAttachments();
      showStatus('Shared with Wilma. Add a note if you like, then send.');
      askInput.focus();
    } catch (e) { showStatus('Could not read the shared item.', true); }
  }

  // ---------- Health status light ----------
  function renderHealth() {
    const dot = $('#healthDot');
    dot.classList.toggle('issue', !health.ok);
    dot.textContent = health.ok ? '● online' : '● attention';
    dot.title = health.ok ? 'All systems normal' : health.issues.map(i => i.label + ': ' + i.message).join('\n');
  }
  $('#healthDot').addEventListener('click', () => {
    if (health.ok) showStatus('All systems normal.');
    else showStatus(health.issues.map(i => i.label + ': ' + i.message).join(' · '), true);
  });

  // ---------- Push notifications ----------
  const ndlg = $('#notifyDialog');
  const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

  function b64ToBytes(b64) {
    const pad = '='.repeat((4 - b64.length % 4) % 4);
    const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(raw, c => c.charCodeAt(0));
  }
  async function currentSubscription() {
    if (!pushSupported) return null;
    const reg = await navigator.serviceWorker.ready;
    return reg.pushManager.getSubscription();
  }
  async function savePushConfig(token) {
    const cache = await caches.open('wilma-push');
    await cache.put('push-config', new Response(JSON.stringify({ apiUrl: cfg.apiUrl, token })));
  }
  async function refreshNotifyDialog() {
    const err = $('#notifyError'); err.hidden = true;
    const state = $('#notifyState');
    const sub = await currentSubscription().catch(() => null);
    const on = !!sub && Notification.permission === 'granted';
    $('#notifyOn').hidden = on;
    $('#notifyOff').hidden = !on;
    $('#notifyTest').hidden = !on;
    $('#bellBtn').classList.toggle('on', on);
    if (!pushSupported) {
      state.textContent = 'This browser does not support notifications. Install Wilma as an app (Chrome on Android, or Add to Home Screen on iPhone) and open it from the icon.';
      $('#notifyOn').hidden = true;
    } else if (Notification.permission === 'denied') {
      state.textContent = 'Notifications are blocked for Wilma. Allow them in your phone\'s settings (Apps → Wilma → Notifications), then try again.';
    } else {
      state.textContent = on ? 'Notifications are ON for this device.' : 'Notifications are off for this device.';
    }
  }
  $('#bellBtn').addEventListener('click', async () => {
    await refreshNotifyDialog();
    if (ndlg.showModal) ndlg.showModal(); else ndlg.setAttribute('open', '');
  });
  $('#notifyOn').addEventListener('click', async () => {
    const err = $('#notifyError'); err.hidden = true;
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') throw new Error('Permission was not granted.');
      const reg = await navigator.serviceWorker.ready;
      const { publicKey } = await api('pushKey');
      let sub = await reg.pushManager.getSubscription();
      if (sub) await sub.unsubscribe();
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) });
      const device = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || 'device';
      const { token } = await api('pushSubscribe', { endpoint: sub.endpoint, device });
      await savePushConfig(token);
      store.set('pushOn', '1');
      await refreshNotifyDialog();
      showStatus('Notifications on.');
    } catch (e) { err.textContent = e.message; err.hidden = false; }
  });
  $('#notifyOff').addEventListener('click', async () => {
    try {
      const sub = await currentSubscription();
      if (sub) { await api('pushUnsubscribe', { endpoint: sub.endpoint }); await sub.unsubscribe(); }
      store.del('pushOn');
      await refreshNotifyDialog();
      showStatus('Notifications off.');
    } catch (e) { $('#notifyError').textContent = e.message; $('#notifyError').hidden = false; }
  });
  $('#notifyTest').addEventListener('click', async () => {
    try {
      const r = await api('pushTest');
      showStatus(r.sent ? 'Test sent. It should arrive in a few seconds.' : 'No devices received it. Try turning notifications off and on.', !r.sent);
    } catch (e) { $('#notifyError').textContent = e.message; $('#notifyError').hidden = false; }
  });

  function greeting() {
    const h = new Date().getHours();
    const part = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
    return cfg.userName ? `${part}, ${cfg.userName}` : part;
  }

  // ---------- Home data: one request, shown instantly from the last copy ----------
  function applyHome(h) {
    if (!h) return;
    tasks = h.tasks || tasks; today = h.today || today;
    if (h.health) { health = h.health; renderHealth(); }
    briefing = h.briefing || null;
    events = h.events || events;
    if (h.weather) weather = h.weather;
    if (h.evening) evening = h.evening;
    if (h.maintenance) maint = h.maintenance;
    if (h.memory) memory = h.memory;
    if (h.trips) trips = h.trips;
    if (h.wardrobe) wardrobe = h.wardrobe;
  }
  async function loadHome() {
    $('#refreshBtn').classList.add('spin');
    try {
      const h = await api('home');
      applyHome(h);
      try { localStorage.setItem('wilma.home', JSON.stringify(h)); } catch (e) { /* storage full or unavailable */ }
      render();
    } catch (err) {
      if (/access code/i.test(err.message)) return showLogin(err.message);
      showStatus(err.message, true);
    }
    $('#refreshBtn').classList.remove('spin');
  }

  function start() {
    $('#login').hidden = true;
    $('#app').hidden = false;
    $('#greeting').textContent = greeting();
    try { const cached = JSON.parse(localStorage.getItem('wilma.home') || 'null'); if (cached && cached.today === localDate(new Date())) { applyHome(cached); render(); } } catch (e) { /* no cache */ }
    const params = new URLSearchParams(location.search);
    const deepLink = params.get('tab');
    if (params.get('health')) setTimeout(() => $('#healthDot').click(), 1500);
    if (params.get('shared')) loadShared();
    if (params.get('ask')) setTimeout(() => { askInput.focus(); askInput.scrollIntoView({ block: 'center' }); }, 300);
    if (location.search) history.replaceState(null, '', location.pathname + location.hash);
    if (deepLink && VIEWS[deepLink] && deepLink !== 'home') {
      // land on home first, then the section, so "back" returns home
      if (location.hash) history.replaceState(null, '', location.pathname);
      location.hash = deepLink;
    } else if (location.hash) syncFromHash();
    if (pushSupported) currentSubscription().then(sub => $('#bellBtn').classList.toggle('on', !!sub)).catch(() => {});
    $('#dateline').textContent = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }) + '';
    loadHome();
  }

  setInterval(() => { if (!document.hidden && code) load(); }, 120000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && code) loadHome(); });

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }

  if (code) start(); else showLogin();
})();
