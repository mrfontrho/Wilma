(() => {
  const cfg = window.WILMA_CONFIG || {};
  const $ = (s, el = document) => el.querySelector(s);
  const store = {
    get(k) { try { return localStorage.getItem('wilma.' + k) || ''; } catch { return ''; } },
    set(k, v) { try { localStorage.setItem('wilma.' + k, v); } catch { /* private mode */ } },
    del(k) { try { localStorage.removeItem('wilma.' + k); } catch { /* ignore */ } }
  };

  let user = store.get('user');
  let code = store.get('code');
  let tab = store.get('tab') || 'open';
  let tasks = [];
  let events = null;
  let today = new Date().toISOString().slice(0, 10);

  // ---------- API ----------
  async function api(action, params = {}) {
    if (!cfg.apiUrl || cfg.apiUrl.includes('PASTE_YOUR_DEPLOYMENT_ID')) {
      throw new Error('Wilma isn\'t connected yet: the Apps Script Web app URL still needs to be added to docs/config.js.');
    }
    // text/plain avoids a CORS preflight, which Apps Script does not support
    const res = await fetch(cfg.apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action, code, user, ...params })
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
    $('#loginName').value = user;
    $('#loginError').hidden = !err;
    $('#loginError').textContent = err || '';
  }

  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    user = $('#loginName').value.trim();
    code = $('#loginCode').value.trim();
    try {
      await api('list');
      store.set('user', user); store.set('code', code);
      start();
    } catch (err) { showLogin(err.message); }
  });

  $('#logoutBtn').addEventListener('click', () => {
    store.del('code'); code = ''; showLogin();
  });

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

  async function loadEvents() {
    try {
      events = (await api('events', { days: 14 })).events;
      if (tab === 'calendar') render();
    } catch (err) { showStatus(err.message, true); }
  }

  async function act(action, id, extra = {}) {
    try {
      const data = await api(action, { id, ...extra });
      if (action === 'delete') tasks = tasks.filter(t => t.id !== id);
      else {
        const i = tasks.findIndex(t => t.id === id);
        if (i >= 0) tasks[i] = data.task;
      }
      render();
      showStatus({ claim: 'Claimed — it\'s yours.', complete: 'Nice! Marked done.', unclaim: 'Released.', reopen: 'Reopened.', delete: 'Deleted.' }[action] || 'Saved.');
    } catch (err) {
      showStatus(err.message, true);
      load();
    }
  }

  // ---------- Rendering ----------
  const daysBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / 864e5);
  const fmtDate = (d) => new Date(d + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  const sortTasks = (a, b) =>
    (b.needsDecision - a.needsDecision) ||
    ((a.due || '9999') < (b.due || '9999') ? -1 : (a.due || '9999') > (b.due || '9999') ? 1 : 0) ||
    ({ high: 0, normal: 1, low: 2 }[a.priority] - { high: 0, normal: 1, low: 2 }[b.priority]);

  function badge(text, cls) {
    const s = document.createElement('span');
    s.className = 'badge ' + (cls || '');
    s.textContent = text;
    return s;
  }
  function button(text, onClick, cls) {
    const b = document.createElement('button');
    b.textContent = text;
    if (cls) b.className = cls;
    b.addEventListener('click', async () => { b.disabled = true; await onClick(); b.disabled = false; });
    return b;
  }

  function taskEl(t) {
    const el = $('#taskTpl').content.firstElementChild.cloneNode(true);
    if (t.status === 'done') el.classList.add('done');
    const badges = $('.badges', el);
    if (t.needsDecision && t.status !== 'done') badges.append(badge('Decision needed', 'decision'));
    if (t.due && t.status !== 'done') {
      const d = daysBetween(today, t.due);
      if (d < 0) badges.append(badge('Overdue · ' + fmtDate(t.due), 'overdue'));
      else if (d <= 3) badges.append(badge((d === 0 ? 'Today' : d === 1 ? 'Tomorrow' : 'Due ' + fmtDate(t.due)), 'soon'));
      else badges.append(badge('Due ' + fmtDate(t.due)));
    }
    if (t.priority === 'high' && t.status !== 'done') badges.append(badge('High', 'high'));
    badges.append(badge(t.category));
    if (t.owner && t.status === 'claimed') badges.append(badge(t.owner === user ? 'You' : t.owner, 'owner'));

    $('.t-title', el).textContent = t.title;
    $('.t-details', el).textContent = t.details || '';
    const meta = $('.t-meta', el);
    meta.textContent = t.status === 'done'
      ? `Done by ${t.completedBy || '?'}${t.completedAt ? ' · ' + new Date(t.completedAt).toLocaleDateString() : ''}`
      : (t.source || '');
    if (t.sourceRef && /^https:\/\/mail\.google\.com\//.test(t.sourceRef)) {
      const a = document.createElement('a');
      a.href = t.sourceRef; a.target = '_blank'; a.rel = 'noopener'; a.textContent = ' · open email';
      meta.append(a);
    }

    const actions = $('.task-actions', el);
    if (t.status === 'open') {
      actions.append(button('I\'ll do it', () => act('claim', t.id), 'primary'));
      actions.append(button('Done', () => act('complete', t.id)));
    } else if (t.status === 'claimed') {
      if (t.owner === user) {
        actions.append(button('Done', () => act('complete', t.id), 'primary'));
        actions.append(button('Release', () => act('unclaim', t.id)));
      } else {
        actions.append(button('Done', () => act('complete', t.id)));
        actions.append(button('Take over', () => {
          if (confirm(`${t.owner} claimed this. Take it over?`)) return act('claim', t.id, { force: true });
        }));
      }
    } else {
      actions.append(button('Reopen', () => act('reopen', t.id)));
    }
    actions.append(button('✕', () => { if (confirm('Delete this task?')) return act('delete', t.id); }, 'ghost'));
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

  function render() {
    const list = $('#list');
    list.replaceChildren();
    const open = tasks.filter(t => t.status === 'open').sort(sortTasks);
    const claimed = tasks.filter(t => t.status === 'claimed').sort(sortTasks);
    const mine = claimed.filter(t => t.owner === user);
    $('#cOpen').textContent = open.length || '';
    $('#cMine').textContent = mine.length || '';
    $('#cClaimed').textContent = claimed.length || '';
    document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
    $('#addBox').hidden = tab === 'calendar' || tab === 'done';

    if (tab === 'open') {
      if (!open.length) return empty(list, 'Nothing unclaimed. 🎉');
      group('Decisions needed', open.filter(t => t.needsDecision), list);
      const rest = open.filter(t => !t.needsDecision);
      group('This week', rest.filter(t => t.due && daysBetween(today, t.due) <= 7), list);
      group('Later', rest.filter(t => t.due && daysBetween(today, t.due) > 7), list);
      group('No due date', rest.filter(t => !t.due), list);
    } else if (tab === 'mine') {
      if (!mine.length) return empty(list, 'You haven\'t claimed anything yet.');
      group('My tasks', mine, list);
    } else if (tab === 'claimed') {
      if (!claimed.length) return empty(list, 'No one has claimed anything yet.');
      const byOwner = {};
      claimed.forEach(t => (byOwner[t.owner] = byOwner[t.owner] || []).push(t));
      Object.keys(byOwner).sort().forEach(o => group(o === user ? 'You' : o, byOwner[o], list));
    } else if (tab === 'done') {
      const done = tasks.filter(t => t.status === 'done')
        .sort((a, b) => (b.completedAt || '').localeCompare(a.completedAt || '')).slice(0, 50);
      if (!done.length) return empty(list, 'Nothing completed yet.');
      group('Recently completed', done, list);
    } else if (tab === 'calendar') {
      renderCalendar(list);
    }
  }

  function renderCalendar(list) {
    if (!events) { empty(list, 'Loading calendar…'); loadEvents(); return; }
    if (!events.length) return empty(list, 'Nothing on the calendar for the next two weeks.');
    const byDay = {};
    events.forEach(e => (byDay[e.date] = byDay[e.date] || []).push(e));
    Object.keys(byDay).sort().forEach(d => {
      const card = document.createElement('div');
      card.className = 'card day';
      const h = document.createElement('h3');
      h.textContent = d === today ? 'Today · ' + fmtDate(d) : fmtDate(d);
      card.append(h);
      byDay[d].forEach(e => {
        const row = document.createElement('div'); row.className = 'ev';
        const time = document.createElement('div'); time.className = 'ev-time'; time.textContent = e.allDay ? 'All day' : e.time;
        const body = document.createElement('div');
        const title = document.createElement('div'); title.textContent = e.title;
        body.append(title);
        if (e.location) { const loc = document.createElement('div'); loc.className = 'muted'; loc.textContent = e.location; body.append(loc); }
        row.append(time, body); card.append(row);
      });
      list.append(card);
    });
  }

  // ---------- Events ----------
  document.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => {
    tab = b.dataset.tab; store.set('tab', tab); render();
  }));
  $('#refreshBtn').addEventListener('click', () => { events = null; load(); if (tab === 'calendar') loadEvents(); });

  $('#addForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const f = form.elements;
    const btn = $('button[type=submit]', form);
    btn.disabled = true;
    try {
      const data = await api('add', {
        title: f.title.value, details: f.details.value, due: f.due.value,
        category: f.category.value, priority: f.priority.value, needsDecision: f.needsDecision.checked
      });
      tasks.push(data.task);
      form.reset(); $('#addBox').open = false;
      render(); showStatus('Task added.');
    } catch (err) { showStatus(err.message, true); }
    btn.disabled = false;
  });

  function start() {
    $('#login').hidden = true;
    $('#app').hidden = false;
    $('#title').textContent = 'Wilma';
    $('#subtitle').textContent = (cfg.householdName || 'Williams Household') + ' · Instant List & Master Assistant';
    document.title = 'Wilma';
    $('#whoami').textContent = 'Signed in as ' + user;
    load();
  }

  // Keep the board fresh when someone else changes things
  setInterval(() => { if (!document.hidden && code) load(); }, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && code) load(); });

  $('#loginTitle').textContent = 'Wilma';
  if (user && code) start(); else showLogin();
})();
