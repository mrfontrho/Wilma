(() => {
  const cfg = window.WILMA_CONFIG || {};
  const $ = (s, el = document) => el.querySelector(s);
  const store = {
    get(k) { try { return localStorage.getItem('wilma.' + k) || ''; } catch { return ''; } },
    set(k, v) { try { localStorage.setItem('wilma.' + k, v); } catch { /* private mode */ } },
    del(k) { try { localStorage.removeItem('wilma.' + k); } catch { /* ignore */ } }
  };

  let session = store.get('session');   // this device's own sign-in key (the access code itself is not kept)
  let code = store.get('code');         // older versions kept the code; it is swapped for a sign-in key at start
  const applyTextSize = (v) => document.documentElement.style.setProperty('--text-scale', v || '1');
  applyTextSize(store.get('textScale'));
  let tab = 'home';
  let tasks = [];
  let events = null;
  let briefing;            // undefined = not loaded yet, null = none stored
  let briefingBusy = false;
  let health = { ok: true, issues: [] };
  const majorIssues = () => (health.issues || []).filter(i => !i.minor);   // minor = security advice, shown in Settings only
  let chat = [];            // Ask Wilma conversation (kept on this device)
  try { chat = JSON.parse(localStorage.getItem('wilma.chat') || '[]'); } catch (e) { chat = []; }
  const saveChat = () => { chat = chat.slice(-60); try { localStorage.setItem('wilma.chat', JSON.stringify(chat)); } catch (e) { /* ignore */ } };
  let showHistory = false;
  let replyHiddenAt = Number(store.get('replyHidden')) || 0;   // 'Close' hides the current exchange (it stays in History)
  let attachments = [];     // files shared to Wilma / attached
  let memory = null;        // { items, upcoming }
  let trips = null;
  let destinations = null;   // saved travel destinations
  let memQuery = '';
  let personOpen = null;     // id of the person profile being shown ('new' = adding someone)
  let weather = null;       // weather + per-day wear from the backend
  let evening = null;       // { prep, hour }
  let maint = null;         // maintenance summary
  let brainReply = '';      // last brain-dump result, kept across re-renders
  let manualSource = '';
  let settingsData = null;  // usage, models, schedule prefs
  let weekly;               // latest weekly review (undefined = not loaded)
  let texts = [];           // pending text suggestions
  let searchQ = '', searchRemote = null, searchTimer = null;
  let calWho = store.get('calWho') || '';   // calendar filter: '' everyone, 'none' unassigned, or a person id
  let calMode = store.get('calMode') || 'list', calMonth = '', monthEvents = {}, calDay = '';    // 'maintenance' when the manual form is opened from Maintenance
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
      body: JSON.stringify(session ? { action, session, ...params } : { action, code, ...params })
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
  /** Status message with a "Send again" button (shown for 12 seconds). */
  function showRetry(msg, fn) {
    const el = $('#status');
    clearTimeout(statusTimer);
    el.className = 'status undo';
    el.replaceChildren(document.createTextNode(msg + ' '));
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'undo-btn'; b.textContent = 'Send again';
    b.addEventListener('click', () => { clearTimeout(statusTimer); el.hidden = true; fn(); });
    el.append(b);
    el.hidden = false;
    statusTimer = setTimeout(() => { el.hidden = true; }, 12000);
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
    try { ['open', 'view', 'scroll'].forEach(k => sessionStorage.removeItem('wilma.' + k)); } catch (e) { /* ignore */ }   // signing in again starts fresh
    $('#app').hidden = true;
    $('#login').hidden = false;
    $('#loginError').hidden = !err;
    $('#loginError').textContent = err || '';
  }

  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    code = $('#loginCode').value.trim();
    session = '';
    try {
      await signIn();
      $('#loginCode').value = '';
      start();
    } catch (err) { code = ''; showLogin(err.message); }
  });

  function deviceName() {
    const ua = navigator.userAgent;
    const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /CrOS/.test(ua) ? 'Chromebook' : /Linux/.test(ua) ? 'Linux' : 'Device';
    const br = /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'browser';
    const installed = window.matchMedia && matchMedia('(display-mode: standalone)').matches ? ' app' : '';
    return os + ' · ' + br + installed;
  }
  /** Swaps the access code for this device's own sign-in key; the code is then forgotten. */
  async function signIn() {
    const r = await api('login', { device: deviceName() });
    session = r.session; code = '';
    store.set('session', session); store.del('code');
  }

  /** Signs this device out and removes Wilma's saved data from it. */
  async function signOut() {
    const within = (ms, work) => Promise.race([work().catch(() => {}), new Promise(r => setTimeout(r, ms))]);   // never hang a sign-out
    await within(4000, async () => {   // stop notifications to this device too, so nothing shows on its lock screen
      const sub = pushSupported && await currentSubscription();
      if (sub) { if (session) await api('pushUnsubscribe', { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe(); }
    });
    if (session) await within(6000, () => api('deviceRevoke', { self: true }));   // offline: the key still expires
    session = ''; code = '';
    try {
      Object.keys(localStorage).filter(k => k.startsWith('wilma.') && k !== 'wilma.textScale').forEach(k => localStorage.removeItem(k));
    } catch (e) { /* storage unavailable */ }
    try { await Promise.all(['wilma-push', 'wilma-share'].map(k => caches.delete(k))); } catch (e) { /* no caches */ }
    chat = []; tasks = []; devices = null;
    showLogin();
  }
  $('#logoutBtn').addEventListener('click', signOut);

  /** The server no longer accepts this device's sign-in (signed out elsewhere, or the access code changed). */
  function signedOut(msg) {
    session = ''; code = ''; store.del('session'); store.del('code');
    showLogin(msg);
  }

  // ---------- Data ----------
  async function load() {
    try {
      const data = await api('list');
      tasks = data.tasks; today = data.today || today; if (data.groundTasks) groundTasks = data.groundTasks; if (data.tags) tags = data.tags;
      if (data.health) { health = data.health; renderHealth(); }
      bgRender();
    } catch (err) {
      if (/access code|signed out/i.test(err.message)) return signedOut(err.message);
      showStatus(err.message, true);
    }
  }

  async function loadBriefing() {
    try {
      briefing = (await api('briefing')).briefing || null;
      if (tab === 'today' || tab === 'home') bgRender();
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

  let briefingOpen = false;   // collapsed by default (headline only) so the tasks below are easy to see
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
    if (briefing === undefined) { card.append(elx('span', 'skel skel-line w90'), elx('span', 'skel skel-line w60')); list.append(card); return; }
    if (!briefing) {
      card.append(el('p', 'muted', briefingBusy ? 'Wilma is reviewing your day…' : 'No briefing yet today. Tap Generate and Wilma will review your day.'));
      list.append(card); return;
    }
    const b = briefing.data || {};
    const when = new Date(briefing.generatedAt);
    const stale = briefing.date !== today;
    card.append(el('p', 'b-time', (stale ? 'From ' + fmtDate(briefing.date) + ' · ' : 'Updated ') +
      when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })));
    if (b.headline) card.append(el('p', 'b-headline' + (briefingOpen ? '' : ' clamp2'), b.headline));
    const hasMore = ['top3', 'headsUp', 'focusBlocks', 'followUps'].some(k => b[k] && b[k].length) || b.tomorrow;
    const toggle = () => { briefingOpen = !briefingOpen; render(); };
    let endToggle = null;
    if (hasMore) {
      const tg = el('button', 'linkish b-toggle', briefingOpen ? 'Show less ▴' : 'Show full briefing ▾'); tg.type = 'button';
      tg.setAttribute('aria-expanded', String(briefingOpen));
      tg.addEventListener('click', toggle);
      if (!briefingOpen) { card.append(tg); list.append(card); return; }
      endToggle = tg;
    }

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
    if (endToggle) card.append(endToggle);
    list.append(card);
  }

  async function loadEvents() {
    try {
      events = (await api('events', { days: 14 })).events;
      bgRender();
    } catch (err) { showStatus(err.message, true); }
  }

  // ---------- Offline queue: task actions made without signal sync later ----------
  const isNetErr = (err) => err instanceof TypeError || /Failed to fetch|NetworkError|Load failed|network/i.test(String(err && err.message));
  const readQueue = () => { try { return JSON.parse(localStorage.getItem('wilma.queue') || '[]'); } catch (e) { return []; } };
  const writeQueue = (q) => { try { localStorage.setItem('wilma.queue', JSON.stringify(q)); } catch (e) { /* ignore */ } };
  function enqueue(action, params) { const q = readQueue(); q.push({ action, params, at: Date.now() }); writeQueue(q); }
  let flushing = false;
  async function flushQueue() {
    if (flushing || !navigator.onLine) return;
    const q = readQueue(); if (!q.length) return;
    flushing = true;
    let done = 0, dropped = 0;
    while (q.length) {
      const item = q[0];
      try { await api(item.action, item.params); done++; q.shift(); writeQueue(q); }
      catch (err) { if (isNetErr(err)) break; q.shift(); writeQueue(q); dropped++; }
    }
    flushing = false;
    if (done || dropped) { showStatus('Synced ' + done + ' offline change' + (done === 1 ? '' : 's') + (dropped ? ' (' + dropped + ' no longer applied)' : '') + '.'); load(); }
  }
  window.addEventListener('online', flushQueue);
  setInterval(flushQueue, 60000);
  function applyLocally(action, id, extra) {
    const t = tasks.find(x => x.id === id);
    if (action === 'delete') tasks = tasks.filter(x => x.id !== id);
    else if (t && action === 'complete') { t.status = 'done'; t.completedAt = new Date().toISOString(); t.focus = false; }
    else if (t && action === 'reopen') { t.status = t.waitingOn ? 'waiting' : 'open'; t.completedAt = ''; }
    else if (t && action === 'update') { if (extra.place !== undefined || extra.due !== undefined || extra.dueTime !== undefined) delete t.drive; Object.assign(t, extra); delete t.saveDestination; }
  }

  // ---------- "How are you getting to the airport?" when the trip's parking / ride task is checked off ----------
  let groundTasks = {};   // task id → trip id
  let tags = [{ id: 'me', name: 'Me' }];   // who tasks can be tagged for: me, partner, kids, others [{id, name, kid?}]
  function askGroundChoice(task) {
    return new Promise((resolve) => {
      const dlg = document.createElement('dialog'); dlg.className = 'ground-dlg';
      const box = elx('div', 'ground-box');
      box.append(elx('h3', 'b-title', 'How are you getting to the airport?'));
      box.append(elx('p', 'muted small', 'Wilma uses this for the rest of the trip: parking means a "where did you park?" prompt and your spot on the way home; a ride means a reminder to book the ride home as you land.'));
      const opts = [['parking', '🅿️  I\'m parking'], ['rideshare', '🚕  Uber / Lyft'], ['dropoff', '🚗  Someone\'s driving me'], ['other', 'Something else']];
      opts.forEach(([v, t]) => { const b = elx('button', 'ghost ground-opt', t); b.type = 'button'; b.addEventListener('click', () => { dlg.close(); dlg.remove(); resolve(v); }); box.append(b); });
      const skip = elx('button', 'ghost small', 'Skip'); skip.type = 'button'; skip.addEventListener('click', () => { dlg.close(); dlg.remove(); resolve(''); });
      box.append(skip);
      dlg.append(box); document.body.append(dlg);
      dlg.addEventListener('cancel', () => { dlg.remove(); resolve(''); });
      if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
    });
  }

  // ---------- "When…": due date, time and reminder for a task ----------
  function askWhen(t) {
    return new Promise((resolve) => {
      const dlg = document.createElement('dialog'); dlg.className = 'ground-dlg when-dlg';
      const box = elx('form', 'ground-box');
      box.append(elx('h3', 'b-title', 'When?'), elx('p', 'muted small', t.title));
      const lab = (txt, input) => { const l = elx('label', '', txt); l.append(input); return l; };
      const d = document.createElement('input'); d.type = 'date'; d.value = t.due || '';
      const tm = document.createElement('input'); tm.type = 'time'; tm.value = t.dueTime || '';
      const r = document.createElement('select');
      let wasTimed = null;
      const sync = () => {
        const timed = !!tm.value;
        if (timed === wasTimed) return;
        const cur = wasTimed === null ? (t.remind === undefined ? '' : String(t.remind)) : r.value;
        fillNotify(r, timed, timed ? (cur === '' || cur === 'morning' ? '0' : cur) : (/^\d+$/.test(cur) ? '' : cur));
        wasTimed = timed;
      };
      const rl = lab('Notify', r);
      tm.addEventListener('input', sync); sync();
      const grid = elx('div', 'row2'); grid.append(lab('Date', d), lab('Time', tm));
      box.append(grid, rl, elx('p', 'muted small', 'Wilma sends a push notification at the time you pick. Without a time, choose the morning of or the evening before.'));
      const bar = elx('div', 'sheet-actions');
      const close = (v) => { dlg.close(); dlg.remove(); resolve(v); };
      const clr = elx('button', 'ghost small', 'Clear time'); clr.type = 'button'; clr.addEventListener('click', () => { tm.value = ''; sync(); });
      const cancel = elx('button', 'ghost', 'Cancel'); cancel.type = 'button'; cancel.addEventListener('click', () => close(null));
      const save = elx('button', 'primary', 'Save'); save.type = 'submit';
      bar.append(clr, elx('span', 'spacer'), cancel, save); box.append(bar);
      box.addEventListener('submit', (e) => {
        e.preventDefault();
        const due = d.value || (tm.value ? today : '');
        close({ due: due, dueTime: tm.value, remind: r.value === '' || isNaN(+r.value) ? r.value : +r.value });
      });
      dlg.append(box); document.body.append(dlg);
      dlg.addEventListener('cancel', () => { dlg.remove(); resolve(null); });
      if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
    });
  }

  async function act(action, id, extra = {}, msg) {
    if (action === 'complete' && groundTasks[id] && !extra.__asked) {
      const choice = await askGroundChoice(tasks.find(t => t.id === id));
      if (choice) {
        saveInBackground('tripGround', { taskId: id, choice }, { refresh: () => { trips = null; } });
        msg = { parking: 'Done. Wilma will ask where you parked.', rideshare: 'Done. Wilma will remind you to book the ride home.', dropoff: 'Done. No parking reminders for this trip.', other: 'Done.' }[choice];
      }
      return act(action, id, Object.assign({}, extra, { __asked: true }), msg);
    }
    if (extra.__asked) { extra = Object.assign({}, extra); delete extra.__asked; }
    const before = tasks.find(t => t.id === id);
    const prev = before ? Object.assign({}, before) : null;
    if (!navigator.onLine) {
      enqueue(action, { id, ...extra }); applyLocally(action, id, extra); render();
      return showStatus('Saved offline. It will sync when you\'re back online.');
    }
    // Optimistic: the screen changes straight away and the save runs in the background
    applyLocally(action, id, extra); render();
    pendingSaves++; syncIndicator();
    const saving = api(action, { id, ...extra });
    const snoozing = action === 'update' && extra.snoozeUntil !== undefined;
    const undoComplete = async () => { const d = await saving.catch(() => null); await api('reopen', { id }); if (d && d.next) await api('delete', { id: d.next.id }); };
    if (prev && action === 'complete') showUndo(msg || 'Task complete.', undoComplete);
    else if (prev && action === 'delete') showUndo(msg || 'Deleted.', async () => { await saving.catch(() => null); return api('restore', { task: prev }); });
    else if (prev && snoozing) showUndo(msg || 'Snoozed.', async () => { await saving.catch(() => null); return api('update', { id, snoozeUntil: prev.snoozeUntil || '', focus: !!prev.focus }); });
    else showStatus(msg || 'Saved.');
    try {
      const data = await saving;
      if (action !== 'delete' && data.task) {
        const i = tasks.findIndex(t => t.id === id);
        if (i >= 0) tasks[i] = data.task;
      }
      if (data.next) { tasks.push(data.next); showUndo('Done. Next one due ' + fmtDate(data.next.due) + '.', undoComplete); }
      render();
    } catch (err) {
      if (isNetErr(err)) {
        enqueue(action, { id, ...extra });
        return showStatus('No connection. Saved offline; it will sync automatically.');
      }
      // put it back the way it was
      if (prev) { const i = tasks.findIndex(t => t.id === id); if (i >= 0) tasks[i] = prev; else tasks.push(prev); }
      render();
      showStatus('Couldn\'t save: ' + err.message, true);
      load();
    } finally { pendingSaves--; syncIndicator(); }
  }

  // Small "saving…" indicator while background saves are running
  let pendingSaves = 0;
  function syncIndicator() {
    let el = $('#saveDot');
    if (!el) { el = document.createElement('div'); el.id = 'saveDot'; el.className = 'save-dot'; el.setAttribute('aria-live', 'polite'); document.body.append(el); }
    el.textContent = pendingSaves > 0 ? 'Saving…' : '';
    el.classList.toggle('on', pendingSaves > 0);
  }
  /** Runs a save in the background (the screen was already updated); refreshes `then` quietly afterwards. */
  async function saveInBackground(action, params, opts) {
    opts = opts || {};
    pendingSaves++; syncIndicator();
    try { const r = await api(action, params); if (opts.ok) opts.ok(r); return r; }
    catch (err) { showStatus('Couldn\'t save: ' + err.message, true); if (opts.fail) opts.fail(err); return null; }
    finally { pendingSaves--; syncIndicator(); if (opts.refresh) opts.refresh(); }
  }
  /** Reloads memory/people without showing loading placeholders. */
  async function refreshMemoryQuietly() {
    try { memory = await api('memory'); if (tab === 'memory' || tab === 'people' || tab === 'home') render(); } catch (e) { /* keep what's shown */ }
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
  const fmtClock = (hm) => { const m = String(hm || '').match(/^(\d{2}):(\d{2})$/); if (!m) return ''; const h = +m[1]; return (h % 12 || 12) + ':' + m[2] + (h < 12 ? ' AM' : ' PM'); };
  const nowHM = () => { const d = new Date(); return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); };
  const remindText = (n) => n === 'off' ? 'off' : n === 'morning' ? 'the morning of' : n === 'eve' ? 'the evening before' : (+n ? ({ 60: '1 hr', 120: '2 hr' }[n] || n + ' min') + ' before' : 'at the time');
  // Notification choices: timed items (minutes before) and date-only / all-day items (morning of, evening before)
  const TIMED_NOTIFY = [['0', 'At the time'], ['5', '5 min before'], ['10', '10 min before'], ['15', '15 min before'], ['30', '30 min before'], ['60', '1 hour before'], ['120', '2 hours before'], ['eve', 'Evening before (6 PM)'], ['off', 'Don\'t notify']];
  const DAY_NOTIFY = [['', 'Don\'t notify'], ['morning', 'Morning of (8 AM)'], ['eve', 'Evening before (6 PM)']];
  function fillNotify(sel, timed, value, withDefault) {
    const opts = (withDefault ? [['', withDefault]] : []).concat(timed ? TIMED_NOTIFY : DAY_NOTIFY).filter((o, i, a) => a.findIndex(x => x[0] === o[0]) === i);
    sel.replaceChildren(...opts.map(([v, l]) => { const o = document.createElement('option'); o.value = v; o.textContent = l; return o; }));
    sel.value = opts.some(o => o[0] === String(value)) ? String(value) : opts[0][0];
  }  /** When a task will notify, for its row: "8:45 AM", "8 AM", "6 PM day before", "off", or '' for none. */
  function notifyLabel(t) {
    if (!t.due && !t.dueTime) return '';
    if (t.remind === 'off') return t.dueTime ? 'off' : '';
    if (t.remind === 'eve') return '6 PM day before';
    if (!t.dueTime) return t.remind === 'morning' ? '8 AM' : '';
    const lead = +t.remind || 0;
    const [h, m] = t.dueTime.split(':').map(Number);
    let mins = h * 60 + m - lead;
    const dayBefore = mins < 0; if (dayBefore) mins += 1440;
    return fmtClock(('0' + Math.floor(mins / 60)).slice(-2) + ':' + ('0' + (mins % 60)).slice(-2)) + (dayBefore ? ' day before' : '');
  }

  /**
   * Where a task happens: a saved destination, a new place (optionally saved to destinations), or none.
   * Returns { el, read() }; read() gives { place, placeName, saveDestination } or null when nothing changed.
   */
  function placePicker(t) {
    const wrap = elx('div', 'place-pick');
    const sel = document.createElement('select'); sel.setAttribute('aria-label', 'Place');
    const nm = document.createElement('input'); nm.type = 'text'; nm.maxLength = 80; nm.placeholder = 'Name (e.g. Dentist)'; nm.setAttribute('aria-label', 'Place name');
    const ad = document.createElement('input'); ad.type = 'text'; ad.maxLength = 300; ad.placeholder = 'Address'; ad.autocomplete = 'off'; ad.setAttribute('aria-label', 'Place address');
    const keep = document.createElement('input'); keep.type = 'checkbox'; keep.checked = true;
    const keepL = elx('label', 'place-keep'); keepL.append(keep, document.createTextNode(' Save to my destinations'));
    const fresh = elx('div', 'place-new'); fresh.append(nm, ad, keepL);
    const opt = (v, txt) => { const o = document.createElement('option'); o.value = v; o.textContent = txt; return o; };
    const fill = () => {
      const cur = sel.value;
      sel.textContent = '';
      sel.append(opt('', 'No place'));
      const saved = (destinations || []).filter(d => d.address);
      const match = t.place && saved.find(d => d.address === t.place);
      if (t.place && !match) sel.append(opt('__cur', (t.placeName ? t.placeName + ' · ' : '') + t.place));
      saved.slice().sort((a, b) => (b.timesUsed || 0) - (a.timesUsed || 0) || a.name.localeCompare(b.name))
        .forEach(d => sel.append(opt('d:' + d.id, d.name + (d.address ? ' · ' + d.address : ''))));
      sel.append(opt('__new', '＋ New place…'));
      sel.value = cur || (match ? 'd:' + match.id : t.place ? '__cur' : '');
      if (sel.selectedIndex < 0) sel.value = '';
      fresh.hidden = sel.value !== '__new';
    };
    sel.addEventListener('change', () => { fresh.hidden = sel.value !== '__new'; if (!fresh.hidden) setTimeout(() => nm.focus(), 30); });
    fill();
    if (destinations === null) api('destinations').then(r => { destinations = r.destinations || []; fill(); }).catch(() => {});
    wrap.append(sel, fresh);
    const hint = elx('div', 'muted set-hint', 'With a date and time, Wilma works out when to leave (Google Maps) and sends a leave-by alert.');
    wrap.append(hint);
    return {
      el: wrap,
      read() {
        let place = '', placeName = '', saveDestination = false;
        if (sel.value === '__cur') { place = t.place || ''; placeName = t.placeName || ''; }
        else if (sel.value === '__new') {
          place = ad.value.replace(/\s+/g, ' ').trim(); placeName = nm.value.trim();
          if (!place) throw new Error('Type the new place\'s address');
          saveDestination = keep.checked;
        } else if (sel.value.startsWith('d:')) {
          const d = (destinations || []).find(x => 'd:' + x.id === sel.value);
          if (d) { place = d.address; placeName = d.name; }
        }
        if (place === (t.place || '') && placeName === (t.placeName || '') && !saveDestination) return null;
        return { place, placeName, saveDestination };
      }
    };
  }
  // Just the place, from the task card
  function editPlace(t) {
    return new Promise((resolve) => {
      const dlg = document.createElement('dialog'); dlg.className = 'ground-dlg when-dlg edit-dlg';
      const box = elx('form', 'ground-box');
      box.append(elx('h3', 'b-title', 'Where is it?'), elx('p', 'muted', t.title));
      const pp = placePicker(t); box.append(pp.el);
      const err = elx('p', 'warn-text'); err.hidden = true; box.append(err);
      const bar = elx('div', 'sheet-actions');
      const close = (v) => { dlg.close(); dlg.remove(); resolve(v); };
      const cancel = elx('button', 'ghost', 'Cancel'); cancel.type = 'button'; cancel.addEventListener('click', () => close(null));
      const save = elx('button', 'primary', 'Save'); save.type = 'submit';
      bar.append(elx('span', 'spacer'), cancel, save); box.append(bar);
      box.addEventListener('submit', (e) => {
        e.preventDefault();
        try { close(pp.read()); } catch (x) { err.textContent = x.message; err.hidden = false; }
      });
      dlg.append(box); document.body.append(dlg);
      dlg.addEventListener('cancel', () => { dlg.remove(); resolve(null); });
      if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
    });
  }
  // after a new place is saved to destinations, reload the list so it can be picked next time
  function placeSaved(ch) { if (ch && ch.saveDestination) setTimeout(() => api('destinations').then(r => { destinations = r.destinations || destinations; }).catch(() => {}), 1500); }

  /** Full task editor: title, details, date, time, notification, category, priority, repeat, waiting on. */
  function editTask(t) {
    return new Promise((resolve) => {
      const dlg = document.createElement('dialog'); dlg.className = 'ground-dlg when-dlg edit-dlg';
      const box = elx('form', 'ground-box');
      box.append(elx('h3', 'b-title', 'Edit task'));
      const lab = (txt, input) => { const l = elx('label', '', txt); l.append(input); return l; };
      const inp = (type, value, attrs) => { const i = document.createElement(type === 'textarea' ? 'textarea' : 'input'); if (type !== 'textarea') i.type = type; i.value = value || ''; Object.assign(i, attrs || {}); return i; };
      const copySelect = (name, value) => {
        const src = $('#manualAdd select[name=' + name + ']');
        const sel = document.createElement('select');
        Array.from(src.options).forEach(o => { const c = document.createElement('option'); c.value = o.value; c.textContent = o.textContent; sel.append(c); });
        sel.value = value || ''; if (sel.selectedIndex < 0) sel.selectedIndex = 0;
        return sel;
      };
      const ti = inp('text', t.title, { maxLength: 200, required: true });
      const de = inp('textarea', t.details, { maxLength: 2000, rows: 4 });
      const d = inp('date', t.due); const tm = inp('time', t.dueTime);
      const r = document.createElement('select');
      let wasTimed = null;
      const sync = () => {
        const timed = !!tm.value;
        if (timed === wasTimed) return;
        const cur = wasTimed === null ? (t.remind === undefined ? '' : String(t.remind)) : r.value;
        fillNotify(r, timed, timed ? (cur === '' || cur === 'morning' ? '0' : cur) : (/^\d+$/.test(cur) ? '' : cur));
        wasTimed = timed;
      };
      tm.addEventListener('input', sync); sync();
      const cat = copySelect('category', t.category), pri = copySelect('priority', t.priority || 'normal'), rep = copySelect('repeat', t.repeat);
      const wo = inp('text', t.waitingOn, { maxLength: 100, placeholder: 'Who or what (leave empty if not waiting)' });
      const g1 = elx('div', 'row2'); g1.append(lab('Date', d), lab('Time', tm));
      const g2 = elx('div', 'row2'); g2.append(lab('Category', cat), lab('Priority', pri));
      const pp = placePicker(t);
      const placeL = elx('div', 'lab-block'); placeL.append(elx('span', 'lab-text', 'Place'), pp.el);
      box.append(lab('Title', ti), lab('Details', de), g1, lab('Notify', r), placeL, g2, lab('Repeat', rep), lab('Waiting on', wo));
      const perr = elx('p', 'warn-text'); perr.hidden = true; box.append(perr);
      const bar = elx('div', 'sheet-actions');
      const close = (v) => { dlg.close(); dlg.remove(); resolve(v); };
      const cancel = elx('button', 'ghost', 'Cancel'); cancel.type = 'button'; cancel.addEventListener('click', () => close(null));
      const save = elx('button', 'primary', 'Save'); save.type = 'submit';
      bar.append(elx('span', 'spacer'), cancel, save); box.append(bar);
      box.addEventListener('submit', (e) => {
        e.preventDefault();
        const ch = {};
        const put = (k, v) => { if (String(v === undefined ? '' : v) !== String(t[k] === undefined ? '' : t[k])) ch[k] = v; };
        put('title', ti.value.trim() || t.title); put('details', de.value); put('due', d.value || (tm.value ? (t.due || today) : ''));
        put('dueTime', tm.value); put('category', cat.value); put('priority', pri.value); put('repeat', rep.value);
        const remind = r.value === '' || isNaN(+r.value) ? r.value : +r.value;
        if (String(remind) !== String(t.remind === undefined ? '' : t.remind) || ch.dueTime !== undefined) ch.remind = remind;
        let pl;
        try { pl = pp.read(); } catch (x) { perr.textContent = x.message; perr.hidden = false; return; }
        if (pl) Object.assign(ch, pl);
        const w = wo.value.trim();
        if (w !== (t.waitingOn || '')) {
          ch.waitingOn = w;
          if (t.status !== 'done') ch.status = w ? 'waiting' : 'open';
        }
        close(Object.keys(ch).length ? ch : null);
      });
      dlg.append(box); document.body.append(dlg);
      dlg.addEventListener('cancel', () => { dlg.remove(); resolve(null); });
      if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
      setTimeout(() => ti.focus(), 50);
    });
  }

  const sortTasks = (a, b) =>
    (b.focus - a.focus) || (b.needsDecision - a.needsDecision) ||
    ((a.due || '9999') < (b.due || '9999') ? -1 : (a.due || '9999') > (b.due || '9999') ? 1 : 0) ||
    ((a.dueTime || '99') < (b.dueTime || '99') ? -1 : (a.dueTime || '99') > (b.dueTime || '99') ? 1 : 0) ||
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

  let lastView = '', enterTimer = null;
  const expanded = new Set();   // task ids whose actions are showing
  function taskEl(t) {
    const el = $('#taskTpl').content.firstElementChild.cloneNode(true);
    const done = t.status === 'done';
    if (done) el.classList.add('done');
    if (expanded.has(t.id)) el.classList.add('open');

    const check = $('.check-btn', el);
    check.title = done ? 'Reopen' : 'Mark done';
    check.setAttribute('aria-label', check.title);
    check.addEventListener('click', (e) => {
      e.stopPropagation();
      if (done) return act('reopen', t.id, {}, 'Reopened.');
      el.classList.add('completing');
      if (navigator.vibrate) navigator.vibrate(10);
      setTimeout(() => act('complete', t.id, {}, 'Task complete.'), 380);
    });

    // Title line with small marks
    const title = $('.t-title', el);
    title.textContent = t.title;
    if (!done) {
      const marks = elx('span', 'marks');
      if (t.focus) { const m = svgEl('star', 13); m.classList.add('mk-focus'); m.title = 'Focus'; marks.append(m); }
      if (t.needsDecision) { const m = elx('span', 'mk-dot mk-decision'); m.title = 'Decision'; marks.append(m); }
      if (t.priority === 'high') { const m = elx('span', 'mk-high', '!'); m.title = 'High priority'; marks.append(m); }
      if (t.repeat) { const m = svgEl('repeat', 13); m.classList.add('mk-repeat'); m.title = 'Repeats ' + t.repeat; marks.append(m); }
      if (marks.childNodes.length) title.append(marks);
    }

    // One quiet detail line
    const badges = $('.badges', el);
    badges.className = 'meta-line';
    const bits = [];
    if (done) bits.push(t.completedAt ? 'Done ' + new Date(t.completedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : 'Done');
    else {
      if (t.status === 'waiting') bits.push(['Waiting on ' + (t.waitingOn || '…'), 'm-wait']);
      if (t.due) {
        const dd = daysBetween(today, t.due);
        const at = t.dueTime ? ' · ' + fmtClock(t.dueTime) : '';
        const late = dd < 0 || (dd === 0 && t.dueTime && t.dueTime < nowHM());
        bits.push(dd < 0 ? ['Overdue · ' + fmtDate(t.due) + at, 'm-over'] : dd === 0 ? ['Today' + at, late ? 'm-over' : 'm-soon'] : dd === 1 ? ['Tomorrow' + at, 'm-soon'] : [fmtDate(t.due) + at, '']);
        const nl = notifyLabel(t);
        if (nl) { const s2 = elx('span', 'm-notify'); const bell = svgEl('bell', 12); bell.classList.add('mk-bell'); s2.append(bell, document.createTextNode(' ' + nl)); bits.push([s2, 'm-bell', 'Notification ' + nl]); }
      }
      if (t.place) bits.push(['📍 ' + (t.placeName || t.place.split(',')[0]), 'm-place', t.place]);
      if (t.drive && t.place) bits.push(['🚗 leave by ' + t.drive.leaveBy + ' (' + t.drive.minutes + ' min)', 'm-leave', 'Drive ' + t.drive.minutes + ' min' + (t.drive.from && t.drive.from !== 'home' ? ' from ' + t.drive.from : ' from home') + ', with traffic']);
      if (snoozed(t)) bits.push('Snoozed to ' + fmtDate(t.snoozeUntil));
      if (!bits.length && t.source && !/^added/.test(t.source)) bits.push(String(t.source).replace(/^email: /, '✉ '));
    }
    if (!done) taskTags(t).forEach(k => badges.append(elx('span', 'kid-pill kc-' + tagColor(k.id), tagLabel(k))));
    bits.forEach((b, i) => {
      const [txt, cls, tip] = Array.isArray(b) ? b : [b, ''];
      if (i) badges.append(document.createTextNode(' · '));
      if (typeof txt === 'string') { const sp = elx('span', cls, txt); if (tip) sp.title = tip; badges.append(sp); }
      else { const s = elx('span', cls); s.append(txt); if (tip) s.title = tip; badges.append(s); }
    });

    // Details + actions: revealed by tapping the task
    $('.t-details', el).textContent = t.details || '';
    const meta = $('.t-meta', el);
    meta.textContent = done ? '' : (t.source || '');
    if (t.place) {
      const a = document.createElement('a');
      a.href = 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(t.place); a.target = '_blank'; a.rel = 'noopener';
      a.textContent = (meta.textContent ? ' · ' : '') + '📍 ' + t.place + ' · Directions ↗';
      meta.append(a);
    }
    if (t.sourceRef && /^https:\/\/mail\.google\.com\//.test(t.sourceRef)) {
      const a = document.createElement('a');
      a.href = t.sourceRef; a.target = '_blank'; a.rel = 'noopener'; a.textContent = (meta.textContent ? ' · ' : '') + 'Open email';
      meta.append(a);
    }

    if (!done) enableSwipe(el, t);
    // Important shortcuts stay visible even when collapsed
    const quick = elx('div', 'quick-acts');
    if (!done && t.needsDecision) quick.append(iconButton('compass', 'Decide', () => openDecision(t), 'primary small'));
    const draftFor = !done && texts.find(x => x.taskId === t.id);
    if (draftFor) quick.append(iconButton('chat', 'Text ' + draftFor.person, () => openText(draftFor), 'primary small'));
    const askWho = !done && !t.people && /^flier: /.test(t.source || '');
    if (askWho) quick.append(tagPicker(t, 'Who\'s this for?'));
    if (quick.childNodes.length) $('.task-main', el).insertBefore(quick, $('.t-details', el));

    const actions = $('.task-actions', el);
    actions.append(iconButton('edit', 'Edit', async () => { const ch = await editTask(t); if (ch) { placeSaved(ch); return act('update', t.id, ch, 'Saved.'); } }, 'primary small'));
    if (!done) {
      actions.append(button(t.place ? '📍 Change place' : '📍 Add place', async () => {
        const ch = await editPlace(t);
        if (ch) { placeSaved(ch); return act('update', t.id, ch, ch.place ? (ch.saveDestination ? 'Place saved to your destinations.' : 'Place set.') + (t.dueTime ? ' Working out when to leave…' : ' Add a time to get a leave-by alert.') : 'Place removed.'); }
      }, '', 'Where this happens'));
      if (t.place && t.dueTime) actions.append(button('🚗 Drive time', async () => {
        try { const r = await api('taskDrive', { id: t.id }); t.drive = r.drive; showStatus('🚗 ' + r.drive.minutes + ' min drive · leave by ' + r.drive.leaveBy + '.'); render(); }
        catch (err) { showStatus(err.message, true); }
      }, '', 'Drive time from home with traffic'));
    }
    if (!done) {
      actions.append(iconButton('star', t.focus ? 'Unfocus' : 'Focus', () =>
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
      if (!askWho) actions.append(tagPicker(t, 'For'));
      actions.append(button('When…', async () => {
        const w = await askWhen(t);
        if (w) return act('update', t.id, w, w.remind === 'off' || w.remind === '' ? 'Saved. No notification.' : 'Wilma will notify you ' + remindText(w.remind) + (w.dueTime ? ' (' + fmtClock(w.dueTime) + ').' : '.'));
      }, '', 'Set the due date, time and reminder'));
    }
    actions.append(button('Delete', () => { if (confirm('Delete this task?')) return act('delete', t.id, {}, 'Deleted.'); }, 'ghost danger-text'));

    // Tap anywhere on the task (except controls) to expand / collapse
    $('.task-main', el).addEventListener('click', (e) => {
      if (e.target.closest('button, a, input, select, textarea')) return;
      if (expanded.has(t.id)) expanded.delete(t.id); else expanded.add(t.id);
      el.classList.toggle('open');
    });
    return el;
  }

  // ----- Tags: who a task is for (me, partner, kids, anyone in People) -----
  function tagColor(id) { const i = tags.findIndex(k => k.id === id); return i < 0 ? 0 : i % 6; }
  function tagLabel(k) { return k.id === 'me' ? 'Me' : (k.short || k.name.split(' ')[0]); }
  function taskTags(t) { return String(t.people || '').split(',').map(id => tags.find(k => k.id === id)).filter(Boolean); }
  function tagChips(box, cur, onToggle) {
    tags.forEach(k => {
      const on = cur.indexOf(k.id) >= 0;
      const b = elx('button', 'kid-chip kc-' + tagColor(k.id) + (on ? ' on' : ''), tagLabel(k)); b.type = 'button';
      b.setAttribute('aria-pressed', String(on)); b.title = (on ? 'Untag ' : 'Tag ') + (k.id === 'me' ? 'yourself' : k.name);
      b.addEventListener('click', () => onToggle(on ? cur.filter(x => x !== k.id) : cur.concat(k.id)));
      box.append(b);
    });
    const add = elx('button', 'kid-chip kid-add', '+'); add.type = 'button'; add.title = 'Add someone';
    add.setAttribute('aria-label', 'Add someone to tag');
    add.addEventListener('click', async () => {
      const name = (prompt('Who? Type a name (e.g. Alex). Wilma finds them in People or adds them.') || '').trim();
      if (!name) return;
      const known = tags.some(k => k.name.toLowerCase() === name.toLowerCase() || k.name.toLowerCase().split(' ')[0] === name.toLowerCase());
      const kid = !known && !/^(me|myself)$/i.test(name) && confirm('Is ' + name + ' one of your kids?');
      try {
        const r = await api('tagAdd', { name, kid });
        tags = r.tags || tags; memory = null;
        const p = tags.find(k => k.name.toLowerCase() === name.toLowerCase()) || tags.find(k => k.name.toLowerCase().split(' ')[0] === name.toLowerCase().split(' ')[0]);
        if (p && cur.indexOf(p.id) < 0) onToggle(cur.concat(p.id)); else render();
      } catch (err) { showStatus(err.message, true); }
    });
    box.append(add);
  }
  function tagPicker(t, label) {
    const box = elx('div', 'kid-pick');
    box.append(elx('span', 'kp-label', label));
    const cur = String(t.people || '').split(',').filter(Boolean);
    tagChips(box, cur, next => act('update', t.id, { people: next.join(',') },
      next.length ? 'For ' + next.map(id => { const k = tags.find(x => x.id === id); return k ? (k.id === 'me' ? 'you' : k.name) : ''; }).filter(Boolean).join(' & ') + '.' : 'Untagged.'));
    return box;
  }

  function group(title, list, container) {
    if (!list.length) return;
    const h = document.createElement('h2');
    h.className = 'group-title'; h.textContent = title;
    container.append(h);
    list.forEach(t => container.append(taskEl(t)));
  }

  function skeleton(container, n) {
    const wrap = elx('div', 'skel-wrap');
    for (let i = 0; i < (n || 3); i++) {
      const c = elx('div', 'card skel-card');
      c.append(elx('span', 'skel skel-line w60'), elx('span', 'skel skel-line w90'), elx('span', 'skel skel-line w40'));
      wrap.append(c);
    }
    container.append(wrap);
  }
  function empty(container, msg) {
    const p = document.createElement('p'); p.className = 'empty'; p.textContent = msg; container.append(p);
  }

  // "🚗 22 min drive · leave by 3:40 PM" (from Google Maps, looked up by Wilma)
  function driveText(d) {
    return '🚗 ' + d.minutes + ' min drive' + (d.from && d.from !== 'home' ? ' from ' + d.from : '') + ' · leave by ' + d.leaveBy;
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
      const title = document.createElement('div'); title.textContent = e.baseTitle || e.title; body.append(title);
      const who = String(e.people || '').split(',').map(id => tags.find(k => k.id === id)).filter(Boolean);
      if (who.length) { const pr = elx('div', 'ev-pills'); who.forEach(k => pr.append(elx('span', 'kid-pill kc-' + tagColor(k.id), tagLabel(k)))); title.append(pr); }
      else if (e.baseTitle && e.baseTitle !== e.title) title.textContent = e.title;   // names we couldn't show as tags stay in the title
      if (e.location) { const loc = document.createElement('div'); loc.className = 'muted'; loc.textContent = e.location; body.append(loc); }
      if (e.drive) body.append(elx('div', 'ev-drive-line', driveText(e.drive)));
      if (!e.editable) { const ro = document.createElement('div'); ro.className = 'ev-ro'; ro.textContent = e.recurring ? 'Repeats' : e.calendar; body.append(ro); }
      row.append(time, body); card.append(row);
    });
    list.append(card);
  }

  // Background refreshes (every 2 min, on return to the app, when data finishes loading) redraw the screen.
  // Never let that wipe what the user is typing: wait while a field on the screen is focused, and carry typed
  // text over to the redrawn screen.
  const TEXT_FIELD = 'textarea, input:not([type]), input[type=text], input[type=search], input[type=email], input[type=tel], input[type=url], input[type=number]';
  let renderPending = false;
  function typingInList() {
    const a = document.activeElement;
    return !!(a && a.matches && a.matches(TEXT_FIELD) && $('#list').contains(a));
  }
  function fieldKey(f, counts) {
    const sig = f.tagName + '|' + (f.name || f.placeholder || f.getAttribute('aria-label') || f.closest('section, form, details')?.className || '');
    counts[sig] = (counts[sig] || 0) + 1;
    return sig + '|' + counts[sig];
  }
  // For redraws triggered by background loads: wait while the user is typing on this screen, and keep typed text.
  function bgRender() {
    const view = VIEWS[tab] ? tab : 'home';
    if (view === lastView && typingInList()) { renderPending = true; return; }
    const list = $('#list');
    const drafts = {};
    if (view === lastView) {
      const counts = {};
      list.querySelectorAll(TEXT_FIELD).forEach(f => { const k = fieldKey(f, counts); if (f.dataset.typed && f.value) drafts[k] = f.value; });
    }
    render();
    if (Object.keys(drafts).length) {
      const counts = {};
      list.querySelectorAll(TEXT_FIELD).forEach(f => { const k = fieldKey(f, counts); if (drafts[k] !== undefined && !f.value) { f.value = drafts[k]; f.dataset.typed = '1'; } });
    }
  }
  // Redraws from the user's own actions happen at once.
  function render() {
    renderPending = false;
    renderNow();
  }
  function renderNow() {
    const list = $('#list');
    list.replaceChildren();
    const act_ = active();
    const todayList = act_.filter(isToday).sort(sortTasks);
    const upcoming = act_.filter(t => !isToday(t) && !(t.source === 'maintenance' && t.due && daysBetween(today, t.due) > 14)).sort(sortTasks);
    const waiting = tasks.filter(t => t.status === 'waiting').sort(sortTasks);
    const view = VIEWS[tab] ? tab : 'home';
    if (view !== lastView) {
      lastView = view;
      list.classList.remove('enter'); void list.offsetWidth; list.classList.add('enter');
      clearTimeout(enterTimer); enterTimer = setTimeout(() => list.classList.remove('enter'), 900);
    }
    $('#viewBar').hidden = view === 'home';
    $('#viewTitle').textContent = view === 'home' ? '' : VIEWS[view].label;
    document.body.dataset.view = view;

    if (view === 'home') {
      renderHome(list, { todayList, upcoming, waiting });
    } else if (tab === 'today') {
      if (events === null) loadEvents();
      textsCard(list);
      briefingCard(list);
      const todays = (events || []).filter(e => e.date === today);
      if (todays.length) eventsCard(list, todays, 'Schedule');
      const chase = waiting.filter(t => t.due && t.due <= today);
      if (!todayList.length && !chase.length) {
        empty(list, 'Nothing due today. Star a task with ★ Focus to plan your day.');
      }
      group('Past due', todayList.filter(t => t.due && t.due < today), list);
      group('Today', todayList.filter(t => !(t.due && t.due < today)), list);
      group('Follow up today', chase, list);
    } else if (tab === 'upcoming') {
      // Everything still open: past due first, then today, then forward
      const pastDue = todayList.filter(t => t.due && t.due < today);
      const dueToday = todayList.filter(t => !(t.due && t.due < today));
      if (!upcoming.length && !todayList.length) return empty(list, 'Nothing on the list.');
      group('Past due', pastDue, list);
      group('Today', dueToday, list);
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
    } else if (tab === 'settings') {
      renderSettings(list);
    } else if (tab === 'week') {
      renderWeek(list);
    } else if (tab === 'search') {
      renderSearch(list);
    } else if (tab === 'help') {
      renderHelp(list);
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
    } else if (tab === 'destinations') {
      renderDestinations(list);
    } else if (tab === 'people') {
      if (memory === null) { skeleton(list); loadMemory(); }
      else if (personOpen) renderPerson(list);
      else renderPeople(list);
    } else if (tab === 'trips') {
      renderTrips(list);
    } else if (tab === 'calendar') {
      const bar = document.createElement('div'); bar.className = 'cal-bar';
      const seg = document.createElement('div'); seg.className = 'seg-toggle';
      [['list', 'List'], ['month', 'Month']].forEach(([m, l]) => {
        const b = document.createElement('button'); b.type = 'button'; b.textContent = l; b.className = 'chip' + (calMode === m ? ' on' : '');
        b.addEventListener('click', () => { calMode = m; store.set('calMode', m); render(); });
        seg.append(b);
      });
      const add = document.createElement('button'); add.className = 'primary'; add.textContent = '+ Event';
      add.addEventListener('click', () => openEvent(null));
      bar.append(seg, add); list.append(bar);
      calWhoBar(list);
      if (calMode === 'month') { renderMonth(list); return; }
      // open tasks that need you now sit above the events
      const mine = todayList.filter(forWho);
      group('Past due', mine.filter(t => t.due && t.due < today), list);
      group('Today\'s tasks', mine.filter(t => !(t.due && t.due < today)), list);
      if (events === null) { skeleton(list); loadEvents(); return; }
      if (!events.length) return empty(list, 'Nothing on the calendar for the next two weeks.');
      const shown = events.filter(forWho);
      if (!shown.length) return empty(list, 'Nothing for ' + calWhoLabel() + ' in the next two weeks.');
      const byDay = {};
      shown.forEach(e => (byDay[e.date] = byDay[e.date] || []).push(e));
      Object.keys(byDay).sort().forEach(d => eventsCard(list, byDay[d], d === today ? 'Today · ' + fmtDate(d) : fmtDate(d)));
    }
  }

  // ---------- Home tiles ----------
  const ICONS = {
    edit: '<path d="M4 20h4L19.5 8.5a2.1 2.1 0 0 0-3-3L5 17v3z"/><path d="M14.5 7.5l2 2"/>',
    today: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    upcoming: '<path d="M4 6h11M4 12h11M4 18h7"/><path d="M17 15l3 3-3 3M20 18h-6"/>',
    waiting: '<path d="M7 3h10M7 21h10M8 3c0 5 8 5 8 9s-8 4-8 9M16 3c0 5-8 5-8 9s8 4 8 9"/>',
    calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/><path d="M8 14h3M13 14h3M8 17.5h3"/>',
    trips: '<path d="M2.5 16.5l19-7.5-4-2.5-5.5 2.2L6.5 5 4.8 6l3.4 4.6-3.7 1.5-2-1.3-1.3.7 1.8 3.4z"/><path d="M3 20.5h18"/>',
    memory: '<path d="M9.5 3.5a3.5 3.5 0 0 0-3.4 4.3A3.5 3.5 0 0 0 4 14a3.6 3.6 0 0 0 3 5.4 3 3 0 0 0 5-1V5.5a2.5 2.5 0 0 0-2.5-2z"/><path d="M14.5 3.5a3.5 3.5 0 0 1 3.4 4.3A3.5 3.5 0 0 1 20 14a3.6 3.6 0 0 1-3 5.4 3 3 0 0 1-5-1"/><path d="M12 8h-1.5M12 13h-2M12 13h2M12 8h1.5"/>',
    done: '<circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.8 2.8L16.5 9.5"/>',
    week: '<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/><path d="M7 14h10M7 17.5h6"/>',
    tomorrow: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/><path d="M16 3.5v2M15 4.5h2M19.5 8v1.6M18.7 8.8h1.6"/>',
    maintenance: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.1L3.8 16.9a1.6 1.6 0 0 0 2.3 2.3l5.5-5.5a4 4 0 0 0 5.1-5.4l-2.4 2.4-2.1-.4-.4-2.1z"/>',
    decisions: '<circle cx="12" cy="12" r="9"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/>',
    shorts: '<path d="M5 4h14l1.5 15h-6.3L12 10.5 9.8 19H3.5z"/><path d="M5.3 7.5h13.4"/>',
    jacket: '<path d="M9 3.5l3 2 3-2 4.2 2.2 1.8 6.8-3 1V21H6v-7.5l-3-1 1.8-6.8z"/><path d="M12 5.5V21M9 3.5L12 9l3-5.5"/>',
    bundle: '<circle cx="12" cy="3.6" r="1.6"/><path d="M5 15a7 7 0 0 1 14 0"/><rect x="4" y="15" width="16" height="4.5" rx="1.5"/><path d="M8 15v4.5M12 15v4.5M16 15v4.5"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    rain: '<path d="M3 12a9 9 0 0 1 18 0z"/><path d="M12 12v6.5a2 2 0 0 1-4 0M12 3V2"/>',
    snow: '<path d="M12 2v20M3.3 7l17.4 10M3.3 17L20.7 7"/><path d="M9.5 3.6L12 5.2l2.5-1.6M9.5 20.4L12 18.8l2.5 1.6M3.7 10.4l2.6-.6-.5-2.8M20.3 13.6l-2.6.6.5 2.8M3.7 13.6l2.6.6-.5 2.8M20.3 10.4l-2.6-.6.5-2.8"/>',
    weather: '<path d="M7.5 18.5h9.2a3.8 3.8 0 0 0 .3-7.6 5.2 5.2 0 0 0-10-1A4.3 4.3 0 0 0 7.5 18.5z"/><path d="M16.5 3.5v1.6M20.6 5.4l-1.1 1.1M22 9.5h-1.6"/>'
  };
  // Extra line icons used across the UI (same 24px grid and stroke style as the tile icons)
  Object.assign(ICONS, {
    camera: '<path d="M4 8h3l1.6-2.2h6.8L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="3.5"/>',
    compass: '<circle cx="12" cy="12" r="9"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/>',
    chat: '<path d="M4 5h16v11H9l-4 3.5V16H4z"/><path d="M8 9.5h8M8 12.5h5"/>',
    plane: '<path d="M2.5 16.5l19-7.5-4-2.5-5.5 2.2L6.5 5 4.8 6l3.4 4.6-3.7 1.5-2-1.3-1.3.7 1.8 3.4z"/>',
    hotel: '<path d="M3 19V6M3 15h18v4M21 15v-3a3 3 0 0 0-3-3h-7v6"/><circle cx="7" cy="11" r="1.8"/>',
    car: '<path d="M5 16V12l2-4.5h10l2 4.5v4"/><path d="M3.5 16h17v2.5H3.5z"/><circle cx="7.5" cy="13" r=".8"/><circle cx="16.5" cy="13" r=".8"/>',
    train: '<rect x="6" y="3.5" width="12" height="13" rx="3"/><path d="M6 10.5h12M9 20l1.5-3.5M15 20l-1.5-3.5"/><circle cx="9.5" cy="13.5" r=".8"/><circle cx="14.5" cy="13.5" r=".8"/>',
    pin: '<path d="M12 21s-6-5.6-6-11a6 6 0 0 1 12 0c0 5.4-6 11-6 11z"/><circle cx="12" cy="10" r="2.2"/>',
    phone: '<path d="M5 4h3.5l1.7 4.3-2.2 1.4a11 11 0 0 0 6.3 6.3l1.4-2.2L20 15.5V19a1 1 0 0 1-1 1A15 15 0 0 1 4 5a1 1 0 0 1 1-1z"/>',
    mail: '<rect x="3.5" y="5.5" width="17" height="13" rx="1.5"/><path d="M4 7l8 6 8-6"/>',
    people: '<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19.5c.6-3.3 2.8-5.2 5.5-5.2s4.9 1.9 5.5 5.2"/><circle cx="16.8" cy="9.2" r="2.5"/><path d="M15.6 14.5c2.4-.3 4.3 1.3 4.9 4.6"/>',
    cake: '<path d="M4 20h16v-6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2z"/><path d="M4 16c2 1.5 4 1.5 5.3 0 1.4 1.5 4 1.5 5.4 0 1.3 1.5 3.3 1.5 5.3 0M12 12V8.5"/><path d="M12 4.5c.9 1 .9 2 0 2.6-.9-.6-.9-1.6 0-2.6z"/>',
    heart: '<path d="M12 20s-7.5-4.6-7.5-10A4.3 4.3 0 0 1 12 7.3 4.3 4.3 0 0 1 19.5 10c0 5.4-7.5 10-7.5 10z"/>',
    doc: '<path d="M7 3.5h7l4 4V20.5H7z"/><path d="M14 3.5v4h4M9.5 12h6M9.5 15.5h6"/>',
    star: '<path d="M12 4l2.4 5 5.4.6-4 3.7 1.1 5.3L12 16l-4.9 2.6 1.1-5.3-4-3.7 5.4-.6z"/>',
    bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
    repeat: '<path d="M17 3.5l3 3-3 3"/><path d="M4 12v-1.5a4 4 0 0 1 4-4h12M7 20.5l-3-3 3-3"/><path d="M20 12v1.5a4 4 0 0 1-4 4H4"/>',
    chevron: '<path d="M9.5 6l6 6-6 6"/>',
    bag: '<path d="M5 8h14l-1 12.5H6z"/><path d="M9 8V6.5a3 3 0 0 1 6 0V8"/>',
    home: '<path d="M4 11l8-6.5 8 6.5"/><path d="M6 9.5V20h12V9.5M10 20v-5h4v5"/>',
    briefcase: '<rect x="3.5" y="7.5" width="17" height="12" rx="2"/><path d="M9 7.5V5.5h6v2M3.5 12.5h17"/>',
    bulb: '<path d="M9 17h6M10 20.5h4M12 3.5a6 6 0 0 0-3.5 10.9V17h7v-2.6A6 6 0 0 0 12 3.5z"/>'
  });
  function svgEl(name, size) {
    const s = document.createElement('span');
    s.className = 'ic';
    s.innerHTML = '<svg viewBox="0 0 24 24" width="' + (size || 16) + '" height="' + (size || 16) + '" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[name] || '') + '</svg>';
    return s;
  }
  function iconButton(name, text, onClick, cls) {
    const b = button(text, onClick, cls);
    b.prepend(svgEl(name, 15));
    return b;
  }
  // Animated line weather icons (motion is switched off when the phone asks for reduced motion)
  function wxKind(cond) {
    const c = String(cond || '').toLowerCase();
    if (/thunder/.test(c)) return 'storm';
    if (/snow|sleet|grains/.test(c)) return 'snow';
    if (/rain|drizzle|shower/.test(c)) return 'rain';
    if (/fog/.test(c)) return 'fog';
    if (/partly|mostly clear/.test(c)) return 'partly';
    if (/overcast|cloud/.test(c)) return 'cloud';
    return 'sun';
  }
  function wxIcon(cond, size) {
    const k = wxKind(cond);
    const sun = '<g class="wx-rays"><path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4"/></g><circle cx="12" cy="12" r="4.2"/>';
    const cloud = '<path d="M7.5 18.5h9.2a3.8 3.8 0 0 0 .3-7.6 5.2 5.2 0 0 0-10-1A4.3 4.3 0 0 0 7.5 18.5z"/>';
    const small = '<path d="M8 15.5h8a3 3 0 0 0 .3-6 4.2 4.2 0 0 0-8-.8A3.4 3.4 0 0 0 8 15.5z"/>';
    const body = {
      sun: sun,
      partly: '<g class="wx-rays" style="transform-origin:9px 8px"><path d="M9 2.5v1.5M3.5 8H5M5 4l1 1M13 4l-1 1"/></g><circle cx="9" cy="8" r="3"/>' + cloud,
      cloud: cloud,
      rain: small + '<g class="wx-drops"><path d="M9 18.5l-.8 2M13 18.5l-.8 2M17 18.5l-.8 2"/></g>',
      snow: small + '<g class="wx-flakes"><circle cx="9" cy="19.5" r=".7"/><circle cx="13" cy="20.5" r=".7"/><circle cx="16.5" cy="19.2" r=".7"/></g>',
      storm: small + '<path class="wx-bolt" d="M12.5 15.5l-2 3.5h3l-1.8 3.5"/>',
      fog: '<path d="M4 9h16M6 13h12M4 17h16"/>'
    }[k];
    const span = document.createElement('span');
    span.className = 'wx-ic wx-' + k;
    span.innerHTML = '<svg viewBox="0 0 24 24" width="' + (size || 22) + '" height="' + (size || 22) + '" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + body + '</svg>';
    return span;
  }

  const VIEWS = {
    home: { label: 'Home' },
    today: { label: 'Today' }, upcoming: { label: 'Upcoming' }, waiting: { label: 'Waiting on' },
    weather: { label: 'Weather & wear' }, settings: { label: 'Settings' },
    week: { label: 'Week ahead' }, search: { label: 'Search' }, help: { label: 'Help & tips' },
    tomorrow: { label: 'Tomorrow' }, maintenance: { label: 'Maintenance' }, decisions: { label: 'Decisions' },
    calendar: { label: 'Calendar' }, trips: { label: 'Trips' }, memory: { label: 'Memory' }, people: { label: 'People' }, destinations: { label: 'Saved destinations' }, done: { label: 'Done' }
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
    b.className = 'tile card accent' + (opts.wide ? ' wide' : '') + (opts.alert ? ' alert' : '');
    b.addEventListener('click', opts.onClick || (() => go(view)));
    const top = document.createElement('div'); top.className = 'tile-top';
    top.append(icon(view));
    if (opts.count !== undefined && opts.count !== null && opts.count !== '') {
      const n = document.createElement('span'); n.className = 'tile-count'; n.textContent = opts.count; top.append(n);
    }
    const label = document.createElement('span'); label.className = 'tile-label'; label.textContent = opts.label || VIEWS[view].label;
    const sub = document.createElement('span'); sub.className = 'tile-sub'; sub.textContent = opts.sub || '';
    b.append(top, label, sub);
    return b;
  }

  // ---------- Home: hero dial, merged today/weather card, contextual tiles, compact list ----------
  function arc(r, pct, cls) {
    const c = 2 * Math.PI * r, p = Math.max(0, Math.min(1, pct));
    return '<circle class="' + cls + '" cx="70" cy="70" r="' + r + '" stroke-dasharray="' + c.toFixed(1) + '" stroke-dashoffset="' + (c * (1 - p)).toFixed(1) + '" transform="rotate(-90 70 70)"/>';
  }
  function heroDial(d) {
    const now = new Date();
    const dayPct = (now.getHours() + now.getMinutes() / 60 - 6) / 17;          // 6am → 11pm
    const doneToday = tasks.filter(t => t.status === 'done' && t.completedAt && localDate(new Date(t.completedAt)) === today).length;
    const total = doneToday + d.todayList.length;
    const taskPct = total ? doneToday / total : 0;
    const wrap = elx('button', 'dial' + (health.ok ? '' : ' issue'));
    wrap.type = 'button';
    wrap.setAttribute('aria-label', health.ok ? 'Today: ' + doneToday + ' of ' + total + ' done' : 'Wilma needs attention');
    const temp = weather && weather.current ? weather.current.temp + '°' : '';
    wrap.innerHTML = '<svg viewBox="0 0 140 140" class="dial-svg" aria-hidden="true">' +
      '<circle class="dial-track" cx="70" cy="70" r="62"/>' + arc(62, dayPct, 'dial-day') +
      '<circle class="dial-track2" cx="70" cy="70" r="51"/>' + arc(51, taskPct, 'dial-tasks') +
      '<circle class="dial-core" cx="70" cy="70" r="38"/></svg>';
    const center = elx('div', 'dial-center');
    if (weather && weather.current) center.append(wxIcon(weather.current.conditions, 20));
    center.append(elx('div', 'dial-temp', temp || (total ? doneToday + '/' + total : '—')));
    center.append(elx('div', 'dial-sub', health.ok ? (total ? doneToday + ' of ' + total + ' done' : 'clear day') : 'attention'));
    wrap.append(center);
    wrap.addEventListener('click', () => {
      if (!health.ok) showStatus(majorIssues().map(i => i.label + ': ' + i.message).join(' · '), true);
      else go('today');
    });
    return wrap;
  }
  function nextEventLine() {
    const nowMs = Date.now();
    const next = (events || []).find(e => e.date === today && !e.allDay && new Date(e.end || e.start).getTime() > nowMs);
    if (!next) {
      const tmr = (events || []).find(e => e.date > today);
      return tmr ? 'Next: ' + fmtDate(tmr.date) + (tmr.time ? ' ' + tmr.time : '') + ' · ' + tmr.title : 'Nothing else scheduled today';
    }
    const mins = Math.round((new Date(next.start).getTime() - nowMs) / 60000);
    const when = mins <= 0 ? 'now' : mins < 60 ? 'in ' + mins + ' min' : 'in ' + Math.floor(mins / 60) + 'h ' + (mins % 60 ? (mins % 60) + 'm' : '');
    return next.time + ' · ' + next.title + ' · ' + when.trim();
  }
  // ----- Home helpers -----
  // Quick-action chips: one tap for the things done most often
  function quickChips() {
    const row = elx('div', 'qchips');
    const chip = (txt, fn, cls) => { const b = elx('button', 'qchip' + (cls ? ' ' + cls : ''), txt); b.type = 'button'; b.addEventListener('click', fn); row.append(b); };
    const askWith = (text) => { askInput.value = text; askInput.focus(); expandAsk(); fitAsk(); try { askInput.setSelectionRange(text.length, text.length); } catch (e) { /* ignore */ } };
    chip('+ Task', () => $('#moreBtn').click());
    chip('⏰ Remind me', () => askWith('Remind me to  at '));
    const trip = (trips || []).find(t => t.startDate <= today && (t.endDate || t.startDate) >= today);
    if (trip) chip('🅿️ Parking spot', () => {
      const v = prompt('Where did you park?' + (trip.parking ? ' (now: ' + trip.parking + ')' : ''), trip.parking || '');
      if (v === null) return;
      trip.parking = v.trim(); trip.parkedAt = v.trim() ? new Date().toISOString() : '';
      showStatus(v.trim() ? 'Parking saved: ' + v.trim() + '.' : 'Parking cleared.');
      saveInBackground('tripParking', { id: trip.id, spot: v.trim() }); render();
    });
    chip('🎁 Gift idea', () => askWith('Gift idea for '));
    chip('🧠 Remember', () => askWith('Remember that '));
    return row;
  }

  // The single most useful task right now: overdue first, then a timed task that's close, then focus/priority
  function nowPick(d) {
    const nowM = nowHM();
    const cand = d.todayList.filter(t => t.status === 'open');
    const rank = (t) => {
      if (t.due && t.due < today) return 0;
      if (t.dueTime && t.due === today) { return t.dueTime <= nowM ? 1 : (minsUntil(t.dueTime) <= 90 ? 2 : 5); }
      if (t.focus) return 3;
      if (t.priority === 'high') return 4;
      return 6;
    };
    return cand.slice().sort((a, b) => (rank(a) - rank(b)) || sortTasks(a, b))[0] || null;
  }
  function minsUntil(hm) { const [h, m] = hm.split(':').map(Number); const n = new Date(); return (h * 60 + m) - (n.getHours() * 60 + n.getMinutes()); }

  function nowCard(d, overdue) {
    const card = elx('section', 'card now-card accent');
    const top = nowPick(d);
    const headline = briefing && briefing.data && briefing.date === today ? briefing.data.headline : '';
    if (!top) {
      card.append(elx('div', 'nc-label', 'Now'), elx('h3', 'nc-title', 'Nothing due right now'));
      card.append(elx('p', 'nc-meta', headline || (d.upcoming.length ? 'Next up: ' + d.upcoming[0].title + (d.upcoming[0].due ? ' · ' + fmtDate(d.upcoming[0].due) : '') : 'Enjoy the space.')));
    } else {
      const late = top.due && top.due < today;
      const timed = top.dueTime && top.due === today;
      const label = late ? 'Next up · overdue' : timed ? (top.dueTime <= nowHM() ? 'Now · was ' + fmtClock(top.dueTime) : 'Next up · ' + fmtClock(top.dueTime)) : top.focus ? 'Next up · focus' : 'Next up';
      card.classList.add(late || (timed && top.dueTime <= nowHM()) ? 'k-late' : 'k-task');
      card.append(elx('div', 'nc-label', label));
      const title = elx('h3', 'nc-title', top.title); card.append(title);
      const meta = [];
      if (late) meta.push('Due ' + fmtDate(top.due));
      if (top.details) meta.push(String(top.details).slice(0, 110));
      if (meta.length) card.append(elx('p', 'nc-meta', meta.join(' · ')));
      const btns = elx('div', 'nc-btns');
      const done = elx('button', 'primary', '✓ Done'); done.type = 'button';
      done.addEventListener('click', () => { card.classList.add('completing'); setTimeout(() => act('complete', top.id, {}, 'Task complete.'), 300); });
      const later = elx('button', 'ghost', 'Tomorrow'); later.type = 'button';
      later.addEventListener('click', () => act('update', top.id, { snoozeUntil: addDays(today, 1), focus: false }, 'Snoozed until tomorrow.'));
      const open = elx('button', 'ghost', 'Open'); open.type = 'button';
      open.addEventListener('click', () => { expanded.add(top.id); go('today'); });
      btns.append(done, later, open); card.append(btns);
    }
    const more = d.todayList.length - (top ? 1 : 0);
    const foot = elx('div', 'nc-foot');
    const all = elx('button', 'linkish', (overdue.length ? overdue.length + ' overdue · ' : '') + (more > 0 ? '+' + more + ' more today' : 'All tasks') + ' →'); all.type = 'button';
    all.addEventListener('click', () => go('today')); foot.append(all);
    const wearToday = weather && (weather.wear && weather.wear.days ? weather.wear.days.find(x => x.date === today) : weather.wear);
    if (wearToday && wearToday.cat) {
      const wx = elx('button', 'linkish nc-wear'); wx.type = 'button'; wx.addEventListener('click', () => go('weather'));
      wx.append(wearLine(wearToday)); foot.append(wx);
    } else if (weather && weather.needsLocation) {
      const wx = elx('button', 'linkish nc-wear', 'Set your location for weather and what to wear →'); wx.type = 'button'; wx.addEventListener('click', () => go('weather')); foot.append(wx);
    }
    card.append(foot);
    return card;
  }

  // One line from now through tomorrow: timed and untimed tasks, calendar events, travel and the evening wind-down
  function dayTimeline(d) {
    const nowMs = Date.now();
    const tmr = addDays(today, 1);
    const items = [];
    const skip = nowPick(d);   // already on the Now card
    const at = (date, hm) => new Date(date + 'T' + (hm || '00:00') + ':00').getTime();
    // tasks
    tasks.filter(t => t.status === 'open' && !snoozed(t) && t.due && t.due <= tmr && !(skip && skip.id === t.id)).forEach(t => {
      if (t.dueTime && t.due >= today) items.push({ ms: at(t.due, t.dueTime), day: t.due, time: fmtClock(t.dueTime), title: t.title, kind: 'task', id: t.id });
      else if (t.due <= today) items.push({ ms: null, day: today, time: t.due < today ? 'late' : 'today', title: t.title, kind: t.due < today ? 'late' : 'task', id: t.id });
    });
    // events
    (events || []).filter(e => e.date === today || e.date === tmr).forEach(e => {
      if (e.allDay) items.push({ ms: null, day: e.date, time: 'all day', title: e.title, kind: /^[✈🏨🚗🚆]/u.test(e.title) ? 'travel' : 'event', ev: e, allDay: true });
      else { const end = new Date(e.end || e.start).getTime(); if (end > nowMs) items.push({ ms: new Date(e.start).getTime(), day: e.date, time: e.time, title: e.title, kind: /^[✈🏨🚗🚆]/u.test(e.title) ? 'travel' : 'event', ev: e }); }
    });
    // flights / trains from trips (when they aren't already on the calendar list)
    (trips || []).forEach(tr => (tr.segments || []).forEach(sg => {
      if (!sg.startTime || (sg.startDate !== today && sg.startDate !== tmr)) return;
      const ms = at(sg.startDate, sg.startTime);
      if (ms < nowMs || items.some(x => x.kind === 'travel' && x.ms === ms)) return;
      items.push({ ms, day: sg.startDate, time: fmtClock(sg.startTime), title: sg.title, kind: 'travel', trip: true });
    }));
    // wind-down
    const eh = Number(evening && evening.hour) || 20;
    const wd = at(today, ('0' + eh).slice(-2) + ':00');
    if (wd > nowMs) items.push({ ms: wd, day: today, time: fmtClock(('0' + eh).slice(-2) + ':00'), title: 'Wind-down · prep tomorrow', kind: 'wind', view: 'tomorrow' });
    // birthdays today / tomorrow
    (memory && memory.upcoming || []).filter(m => m.inDays <= 1).forEach(m => items.push({ ms: null, day: m.inDays ? tmr : today, time: m.inDays ? 'tmrw' : 'today', title: (m.kind === 'birthday' ? '🎂 ' : '📌 ') + (m.display || m.subject), kind: 'people', view: 'people' }));
    if (!items.length) return null;
    const order = (x) => x.day + (x.ms === null ? (x.allDay ? '0' : '1') : '2' + String(x.ms).padStart(15, '0'));
    items.sort((a, b) => order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0);
    const card = elx('section', 'card timeline');
    const head = elx('div', 'tl-head');
    head.append(elx('span', 'lbl', 'Rest of today → tomorrow'));
    const cal = elx('button', 'linkish', 'Today →'); cal.type = 'button'; cal.addEventListener('click', () => go('today')); head.append(cal);
    card.append(head);
    const ol = elx('ol', 'tl');
    let nowPlaced = false, dayShown = today;
    const max = 9;
    items.slice(0, max).forEach(x => {
      if (x.day !== dayShown) { ol.append(elx('li', 'tl-day', 'Tomorrow · ' + fmtDate(x.day))); dayShown = x.day; }
      if (!nowPlaced && x.day === today && x.ms !== null && x.ms > nowMs) { ol.append(elx('li', 'tl-now', 'now')); nowPlaced = true; }
      const li = elx('li', 'tl-item k-' + x.kind);
      li.append(elx('span', 'tl-time', x.time), elx('span', 'tl-dot'));
      const tt = elx('button', 'tl-title', x.title + (x.ev && x.ev.drive && !x.allDay ? ' · 🚗 leave ' + x.ev.drive.leaveBy : '')); tt.type = 'button';
      tt.addEventListener('click', () => { if (x.ev) openEvent(x.ev); else if (x.id) { expanded.add(x.id); go(x.day === today ? 'today' : 'upcoming'); } else go(x.view || (x.trip ? 'trips' : 'calendar')); });
      li.append(tt); ol.append(li);
    });
    if (!nowPlaced && dayShown === today) ol.append(elx('li', 'tl-now', 'now'));
    if (items.length > max) ol.append(elx('li', 'tl-more', '+' + (items.length - max) + ' more'));
    card.append(ol);
    return card;
  }

  function renderHome(list, d) {
    if (events === null) loadEvents();
    if (memory === null) loadMemory();
    if (trips === null) loadTrips();
    if (evening === null) loadEvening();
    if (weather === null) loadWeather();
    if (maint === null) loadMaint();
    if (weekly === undefined) loadWeekly();
    const overdue = d.todayList.filter(t => t.due && t.due < today);

    // 0. Quick actions: one tap for the things you do most
    list.append(quickChips());

    // 1. Hero: dial + greeting + next event
    const hero = elx('section', 'hero');
    hero.append(heroDial(d));
    const ht = elx('div', 'hero-text');
    ht.append(elx('h1', 'hero-greet', greeting()));
    const dateTxt = new Date().toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
    const wxTxt = weather && weather.current ? ' · ' + weather.current.temp + '° ' + String(weather.current.conditions || '').toLowerCase() : '';
    const hd = elx('p', 'hero-date', dateTxt + wxTxt);
    if (wxTxt) { hd.classList.add('tappable'); hd.addEventListener('click', () => go('weather')); }
    ht.append(hd);
    const ne = elx('p', 'hero-next'); ne.append(svgEl('calendar', 14), document.createTextNode(' ' + nextEventLine()));
    ne.addEventListener('click', () => go('calendar'));
    ht.append(ne);
    hero.append(ht);
    list.append(hero);

    // 2. "Now" card: the one thing that matters most right now, with one-tap actions
    list.append(nowCard(d, overdue));

    // 2b. Day timeline: the rest of today through tomorrow, tasks + events + travel + wind-down in one line
    const tl = dayTimeline(d);
    if (tl) list.append(tl);

    // 3. Contextual tiles: only what needs you now
    const tiles = [];
    const shown = {};
    const nowLocal = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    const dueTexts = texts.filter(x => x.status === 'notified' || (x.sendAt && x.sendAt <= nowLocal));
    if (dueTexts.length) tiles.push(tile('decisions', { label: 'Texts to send', count: dueTexts.length, sub: dueTexts[0].person + (dueTexts[0].reason ? ' · ' + dueTexts[0].reason : ''),
      onClick: () => openText(dueTexts[0]) }));
    if (tiles.length) tiles[0].querySelector('.tile-icon').innerHTML = svgEl('chat', 23).innerHTML;
    const decisionsOpen = tasks.filter(t => t.status !== 'done' && t.needsDecision).sort(sortTasks);
    if (decisionsOpen.length) { shown.decisions = 1; tiles.push(tile('decisions', { count: decisionsOpen.length, alert: decisionsOpen.some(t => t.due && t.due <= today), sub: decisionsOpen[0].title })); }
    const isEvening = new Date().getHours() >= 17;
    const prep = evening && evening.prep && evening.prep.date > today ? evening.prep : null;
    if (isEvening) { shown.tomorrow = 1; tiles.push(tile('tomorrow', { sub: prep ? prep.data.headline : 'Tap to prepare tomorrow' })); }
    const pending = weekly ? (weekly.data.stale || []).filter(x => !(weekly.triaged || {})[x.taskId]).length : 0;
    const dow = new Date().getDay();
    if (weekly && (pending || dow === 0 || dow === 1)) { shown.week = 1; tiles.push(tile('week', { count: pending || '', alert: pending > 0, sub: (pending ? pending + ' to triage · ' : '') + weekly.data.overview })); }
    const nextTrip = (trips || []).filter(t => (t.endDate || t.startDate) >= today)[0];
    const tripIn = nextTrip ? daysBetween(today, nextTrip.startDate) : 99;
    if (nextTrip && tripIn <= 7) { shown.trips = 1; tiles.push(tile('trips', { count: tripIn > 0 ? tripIn + 'd' : '', sub: (tripIn <= 0 && nextTrip.parking) ? 'Parked: ' + nextTrip.parking : nextTrip.name.replace(/^Trip to /, '') + (tripIn > 1 ? ' · in ' + tripIn + ' days' : tripIn === 1 ? ' · tomorrow' : ' · underway') })); }
    const soonDate = memory && memory.upcoming && memory.upcoming.find(m => m.inDays <= 3);
    if (soonDate) { shown.memory = 1; tiles.push(tile('memory', { label: soonDate.kind === 'birthday' ? 'Birthday' : soonDate.kind === 'anniversary' ? 'Anniversary' : 'Coming up',
      sub: (soonDate.display || soonDate.subject) + (soonDate.inDays === 0 ? ' · today' : ' · in ' + soonDate.inDays + ' day' + (soonDate.inDays === 1 ? '' : 's')) })); }
    const maintDue = maint && maint.items ? maint.items.filter(i => i.due && daysBetween(today, i.due) <= 7) : [];
    if (maintDue.length) { shown.maintenance = 1; tiles.push(tile('maintenance', { count: maintDue.length, alert: maintDue.some(i => i.due < today), sub: maintDue[0].title })); }
    if (tiles.length) {
      const grid = elx('div', 'tiles');
      if (tiles.length % 2 === 1) tiles[0].classList.add('wide');
      tiles.forEach(t => grid.append(t));
      list.append(grid);
    }

    // 4. Everything else: an icon grid (contextual tiles above cover what needs you now)
    const doneWeek = tasks.filter(t => t.status === 'done' && (t.completedAt || '') >= new Date(Date.now() - 7 * 864e5).toISOString()).length;
    const ppl = memory && memory.people || [];
    const cells = [
      ['today', 'Today', d.todayList.length, overdue.length > 0],
      ['upcoming', 'Upcoming', d.upcoming.length + d.todayList.length, overdue.length > 0],
      ['calendar', 'Calendar', events ? events.filter(e => e.date === today).length : ''],
      ['trips', 'Trips', nextTrip && tripIn <= 30 ? (tripIn > 0 ? tripIn + 'd' : '•') : ''],
      ['people', 'People', ''],
      ['memory', 'Memory', ''],
      ['weather', 'Wear', ''],
      ['done', 'Done', doneWeek || ''],
      ['waiting', 'Waiting', d.waiting.length],
      ['week', 'Week', shown.week ? '' : pending],
      ['tomorrow', 'Tomorrow', ''],
      ['maintenance', 'Upkeep', shown.maintenance ? '' : (maintDue.length || '')]
    ];
    if (decisionsOpen.length && !shown.decisions) cells.push(['decisions', 'Decide', decisionsOpen.length]);
    if (ppl.length && !shown.memory) { const nb = ppl.filter(p => p.birthday && p.birthday.inDays <= 7)[0]; if (nb) cells[4][2] = '🎂'; }
    const grid = elx('nav', 'icon-grid'); grid.setAttribute('aria-label', 'Sections');
    cells.forEach(([view, label, count, alert]) => {
      const b = elx('button', 'ig-cell k-' + view + (alert ? ' alert' : '')); b.type = 'button';
      b.addEventListener('click', () => go(view));
      b.append(svgEl(view, 22), elx('span', 'ig-label', label));
      if (count !== '' && count !== 0 && count !== undefined && count !== null) b.append(elx('span', 'ig-count', String(count)));
      b.setAttribute('aria-label', label + (count ? ' (' + count + ')' : ''));
      grid.append(b);
    });
    list.append(grid);

    const foot = elx('p', 'home-foot');
    const hb = elx('button', 'ghost small', 'Help & tips'); hb.type = 'button'; hb.addEventListener('click', () => go('help'));
    foot.append(hb);
    list.append(foot);
  }

  // ---------- Weather & what to wear ----------
  async function loadWeather() {
    weather = weather || { loading: true };
    try { weather = await api('weather'); } catch (err) { weather = { error: err.message }; }
    if (tab === 'weather' || tab === 'home' || tab === 'tomorrow') bgRender();
  }

  const DAY_LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
  const elx = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

  // ----- What to wear: one category per day, learned from the user's ratings -----
  const WEAR = {
    shorts: { icon: 'shorts', label: 'Shorts' }, light: { icon: 'jacket', label: 'Light outerwear' }, bundle: { icon: 'bundle', label: 'Bundle up' }
  };
  const WEAR_FLAG = { sun: { label: 'Bright/sunny' }, rain: { label: 'Rainy' }, snow: { label: 'Ice/snow' } };
  // Compact read-only line: [icon] Light outerwear · 52°/38° [flags]
  function wearLine(d) {
    const s = elx('span', 'wear-line');
    const w = WEAR[d.cat]; if (!w) return s;
    s.append(svgEl(w.icon, 16), document.createTextNode(' ' + w.label + (d.high !== undefined ? ' · ' + d.high + '°/' + d.low + '°' : '')));
    (d.flags || []).forEach(f => { const ic = svgEl(f, 15); ic.classList.add('wf-' + f); ic.title = WEAR_FLAG[f].label; s.append(document.createTextNode(' '), ic); });
    return s;
  }
  function wearDayLabel(date) {
    if (date === today) return 'Today';
    if (date === addDays(today, 1)) return 'Tomorrow';
    if (date === addDays(today, -1)) return 'Yesterday';
    return new Date(date + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'numeric', day: 'numeric' });
  }
  let wearSaving = 0;
  async function rateWear(d, change) {
    // Optimistic: show the change now, then take Wilma's re-projected days
    if (change.cat !== undefined) { if (change.cat) { d.cat = change.cat; d.rated = true; d.projected = false; } else { d.rated = false; d.projected = true; } }
    if (change.flags !== undefined) { d.flags = change.flags === null ? (d.autoFlags || []) : change.flags; d.flagsEdited = change.flags !== null; }
    render();
    wearSaving++;
    try {
      const r = await api('wearRate', Object.assign({ date: d.date }, change));
      if (--wearSaving === 0 && weather) { delete r.ok; weather.wear = r; render(); }
      showStatus(change.cat === '' ? 'Back to Wilma\'s guess.' : 'Saved. Wilma updated the other days.');
    } catch (err) { wearSaving--; showStatus(err.message, true); if (weather) { weather = null; render(); } }
  }
  function wearRow(d) {
    const row = elx('div', 'wear-row' + (d.date === today ? ' is-today' : '') + (d.past ? ' is-past' : ''));
    const info = elx('div', 'wr-info');
    info.append(elx('div', 'wr-day', wearDayLabel(d.date)));
    const t = elx('div', 'wr-temp'); t.append(wxIcon(d.conditions, 15), document.createTextNode(' ' + d.high + '°/' + d.low + '°'));
    t.title = d.conditions + ' · feels ' + d.feelsLow + '–' + d.feelsHigh + '°' + (d.rainChance !== null && d.rainChance !== undefined ? ' · ' + d.rainChance + '% precip' : '');
    info.append(t);
    const seg = elx('div', 'wr-cats'); seg.setAttribute('role', 'radiogroup'); seg.setAttribute('aria-label', 'What to wear ' + wearDayLabel(d.date));
    Object.keys(WEAR).forEach(c => {
      const on = d.cat === c;
      const b = elx('button', 'wr-cat' + (on ? (d.rated ? ' rated' : ' projected') : '')); b.type = 'button';
      b.append(svgEl(WEAR[c].icon, 20));
      b.title = WEAR[c].label + (on ? (d.rated ? ' (your rating: tap to clear)' : ' (Wilma\'s guess: tap to confirm)') : '');
      b.setAttribute('aria-label', b.title); b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(on));
      b.addEventListener('click', () => rateWear(d, { cat: on && d.rated ? '' : c }));
      seg.append(b);
    });
    const flags = elx('div', 'wr-flags');
    Object.keys(WEAR_FLAG).forEach(f => {
      const on = (d.flags || []).indexOf(f) >= 0;
      const b = elx('button', 'wr-flag wf-' + f + (on ? ' on' : '')); b.type = 'button';
      b.append(svgEl(f, 16));
      b.title = WEAR_FLAG[f].label + (on ? ' (tap to remove)' : ' (tap to add)');
      b.setAttribute('aria-label', b.title); b.setAttribute('aria-pressed', String(on));
      b.addEventListener('click', () => {
        const next = Object.keys(WEAR_FLAG).filter(x => x === f ? !on : (d.flags || []).indexOf(x) >= 0);
        const auto = Object.keys(WEAR_FLAG).filter(x => (d.autoFlags || []).indexOf(x) >= 0);
        rateWear(d, { flags: next.join() === auto.join() ? null : next });
      });
      flags.append(b);
    });
    row.append(info, seg, flags);
    return row;
  }
  function wearCard(wear) {
    const card = elx('section', 'card wear-card');
    const head = elx('div', 'briefing-head');
    head.append(elx('h3', '', 'What to wear'));
    card.append(head);
    const m = wear.model || {};
    const learn = elx('p', 'muted wear-learn');
    learn.textContent = m.learned
      ? 'Learned from ' + m.n + ' rating' + (m.n === 1 ? '' : 's') + ': shorts at ' + m.b + '°+, bundle up below ' + m.a + '° (feels-like). Every tap re-tunes the rest.'
      : 'Tap an icon to rate a day. Wilma learns where your shorts, light jacket and bundle-up days start and projects the rest (starting guess: shorts at ' + m.b + '°+, bundle up below ' + m.a + '°).';
    card.append(learn);
    const legend = elx('div', 'wear-legend');
    const k1 = elx('span', 'wl-key'); k1.append(elx('i', 'wl-proj'), document.createTextNode(' Wilma\'s guess'));
    const k2 = elx('span', 'wl-key'); k2.append(elx('i', 'wl-rated'), document.createTextNode(' Your rating'));
    const k3 = elx('span', 'wl-key'); k3.append(svgEl('sun', 13), svgEl('rain', 13), svgEl('snow', 13), document.createTextNode(' Flags (tap to fix)'));
    legend.append(k1, k2, k3); card.append(legend);
    const days = wear.days || [];
    const past = days.filter(d => d.past).slice(-3);
    if (past.length) {
      const ex = elx('details', 'wear-past');
      ex.append(elx('summary', 'muted', 'Earlier days (rate how they actually felt)'));
      past.forEach(d => ex.append(wearRow(d)));
      card.append(ex);
    }
    days.filter(d => !d.past).forEach(d => card.append(wearRow(d)));
    return card;
  }

  function renderWeather(list) {
    const el = elx;
    if (weather === null || weather.loading) { skeleton(list); if (weather === null) loadWeather(); return; }
    if (weather.fromHome) { weather.fromHome = false; loadWeather(); }   // fetch the full day list
    if (weather.error) { list.append(el('p', 'status err', weather.error)); }
    const prefs = weather.prefs || {};
    const locs = prefs.locations || [];

    // Where are you today?
    if (locs.length > 1) {
      const bar = el('div', 'wx-where');
      bar.append(el('span', 'b-title', 'Today:'));
      locs.forEach(l => {
        const on = (weather.todayIds || []).indexOf(l.id) >= 0;
        const b = el('button', 'chip' + (on ? ' on' : ''), l.name); b.prepend(svgEl(l.type === 'work' ? 'briefcase' : 'home', 13)); if (l.type === 'wfh') b.append(document.createTextNode(' · WFH'));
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
      big.append(wxIcon(weather.current.conditions, 46), el('span', 'wx-temp', weather.current.temp + '°'));
      const info = el('div', 'wx-info');
      info.append(el('div', 'wx-cond', weather.current.conditions));
      info.append(el('div', 'muted', 'Feels like ' + weather.current.feels + '° · wind ' + weather.current.wind + (weather.unit === 'C' ? ' km/h' : ' mph')));
      info.append(el('div', 'muted', 'Today H ' + weather.today.high + '° L ' + weather.today.low + '° · ' + (weather.today.rainChance || 0) + '% chance of ' + (weather.today.snow > 0 ? 'snow' : 'rain')));
      info.append(el('div', 'b-time', (primary.type === 'work' ? 'Work · ' : primary.type === 'wfh' ? 'Working from home · ' : '') + (primary.name || '') + (weather.today.sunset ? ' · sunset ' + weather.today.sunset : '')));
      now.append(big, info);
      const parts = el('div', 'wx-parts');
      (weather.today.parts || []).forEach(p => {
        const c = el('div', 'wx-part');
        c.append(el('div', 'b-title', p.label), wxIcon(p.conditions, 24), el('div', 'wx-part-temp', p.temp + '°'),
          el('div', 'muted', 'feels ' + p.feels + '°'), el('div', 'muted', p.rainChance + '% rain'));
        parts.append(c);
      });
      now.append(parts);
      list.append(now);

      // Other locations today
      (weather.locations || []).slice(1).forEach(l => {
        const c = el('section', 'card wx-other-loc');
        if (l.error) { c.append(el('p', 'muted', l.name + ': weather unavailable')); list.append(c); return; }
        c.append(el('div', 'b-time', (l.type === 'work' ? 'Work · ' : l.type === 'wfh' ? 'WFH · ' : '') + l.name));
        const lp = el('p', 'wx-loc-line'); lp.append(wxIcon(l.current.conditions, 18), document.createTextNode(' ' + l.current.temp + '° now (feels ' + l.current.feels + '°) · H ' + l.today.high + '° L ' + l.today.low + '° · ' + (l.today.rainChance || 0) + '% rain')); c.append(lp);
        list.append(c);
      });

      if (weather.wear && weather.wear.days) list.append(wearCard(weather.wear));
      else if (weather.wearError) list.append(el('p', 'status err', weather.wearError));
    }

    list.append(weatherSettings(prefs));
  }

  // ----- Weather settings: locations (personal / work), units, comfort -----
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
      <p class="muted small">"I usually feel" sets Wilma's starting guess; your day ratings take over from there. What to wear uses your first location.</p>
      <div class="sheet-actions"><span class="spacer"></span><button class="primary" type="submit">Save</button></div>`;
    const f = form.elements;
    f.unit.value = prefs.unit || 'F'; f.runs.value = prefs.runs || 'neutral';
    const locBox = form.querySelector('.wx-locs');
    const drawLocs = () => {
      locBox.replaceChildren();
      if (!locs.length) locBox.append(el('p', 'muted', 'No locations yet — add your home first.'));
      locs.forEach((l, i) => {
        const card = el('div', 'wx-loc-card');
        const top = el('div', 'wx-loc-top');
        const name = el('input'); name.value = l.name; name.maxLength = 100; name.addEventListener('input', () => { l.name = name.value; });
        const type = el('select'); type.innerHTML = '<option value="personal">Personal</option><option value="work">Work</option><option value="wfh">Work from home</option>'; type.value = l.type || 'personal';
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
        await api('weatherPrefs', { unit: f.unit.value, runs: f.runs.value, locations: locs });
        showStatus('Saved. Updating your forecast…');
        weather = null; render();
      } catch (err) { showStatus(err.message, true); }
    });
    pf.append(form);
    return pf;
  }

  // ---------- Tomorrow (evening wind-down) ----------
  function fmtHour(h) { h = Number(h) || 20; return new Date(2000, 0, 1, h).toLocaleTimeString([], { hour: 'numeric' }); }
  async function loadEvening() {
    evening = evening || { loading: true };
    try { evening = await api('evening'); } catch (err) { evening = { prep: null, hour: 20, error: err.message }; }
    if (tab === 'tomorrow' || tab === 'home') bgRender();
  }
  // Tonight's bag / tonight lists: tick, edit (✎), remove (×) or add. Removed items teach Wilma what not to suggest.
  function checklist(card, title, prep, listKey, key) {
    const items = prep.data[listKey] = prep.data[listKey] || [];
    const head = elx('div', 'cl-head');
    head.append(elx('h4', 'b-title', title));
    const save = (removed) => saveInBackground('eveningEdit', { list: listKey, items: items.slice(), removed: removed ? [removed] : [] });
    const add = elx('button', 'ghost small', '+ Add'); add.type = 'button';
    add.addEventListener('click', () => {
      const v = (prompt('Add to "' + title + '"') || '').trim();
      if (!v) return;
      items.push(v.slice(0, 200)); save(); render();
    });
    head.append(add);
    card.append(head);
    let ticks = {};
    try { ticks = JSON.parse(localStorage.getItem(key) || '{}'); } catch (e) { /* storage unavailable */ }
    const keepTicks = () => { try { localStorage.setItem(key, JSON.stringify(ticks)); } catch (e) { /* ignore */ } };
    if (!items.length) card.append(elx('p', 'muted small cl-empty', 'Nothing here.'));
    items.forEach((it, i) => {
      const row = elx('div', 'cl-row');
      const lab = elx('label', 'check pack-item' + (ticks[it] ? ' done' : ''));
      const cb = elx('input'); cb.type = 'checkbox'; cb.checked = !!ticks[it];
      cb.addEventListener('change', () => { ticks[it] = cb.checked; lab.classList.toggle('done', cb.checked); keepTicks(); });
      lab.append(cb, document.createTextNode(it));
      const ed = elx('button', 'cl-btn', '✎'); ed.type = 'button'; ed.title = 'Edit'; ed.setAttribute('aria-label', 'Edit: ' + it);
      ed.addEventListener('click', () => {
        const v = prompt('Edit', it);
        if (v === null) return;
        const t = v.trim().slice(0, 200);
        if (!t) { items.splice(i, 1); save(it); render(); showStatus('Removed. Wilma won\'t suggest that again.'); return; }
        if (t === it) return;
        if (ticks[it]) { ticks[t] = true; delete ticks[it]; keepTicks(); }
        items[i] = t; save(); render();
      });
      const del = elx('button', 'chip-x cl-btn', '×'); del.type = 'button'; del.title = 'Not relevant: remove'; del.setAttribute('aria-label', 'Remove: ' + it);
      del.addEventListener('click', () => { items.splice(i, 1); save(it); render(); showStatus('Removed. Wilma won\'t suggest that again.'); });
      row.append(lab, ed, del);
      card.append(row);
    });
  }
  // What to wear tomorrow: the live day (tap to adjust) once the forecast is loaded, else last night's snapshot
  let tomorrowWearTried = false;
  function tomorrowWear(list, date, snap) {
    const live = weather && weather.wear && weather.wear.days ? weather.wear.days.find(x => x.date === date) : null;
    if (!live && !tomorrowWearTried && (weather === null || (!weather.loading && !weather.needsLocation && !(weather.wear && weather.wear.days)))) {
      tomorrowWearTried = true; if (weather) weather.fromHome = false; loadWeather();   // once: fills in the live row
    }
    if (!live && !snap) return;
    const o = elx('section', 'card wear-card');
    o.append(elx('h3', '', 'What to wear'));
    if (live) o.append(wearRow(live)); else { const p = elx('p', 'b-headline'); p.append(wearLine(snap)); o.append(p); }
    list.append(o);
  }
  function renderTomorrow(list) {
    const el = elx;
    if (evening === null || evening.loading) { skeleton(list); if (evening === null) loadEvening(); return; }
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
      tomorrowWear(list, addDays(today, 1), null);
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
      if (prep.weather) c.append(el('p', 'muted', prep.weather.conditions + ' · H ' + prep.weather.high + '° L ' + prep.weather.low + '° · ' +
        (prep.weather.rainChance || 0) + '% rain' + (prep.weather.locations && prep.weather.locations.length ? ' · ' + prep.weather.locations.join(' → ') : '')));
      list.append(c);

      tomorrowWear(list, prep.date, prep.wear);

      const k = el('section', 'card');
      checklist(k, 'Pack your bag', prep, 'bag', 'wilma.bag.' + prep.date);
      checklist(k, 'Tonight', prep, 'tonight', 'wilma.tonight.' + prep.date);
      if (d.dueTomorrow && d.dueTomorrow.length) {
        k.append(el('h4', 'b-title', 'Due tomorrow'));
        const dl = el('ul', 'b-list'); d.dueTomorrow.forEach(t => dl.append(el('li', '', t))); k.append(dl);
      }
      if (k.childNodes.length) list.append(k);
    }

    // Brain dump
    const bd = el('section', 'card brain');
    bd.append(el('h3', 'b-title', 'Brain dump'));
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
  const MAINT_CAT = { home: 'Home', car: 'Car', health: 'Health', pets: 'Pets', finance: 'Finance', personal: 'Personal' };
  async function loadMaint() {
    maint = maint || { loading: true };
    try { maint = await api('maintenance'); } catch (err) { maint = { items: [], log: [], profile: null, error: err.message }; }
    if (tab === 'maintenance' || tab === 'home') bgRender();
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
    if (maint === null || maint.loading) { skeleton(list); if (maint === null) loadMaint(); return; }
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
        tools.append(button('Turn off', () => {
          if (!confirm('Turn off "' + i.title + '"? It is removed and won\'t come back when your schedule is rebuilt. You can turn it back on below.')) return;
          maint.items = maint.items.filter(x => x.id !== i.id);
          maint.excluded = (maint.excluded || []).concat([{ title: i.title, category: i.category, repeat: i.repeat, details: i.details }]);
          tasks = tasks.filter(t => t.id !== i.id); render();
          saveInBackground('maintenanceExclude', { id: i.id }, { ok: (r) => { if (r) maint = Object.assign(maint, r); render(); } });
        }, 'ghost small'));
        row.append(text, tools); card.append(row);
      });
      list.append(card);
    });
    if ((maint.excluded || []).length) {
      const d = el('details', 'past-trips');
      d.append(el('summary', 'group-title', 'Turned off (' + maint.excluded.length + ')'));
      const c = el('section', 'card');
      maint.excluded.forEach(x => {
        const r = el('div', 'mem-row');
        const t = el('div', 'mem-text'); t.append(el('div', '', x.title), el('div', 'muted small', (x.repeat ? '↻ ' + (x.repeat === 'semiannual' ? 'every 6 months' : x.repeat) : '') + (x.details ? ' · ' + x.details : '')));
        r.append(t, button('Turn back on', async () => {
          try { const res = await api('maintenanceInclude', { title: x.title }); maint = Object.assign(maint, res); load(); render(); showStatus('Back on the schedule, first due in two weeks.'); }
          catch (err) { showStatus(err.message, true); }
        }, 'ghost small'));
        c.append(r);
      });
      d.append(c); list.append(d);
    }
    if (maint.log && maint.log.length) {
      const d = el('details', 'past-trips');
      d.append(el('summary', 'group-title', 'History (' + maint.log.length + ')'));
      const c = el('section', 'card');
      maint.log.forEach(l => { const r = el('div', 'ev'); r.append(el('div', 'ev-time', fmtDate(l.date)), el('div', '', l.title)); c.append(r); });
      d.append(c); list.append(d);
    }
  }

  // ---------- Week ahead ----------
  async function loadWeekly() {
    weekly = weekly || null;
    try { weekly = (await api('weekly')).review || null; } catch (err) { weekly = null; }
    if (tab === 'week' || tab === 'home') bgRender();
  }
  // "What Wilma did": last 7 days of her own work, so you can see (and trust) the automation
  let activity = null;
  function activityCard() {
    const el = elx;
    const card = el('section', 'card activity');
    card.append(el('h3', 'b-title', 'What Wilma did · last 7 days'));
    if (activity === null) {
      activity = { loading: true };
      api('activity').then(r => { activity = r.activity; if (tab === 'week' || tab === 'settings') render(); }).catch(() => { activity = { error: true }; });
    }
    if (activity.loading) { card.append(el('span', 'skel skel-line w60')); return card; }
    if (activity.error) { card.append(el('p', 'muted small', 'Couldn\'t load activity just now.')); return card; }
    const a = activity;
    const stats = [['✉️', a.emails, 'emails read'], ['✅', a.tasksAdded, 'tasks added'], ['📅', a.events + a.bookings, 'calendar entries'], ['🔔', a.alerts, 'alerts sent'],
      ['☀️', a.briefings, 'briefings'], ['✔️', a.tasksDone, 'tasks you finished']];
    const grid = el('div', 'act-grid');
    stats.forEach(([ic, n, lab]) => { const c = el('div', 'act-stat'); c.append(el('span', 'act-n', ic + ' ' + (n || 0)), el('span', 'act-l', lab)); grid.append(c); });
    card.append(grid);
    if (a.added && a.added.length) {
      card.append(el('h4', 'b-title', 'Tasks she added'));
      const ul = el('ul', 'b-list'); a.added.forEach(t => ul.append(el('li', '', t))); card.append(ul);
    }
    const notes = [];
    if (a.skipped) notes.push(a.skipped + ' email' + (a.skipped === 1 ? '' : 's') + ' skipped');
    if (a.errors) notes.push(a.errors + ' problem' + (a.errors === 1 ? '' : 's') + ' logged');
    if (notes.length) card.append(el('p', 'muted small', notes.join(' · ') + '. Check Settings → Email → Recent emails if something looks wrong.'));
    const link = el('button', 'linkish', 'See recent emails and what came of each →'); link.type = 'button';
    link.addEventListener('click', () => openSettings('email')); card.append(link);
    return card;
  }

  function renderWeek(list) {
    const el = elx;
    if (weekly === undefined) { skeleton(list); loadWeekly(); return; }
    list.append(activityCard());
    const make = button(weekly ? 'Rebuild' : 'Prepare my week now', async () => {
      showStatus('Wilma is planning your week…');
      try { weekly = (await api('weeklyNow')).review; render(); showStatus('Week ahead ready.'); } catch (err) { showStatus(err.message, true); }
    }, weekly ? 'ghost small' : 'primary');
    if (!weekly) {
      const c = el('section', 'card'); c.append(el('p', 'b-headline', 'Wilma prepares your week ahead every Sunday afternoon and notifies you.'), make); list.append(c); return;
    }
    const d = weekly.data;
    const head = el('section', 'card briefing');
    const hh = el('div', 'briefing-head'); hh.append(el('h3', '', 'Week of ' + fmtDate(weekly.weekOf)), make); head.append(hh);
    head.append(el('p', 'b-headline', d.overview));
    const sec = (card, title, items) => { if (!items || !items.length) return; card.append(el('h4', 'b-title', title)); const ul = el('ul', 'b-list'); items.forEach(x => ul.append(el('li', '', x))); card.append(ul); };
    sec(head, 'Priorities', d.priorities);
    list.append(head);

    // Triage
    const stale = d.stale || [];
    if (stale.length) {
      const tc = el('section', 'card');
      tc.append(el('h3', 'b-title', 'Keep, defer or drop?'));
      stale.forEach(x => {
        const row = el('div', 'triage');
        const done = (weekly.triaged || {})[x.taskId];
        const exists = tasks.some(t => t.id === x.taskId && t.status !== 'done');
        row.append(el('div', 'wd-name', x.title));
        row.append(el('div', 'muted set-hint', 'Wilma suggests ' + x.suggestion + (x.suggestion === 'defer' && x.deferTo ? ' to ' + fmtDate(x.deferTo) : '') + ' · ' + x.reason));
        if (done || !exists) { row.append(badge(done ? (done === 'keep' ? 'Kept' : done === 'defer' ? 'Deferred' : 'Dropped') : 'Already handled', 'repeat')); }
        else {
          const btns = el('div', 'wx-fb-row');
          const triage = async (choice) => {
            try {
              const prevTask = Object.assign({}, tasks.find(t => t.id === x.taskId) || {});
              await api('triage', { id: x.taskId, choice, deferTo: x.deferTo });
              weekly.triaged = Object.assign({}, weekly.triaged, { [x.taskId]: choice });
              if (choice === 'drop') {
                tasks = tasks.filter(t => t.id !== x.taskId); render();
                showUndo('Dropped "' + x.title + '".', () => api('restore', { task: prevTask }));
              } else { load(); render(); showStatus(choice === 'defer' ? 'Deferred.' : 'Kept.'); }
            } catch (err) { showStatus(err.message, true); }
          };
          [['keep', 'Keep'], ['defer', 'Defer' + (x.deferTo ? ' to ' + fmtDate(x.deferTo) : ' a week')], ['drop', 'Drop']].forEach(([c, l]) =>
            btns.append(button(l, () => triage(c), x.suggestion === c ? 'primary small' : 'ghost small')));
          row.append(btns);
        }
        tc.append(row);
      });
      list.append(tc);
    }
    if (d.decisions && d.decisions.length) {
      const dc = el('section', 'card');
      dc.append(el('h3', 'b-title', 'Decisions this week'));
      d.decisions.forEach(x => {
        const t = tasks.find(tt => tt.id === x.taskId && tt.status !== 'done');
        const row = el('div', 'mem-row');
        row.append(el('div', 'mem-text', x.title + (x.due ? ' · by ' + fmtDate(x.due) : '')));
        if (t) row.append(iconButton('compass', 'Decide', () => openDecision(t), 'ghost small'));
        dc.append(row);
      });
      list.append(dc);
    }
    if (d.days && d.days.length) {
      const days = el('section', 'card');
      days.append(el('h3', 'b-title', 'Day by day'));
      d.days.forEach(x => {
        const r2 = el('div', 'ev');
        const lab = el('div', 'ev-time'); lab.append(el('div', '', x.label));
        const body = el('div'); (x.items || []).forEach(i => body.append(el('div', '', i)));
        if (!x.items || !x.items.length) body.append(el('div', 'muted', 'Nothing scheduled'));
        r2.append(lab, body); days.append(r2);
      });
      list.append(days);
    }
    const more = el('section', 'card');
    sec(more, 'Follow-ups', d.followUps); sec(more, 'Looking further ahead', d.ahead); sec(more, 'Done last week', d.wins);
    if (more.childNodes.length) list.append(more);
  }

  // ---------- Search ----------
  function renderSearch(list) {
    const el = elx;
    const box = el('input', 'search-input'); box.type = 'search'; box.placeholder = 'Search tasks, calendar, memory, trips…'; box.value = searchQ;
    box.addEventListener('input', () => {
      searchQ = box.value; searchRemote = null;
      clearTimeout(searchTimer);
      const pos = box.selectionStart; render();
      const b2 = $('.search-input'); if (b2) { b2.focus(); b2.setSelectionRange(pos, pos); }
      if (searchQ.trim().length >= 3) searchTimer = setTimeout(async () => {
        try { const q0 = searchQ; const r2 = await api('search', { q: q0 }); if (q0 === searchQ) { searchRemote = r2; render(); const b3 = $('.search-input'); if (b3) { b3.focus(); b3.setSelectionRange(b3.value.length, b3.value.length); } } }
        catch (e) { /* offline: local results only */ }
      }, 450);
    });
    list.append(box);
    setTimeout(() => { const b2 = $('.search-input'); if (b2 && document.activeElement !== b2) b2.focus(); }, 50);
    const q = searchQ.trim().toLowerCase();
    if (q.length < 2) { empty(list, 'Type at least 2 letters.'); return; }
    const has = (...xs) => xs.filter(Boolean).join(' ').toLowerCase().indexOf(q) >= 0;
    let count = 0;
    const section = (title) => { const h = el('h2', 'group-title', title); list.append(h); };
    const openT = tasks.filter(t => t.status !== 'done' && has(t.title, t.details, t.waitingOn, t.category));
    if (openT.length) { group('Tasks', openT.sort(sortTasks).slice(0, 15), list); count += openT.length; }
    const doneT = tasks.filter(t => t.status === 'done' && has(t.title, t.details)).slice(0, 8);
    if (doneT.length) { group('Completed', doneT, list); count += doneT.length; }
    const evs = (events || []).filter(e => has(e.title, e.location, e.notes));
    const remoteEvs = searchRemote ? searchRemote.events.filter(e => !evs.some(x => x.id === e.id && x.date === e.date)) : [];
    if (evs.length || remoteEvs.length) {
      section('Calendar'); count += evs.length + remoteEvs.length;
      const c = el('section', 'card');
      evs.concat(remoteEvs).sort((a, b) => (a.date < b.date ? -1 : 1)).slice(0, 25).forEach(e => {
        const row = el('div', 'ev' + (e.editable ? ' editable' : ''));
        row.append(el('div', 'ev-time', fmtDate(e.date)), el('div', '', (e.time ? e.time + ' · ' : '') + e.title + (e.location ? ' · ' + e.location : '')));
        if (e.editable) row.addEventListener('click', () => openEvent(e));
        c.append(row);
      });
      list.append(c);
    }
    const linkCard = (title, rows, view, onGo) => {
      if (!rows.length) return;
      section(title); count += rows.length;
      const c = el('section', 'card');
      rows.slice(0, 12).forEach(([main, sub]) => {
        const row = el('div', 'mem-row search-hit'); const t = el('div', 'mem-text'); t.append(el('div', '', main)); if (sub) t.append(el('div', 'muted set-hint', sub));
        row.append(t, el('span', 'muted', '›')); row.addEventListener('click', () => { if (onGo) onGo(); go(view); }); c.append(row);
      });
      list.append(c);
    };
    linkCard('Memory', (memory && memory.items || []).filter(m => has(m.subject, m.detail)).map(m => [m.subject, m.detail + (m.date ? ' · ' + m.date.replace(/^0000-/, '') : '')]), 'memory', () => { memQuery = searchQ; });
    const tripHits = [];
    (trips || []).forEach(t => { if (has(t.name, t.destination)) tripHits.push([t.name, fmtDate(t.startDate)]); (t.segments || []).forEach(sg => { if (has(sg.title, sg.provider, sg.confirmation, sg.address)) tripHits.push([sg.title, t.name + (sg.confirmation ? ' · Conf ' + sg.confirmation : '')]); }); });
    linkCard('Trips', tripHits, 'trips');
    linkCard('Maintenance', (maint && maint.items || []).filter(i => has(i.title, i.details)).map(i => [i.title, 'Next ' + fmtDate(i.due) + (i.lastDone ? ' · last done ' + fmtDate(i.lastDone) : '')]), 'maintenance');
    if (searchRemote && searchRemote.archived.length) {
      section('Archived tasks'); count += searchRemote.archived.length;
      const c = el('section', 'card');
      searchRemote.archived.forEach(a => c.append(el('div', 'mem-row', a.title + (a.completedAt ? ' · done ' + new Date(a.completedAt).toLocaleDateString() : ''))));
      list.append(c);
    }
    if (!count) empty(list, searchRemote || q.length < 3 ? 'No matches.' : 'Searching…');
  }

  // ---------- Calendar month view ----------
  function monthKey(d) { return d.slice(0, 7); }
  async function loadMonth(key) {
    monthEvents[key] = 'loading';
    const [y, m] = key.split('-').map(Number);
    const first = key + '-01', last = key + '-' + String(new Date(y, m, 0).getDate()).padStart(2, '0');
    try { monthEvents[key] = (await api('eventsRange', { from: first, to: last })).events; }
    catch (err) { monthEvents[key] = []; showStatus(err.message, true); }
    if (tab === 'calendar') render();
  }
  // ----- Calendar filter: who an event (or task) is for -----
  function forWho(x) {
    if (!calWho) return true;
    const ids = String(x.people || '').split(',').filter(Boolean);
    return calWho === 'none' ? !ids.length : ids.indexOf(calWho) >= 0;
  }
  function calWhoLabel() {
    if (calWho === 'none') return 'unassigned';
    const k = tags.find(t => t.id === calWho); return k ? (k.id === 'me' ? 'you' : tagLabel(k)) : 'everyone';
  }
  function calWhoBar(list) {
    if (calWho && calWho !== 'none' && !tags.some(t => t.id === calWho)) calWho = '';
    if (tags.length < 2 && !calWho) return;
    const row = elx('div', 'cal-who'); row.setAttribute('role', 'group'); row.setAttribute('aria-label', 'Show events for');
    row.append(elx('span', 'kp-label', 'For'));
    const pick = (v) => { calWho = calWho === v ? '' : v; store.set('calWho', calWho); render(); };
    const chip = (v, label, cls) => {
      const b = elx('button', 'kid-chip ' + cls + (calWho === v ? ' on' : ''), label); b.type = 'button';
      b.setAttribute('aria-pressed', String(calWho === v));
      b.addEventListener('click', () => pick(v)); row.append(b);
    };
    chip('', 'Everyone', 'kc-all');
    tags.forEach(k => chip(k.id, tagLabel(k), 'kc-' + tagColor(k.id)));
    chip('none', 'Unassigned', 'kc-none');
    list.append(row);
  }

  function renderMonth(list) {
    const el = elx;
    calMonth = calMonth || monthKey(today);
    calDay = calDay || today;
    const [y, m] = calMonth.split('-').map(Number);
    const nav = el('div', 'month-nav');
    const shift = (n) => { const d = new Date(y, m - 1 + n, 1); calMonth = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); render(); };
    nav.append(button('‹', () => shift(-1), 'ghost small'), el('div', 'month-title', new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })), button('›', () => shift(1), 'ghost small'));
    list.append(nav);
    const evs = monthEvents[calMonth];
    if (!evs || evs === 'loading') { if (!evs) loadMonth(calMonth); skeleton(list); return; }
    const byDay = {}; evs.filter(forWho).forEach(e => (byDay[e.date] = byDay[e.date] || []).push(e));
    const grid = el('div', 'month-grid');
    ['S', 'M', 'T', 'W', 'T', 'F', 'S'].forEach(d => grid.append(el('div', 'month-dow', d)));
    const startDow = new Date(y, m - 1, 1).getDay(), days = new Date(y, m, 0).getDate();
    for (let i = 0; i < startDow; i++) grid.append(el('div', 'month-cell blank'));
    for (let d = 1; d <= days; d++) {
      const ds = calMonth + '-' + String(d).padStart(2, '0');
      const cell = el('button', 'month-cell' + (ds === today ? ' today' : '') + (ds === calDay ? ' sel' : ''));
      cell.type = 'button';
      cell.append(el('span', 'month-num', String(d)));
      const n = (byDay[ds] || []).length;
      if (n) { const dots = el('span', 'month-dots'); for (let k = 0; k < Math.min(n, 3); k++) dots.append(el('i')); cell.append(dots); }
      cell.addEventListener('click', () => { calDay = ds; render(); });
      grid.append(cell);
    }
    list.append(grid);
    const sel = byDay[calDay] || [];
    if (monthKey(calDay) === calMonth) {
      if (sel.length) eventsCard(list, sel, calDay === today ? 'Today · ' + fmtDate(calDay) : fmtDate(calDay));
      else empty(list, 'Nothing' + (calWho ? ' for ' + calWhoLabel() : '') + ' on ' + fmtDate(calDay) + '.');
    }
  }

  // ---------- Help ----------
  function renderHelp(list) {
    const el = elx;
    const sections = [
      ['Getting things to Wilma', ['Forward or CC emails to Wilma\'s Gmail. A note on top ("remind me Friday", "waiting on this", "remember this") is treated as an instruction.',
        'Type or speak (🎙) in "Ask or tell Wilma": "move the dentist to Friday at 3", "what\'s on next week?", "I paid the water bill".',
        'Share photos of flyers, screenshots, links or PDFs to Wilma from any app\'s Share menu.',
        'Brain dump on the Tomorrow screen: type everything on your mind and Wilma sorts it.']],
      ['Gestures & shortcuts', ['Swipe a task right to complete it, left to snooze it until tomorrow.', 'Undo appears for a few seconds after completing, snoozing or deleting.',
        'Long-press the Wilma app icon for Ask Wilma, Tomorrow, Weather & wear and Calendar.', '⌕ searches everything; ↻ refreshes; ⚙ opens settings and costs.']],
      ['Your day', ['Morning: briefing on the Today tile and a notification.', 'Evening: "Tomorrow is handled", with what to wear, bag checklist and brain dump.',
        'Sunday: Week ahead, with one-tap keep / defer / drop for stale tasks.']],
      ['Tiles', ['Today: briefing, schedule and what\'s due.', 'Wear: forecast plus one tap per day (🩳 shorts, 🧥 light outerwear, 🧣 bundle up; ☀️ ☔ ❄️ flags). Wilma learns from your taps and projects the other days; dashed = Wilma\'s guess, solid = yours.', 'Calendar: list or month view; tap an event to edit; "For" shows one person\'s events (or the unassigned ones).',
        'Upcoming / Waiting on / Done: your lists.', 'Trips: bookings, confirmation numbers, and how many days call for each kind of clothing.', 'Memory: people, birthdays, sizes, expiry dates; tap one to edit it, or tell Wilma the correction; import birthdays from contacts.',
        'Decisions: briefs with options and a recommendation.', 'Maintenance: home, car and health schedule with "last done".']],
      ['If something looks wrong', ['The light next to WILMA turns amber with the reason (e.g. Claude credit ran out). Tap it.',
        'Changes made without signal are saved and sync automatically.', 'Emails Wilma can\'t process after 3 tries get the Gmail label wilma/skipped.',
        'Weekly backups of your data are in the "Wilma — Backups" spreadsheet (link in Settings).']]
    ];
    sections.forEach(([title, items]) => {
      const c = el('section', 'card help'); c.append(el('h3', 'b-title', title));
      const ul = el('ul', 'b-list'); items.forEach(i => ul.append(el('li', '', i))); c.append(ul); list.append(c);
    });
  }

  // ---------- Text suggestions ----------
  const tdlg = $('#textDialog');
  const tf = $('#textForm').elements;
  let curText = null;
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
  function textsCard(list) {
    const nowLocal = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    const due = texts.filter(x => x.status === 'notified' || (x.sendAt && x.sendAt <= nowLocal));
    const later = texts.filter(x => due.indexOf(x) < 0 && x.sendAt && x.sendAt.slice(0, 10) === today);
    if (!due.length && !later.length) return;
    const c = elx('section', 'card texts-card');
    c.append(elx('h3', 'b-title', 'Texts to send'));
    due.concat(later).forEach(x => {
      const row = elx('div', 'mem-row');
      const t = elx('div', 'mem-text');
      t.append(elx('div', 'wd-name', x.person + (x.reason ? ' · ' + x.reason : '')));
      t.append(elx('div', 'muted set-hint', (due.indexOf(x) >= 0 ? 'Now' : 'At ' + new Date(x.sendAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })) + ' · ' + x.draft));
      row.append(t, button('Open', () => openText(x), due.indexOf(x) >= 0 ? 'primary small' : 'ghost small'));
      c.append(row);
    });
    list.append(c);
  }
  async function openTextById(id) {
    let x = texts.find(t => t.id === id);
    if (!x) { try { x = (await api('text', { id })).text; } catch (err) { return showStatus(err.message, true); } }
    openText(x);
  }
  function openText(x) {
    curText = Object.assign({}, x);
    $('#textTitle').textContent = 'Text ' + (x.person || '');
    $('#textReason').textContent = (x.reason || '') + (x.sendAt ? ' · suggested for ' + new Date(x.sendAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : '');
    tf.person.value = x.person || ''; tf.phone.value = x.phone || ''; tf.draft.value = x.draft || '';
    tf.remember.checked = !x.phone;
    $('#textError').hidden = true;
    $('#pickContact').hidden = !('contacts' in navigator && 'select' in navigator.contacts);
    $('#textShare').hidden = !navigator.share;
    if (tdlg.showModal) tdlg.showModal(); else tdlg.setAttribute('open', '');
  }
  const closeText = () => { if (tdlg.close) tdlg.close(); else tdlg.removeAttribute('open'); };
  const textErr = (m) => { $('#textError').textContent = m; $('#textError').hidden = false; };
  $('#pickContact').addEventListener('click', async () => {
    try {
      const picked = await navigator.contacts.select(['name', 'tel'], { multiple: false });
      if (!picked || !picked.length) return;
      const c = picked[0];
      if (c.tel && c.tel.length) tf.phone.value = fmtPhone(c.tel[0]);
      if (c.name && c.name.length && !tf.person.value) tf.person.value = c.name[0];
      tf.remember.checked = true;
    } catch (err) { textErr('Could not open contacts: ' + err.message); }
  });
  document.querySelectorAll('.text-styles [data-style]').forEach(b => b.addEventListener('click', async () => {
    if (!curText) return;
    const label = b.textContent; b.disabled = true; b.textContent = '…';
    try {
      if (tf.draft.value !== curText.draft) await api('textUpdate', { id: curText.id, draft: tf.draft.value });
      const r2 = await api('textRewrite', { id: curText.id, style: b.dataset.style });
      tf.draft.value = r2.text.draft; curText.draft = r2.text.draft;
    } catch (err) { textErr(err.message); }
    b.disabled = false; b.textContent = label;
  }));
  async function persistTextEdits() {
    const phone = tf.phone.value.trim(), person = tf.person.value.trim();
    if (tf.remember.checked && phone && person) { try { await api('contactSave', { name: person, phone }); } catch (e) { /* not fatal */ } }
    return { person, phone, draft: tf.draft.value.trim() };
  }
  $('#textSend').addEventListener('click', async () => {
    if (!curText) return;
    const v = { person: tf.person.value.trim(), phone: tf.phone.value.trim(), draft: tf.draft.value.trim() };
    if (!v.draft) return textErr('Write a message first.');
    // Open Messages right away (inside the tap) so the phone allows it, then save in the background
    const href = 'sms:' + v.phone.replace(/[^\d+]/g, '') + (isIOS ? '&' : '?') + 'body=' + encodeURIComponent(v.draft);
    window.location.href = href;
    const x = curText; closeText();
    try {
      await persistTextEdits();
      await api('textUpdate', { id: x.id, person: v.person, phone: v.phone, draft: v.draft, status: 'sent' });
      texts = texts.filter(t => t.id !== x.id);
      const task = x.taskId && tasks.find(t => t.id === x.taskId && t.status !== 'done');
      if (task) await api('complete', { id: task.id });
      render();
      showUndo('Marked as sent' + (task ? ' and task completed' : '') + '.', async () => {
        await api('textUpdate', { id: x.id, snoozeMinutes: 1 });   // back to scheduled
        if (task) await api('reopen', { id: task.id });
        texts.push(Object.assign({}, x, { status: 'scheduled' })); render();
      });
      load();
    } catch (err) { showStatus(err.message, true); }
  });
  $('#textShare').addEventListener('click', async () => {
    try { await navigator.share({ text: tf.draft.value }); await persistTextEdits(); }
    catch (err) { if (err.name !== 'AbortError') textErr(err.message); }
  });
  $('#textCopy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(tf.draft.value); showStatus('Copied.'); } catch (err) { textErr('Copy failed: ' + err.message); }
  });
  $('#textLater').addEventListener('click', async () => {
    if (!curText) return;
    try {
      const v = await persistTextEdits();
      const r2 = await api('textUpdate', { id: curText.id, person: v.person, phone: v.phone, draft: v.draft, snoozeMinutes: 60 });
      texts = texts.map(t => (t.id === curText.id ? r2.text : t));
      closeText(); render(); showStatus('Wilma will remind you in an hour.');
    } catch (err) { textErr(err.message); }
  });
  $('#textDismiss').addEventListener('click', async () => {
    if (!curText) return;
    const x = curText;
    try {
      await api('textUpdate', { id: x.id, status: 'dismissed' });
      texts = texts.filter(t => t.id !== x.id); closeText(); render();
      showUndo('Text suggestion dismissed.', async () => { await api('textUpdate', { id: x.id, snoozeMinutes: 1 }); texts.push(x); render(); });
    } catch (err) { textErr(err.message); }
  });

  // ---------- Settings: usage & costs, models, schedule ----------
  const MODEL_LABEL = { 'claude-opus-5-5': 'Best · Opus 5.5', 'claude-sonnet-5-5': 'Balanced · Sonnet 5.5 (≈½ cost)', 'claude-haiku-5-5': 'Economy · Haiku 5.5 (≈¹⁄₄₀ cost)' };
  const MODEL_FACTOR = { 'claude-opus-5-5': 1, 'claude-sonnet-5-5': 0.5, 'claude-haiku-5-5': 0.025 };
  const money = (n) => n >= 1 ? '$' + n.toFixed(2) : n >= 0.01 ? '$' + n.toFixed(2) : n > 0 ? '<$0.01' : '$0.00';
  async function loadSettings() {
    try { settingsData = await api('settings'); } catch (err) { settingsData = { error: err.message }; }
    if (tab === 'settings') bgRender();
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
  // Settings: a short menu of sections (each its own screen, so the heavy ones only load when opened) plus search
  let settingsSection = null;   // null = menu
  let settingsQuery = '';
  const SETTINGS_SECTIONS = [
    ['spend', '💲', 'AI spend', 'Usage, cost, spend alert, cost savers'],
    ['alerts', '🔔', 'Notifications & automations', 'Push notifications on this phone, test, automatic tasks and alerts'],
    ['schedule', '🕘', 'Schedule & routines', 'Work hours, briefing, wind-down, quiet hours, reminders'],
    ['email', '✉️', 'Email', 'Your addresses, senders, recent emails'],
    ['maps', '🗺️', 'Google Maps', 'Maps key, home address, drive-time test'],
    ['models', '🧠', 'AI models', 'Quality vs cost per feature'],
    ['security', '🔒', 'Devices & security', 'Signed-in devices, lock'],
    ['status', '🩺', 'System status', 'Health, backups, Skylight'],
    ['display', 'Aa', 'Display & help', 'Text size, help & tips']
  ];
  function openSettings(sec) { location.hash = sec ? 'settings/' + sec : 'settings'; }
  function settingsSummary(key) {
    const sd = settingsData, pr = sd.prefs || {};
    switch (key) {
      case 'spend': { const sp = sd.spend || {}; return money(sd.usage.total) + ' this month · alert ' + (sp.setting === 'off' ? 'off' : sp.setting === 'auto' || !sp.setting ? 'automatic' : 'over $' + sp.setting + '/day'); }
      case 'alerts': { const au = sd.automations || { state: {}, list: [] }; const on = au.list.filter(a => au.state[a.key] !== false).length; return on + ' of ' + au.list.length + ' on'; }
      case 'schedule': { const ws = sd.workSchedule || {}; return (ws.set ? workSummary(ws) : 'Work schedule not set') + ' · brief ' + fmtHour(pr.briefingHour || 6); }
      case 'email': { const em = sd.email || { reportTo: [], mine: [] }; const n = (em.reportTo || []).length + (em.mine || []).length; return n + ' address' + (n === 1 ? '' : 'es') + ' of yours' + (pr.emailFromMeOnly ? ' · only email involving you' : ''); }
      case 'models': { const v = Object.values(sd.models || {}); const same = v.every(x => x === v[0]); return same && v[0] ? MODEL_LABEL[v[0]].split(' ·')[0] + ' everywhere' : 'Mixed'; }
      case 'maps': { const mp = sd.maps || {}; return mp.configured ? 'Connected' + (mp.home ? ' · home set' : ' · add home address') : 'Not set up'; }
      case 'security': return devices ? devices.length + ' signed-in device' + (devices.length === 1 ? '' : 's') : 'Signed-in devices, lock this device';
      case 'status': { const h = sd.health || { ok: true, issues: [] }; const bk = sd.backup || {}; return (h.ok ? 'All systems normal' : (h.issues || []).filter(i => !i.minor).length + ' issue(s)') + (bk.last ? ' · backup ' + fmtDate(bk.last) : ''); }
      case 'display': return 'Text size ' + ({ '1': 'normal', '1.12': 'large', '1.25': 'extra large' }[store.get('textScale') || '1'] || 'normal');
    }
    return '';
  }
  function workSummary(ws) {
    const K = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], N = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const on = K.filter(k => ws.days && ws.days[k] && ws.days[k].on);
    if (!on.length) return 'No work days';
    const d = ws.days[on[0]];
    const short = (hm) => { const [h, m] = String(hm || '').split(':').map(Number); return isNaN(h) ? '' : (h % 12 || 12) + (m ? ':' + String(m).padStart(2, '0') : ''); };
    const contiguous = on.length > 2 && K.indexOf(on[on.length - 1]) - K.indexOf(on[0]) === on.length - 1;
    return (contiguous ? N[K.indexOf(on[0])] + '–' + N[K.indexOf(on[on.length - 1])] : on.map(k => N[K.indexOf(k)]).join(', ')) + ' ' + short(d.start) + '–' + short(d.end);
  }
  function settingsPill(key) {
    if (key === 'status') { const h = settingsData.health || { ok: true }; return h.ok ? ['ALL GOOD', 'ok'] : ['ATTENTION', 'warn']; }
    if (key === 'maps') { const mp = settingsData.maps || {}; return mp.configured && mp.lastError ? ['CHECK', 'warn'] : null; }
    if (key === 'security') { const weak = (settingsData.health && settingsData.health.issues || []).some(i => /access code/i.test(i.message || '')); return weak ? ['CHECK', 'warn'] : null; }
    if (key === 'spend') { const sp = settingsData.spend || {}; return sp.alertAt && sp.today >= sp.alertAt ? ['HIGH TODAY', 'warn'] : null; }
    return null;
  }

  function renderSettings(list) {
    const el = elx;
    if (settingsData === null) { skeleton(list); loadSettings(); return; }
    if (settingsData.error) { list.append(el('p', 'status err', settingsData.error)); return; }
    if (scrollToEmail) { scrollToEmail = false; settingsSection = 'email'; }

    if (settingsSection && settingsSection !== 'search') {
      const meta = SETTINGS_SECTIONS.find(x => x[0] === settingsSection);
      if (!meta) { settingsSection = null; return renderSettings(list); }
      const crumb = el('div', 'set-crumb');
      const back = el('button', 'ghost small', '‹ Settings'); back.type = 'button'; back.addEventListener('click', () => history.back());
      crumb.append(back, el('span', 'set-crumb-title', meta[2]));
      list.append(crumb);
      settingsSectionCards(settingsSection).forEach(c => list.append(c));
      return;
    }

    // Menu + search
    const sw = el('div', 'set-search');
    const si = el('input'); si.type = 'search'; si.placeholder = 'Search settings…'; si.value = settingsQuery; si.setAttribute('aria-label', 'Search settings');
    sw.append(si); list.append(sw);
    const results = el('div', 'set-results');
    const menu = el('section', 'card set-menu');
    SETTINGS_SECTIONS.forEach(([key, ico, label]) => {
      const b = el('button', 'set-menu-row'); b.type = 'button';
      b.addEventListener('click', () => openSettings(key));
      b.append(el('span', 'set-ico', ico));
      const mid = el('span', 'set-mid'); mid.append(el('span', 'set-mlabel', label), el('span', 'set-msub', settingsSummary(key)));
      b.append(mid);
      const pill = settingsPill(key); if (pill) b.append(el('span', 'set-pill ' + pill[1], pill[0]));
      b.append(svgEl('chevron', 15));
      menu.append(b);
    });
    list.append(menu, results);
    const runSearch = () => {
      settingsQuery = si.value;
      const q = si.value.trim().toLowerCase();
      results.innerHTML = '';
      menu.hidden = !!q;
      if (!q) return;
      let hits = 0;
      SETTINGS_SECTIONS.forEach(([key, ico, label, desc]) => {
        if (key === 'email' || key === 'security') {
          // these load data from the server: match on their description only
          if ((label + ' ' + desc).toLowerCase().indexOf(q) < 0) return;
        }
        const cards = settingsSectionCards(key, true);
        const sectionMatch = (label + ' ' + desc).toLowerCase().indexOf(q) >= 0;
        const keep = [];
        cards.forEach(c => {
          const titleMatch = c.querySelector('.b-title') && c.querySelector('.b-title').textContent.toLowerCase().indexOf(q) >= 0;
          const rows = [...c.querySelectorAll('.set-row')];
          let any = false;
          rows.forEach(r => { const m = r.textContent.toLowerCase().indexOf(q) >= 0; r.hidden = !(m || titleMatch); any = any || m; });
          if (titleMatch || any) keep.push(c);
        });
        if (!keep.length && !sectionMatch) return;
        hits++;
        const h = el('button', 'set-res-head'); h.type = 'button'; h.append(el('span', '', ico + '  ' + label), el('span', 'linkish', 'Open →'));
        h.addEventListener('click', () => { settingsQuery = ''; openSettings(key); });
        results.append(h);
        keep.forEach(c => results.append(c));
      });
      if (!hits) results.append(el('p', 'muted', 'No settings match "' + si.value.trim() + '".'));
    };
    si.addEventListener('input', runSearch);
    if (settingsQuery) runSearch();
  }

  function settingsSectionCards(key, forSearch) {
    const el = elx;
    const out = [];
    const list = { append: (c) => out.push(c) };
    const u = settingsData.usage;
    const groupCost = {};
    u.bySource.forEach(s => { groupCost[s.group] = (groupCost[s.group] || 0) + s.cost; });
    if (key === 'spend') {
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
    // Unusual-spend alert
    const sp = settingsData.spend || { setting: 'auto' };
    const spSel = el('select');
    [['auto', 'Automatic (3× a usual day)'], ['1', 'Over $1 a day'], ['2', 'Over $2 a day'], ['5', 'Over $5 a day'], ['10', 'Over $10 a day'], ['20', 'Over $20 a day'], ['off', 'Off']]
      .forEach(([v, t]) => { const o = el('option', '', t); o.value = v; spSel.append(o); });
    spSel.value = [...spSel.options].some(o => o.value === String(sp.setting)) ? String(sp.setting) : 'auto';
    spSel.addEventListener('change', () => saveSettings({ prefs: { spendAlert: spSel.value } }, spSel.value === 'off' ? 'Spend alerts are off.' : 'Spend alert updated.'));
    const spHint = 'Notification and email when a day\'s AI use is unusually high. Today so far ' + money(sp.today || 0) +
      (sp.alertAt ? ' · alert at ' + money(sp.alertAt) : '') + (sp.usual != null ? ' · usual day ' + money(sp.usual) : sp.setting === 'auto' ? ' · learning your usual day' : '') + '.';
    c.append(settingRow('Unusual spend alert', spSel, spHint));
    list.append(c);

    // Cost savers
    const cs = el('section', 'card');
    cs.append(el('h3', 'b-title', 'Cost savers'));
    const tog = el('input'); tog.type = 'checkbox'; tog.checked = !!settingsData.prefs.skipPromotions;
    tog.addEventListener('change', () => saveSettings({ prefs: { skipPromotions: tog.checked } }, tog.checked ? 'Promotions & Social emails will be skipped.' : 'All inbox emails will be processed.'));
    cs.append(settingRow('Skip Gmail Promotions & Social', tog, 'Wilma ignores emails Gmail files under those tabs. Forwarded emails are usually in Primary, but check nothing important lands in Promotions first.'));
    list.append(cs);

    } else if (key === 'models') {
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

    } else if (key === 'alerts') {
      list.append(pushCard());
      list.append(automationsCard());
    } else if (key === 'schedule') {
      list.append(workScheduleCard());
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
    const la = el('select'); [[0, 'At the leave-by time'], [5, '5 min before'], [10, '10 min before'], [15, '15 min before'], [20, '20 min before'], [30, '30 min before']].forEach(([n, t]) => { const o = el('option', '', t); o.value = n; la.append(o); });
    la.value = String(pr.leaveAlert === undefined ? 15 : pr.leaveAlert);
    la.addEventListener('change', () => saveSettings({ prefs: { leaveAlert: Number(la.value) } }, 'Leave-by alerts ' + (la.value === '0' ? 'at the leave-by time.' : la.value + ' min before the leave-by time.')));
    sc.append(settingRow('Leave-by alert', la, 'For events and tasks with a place (Google Maps works out when to leave).'));
    const ap = el('select'); [1.5, 2, 2.5, 3, 3.5].forEach(n => { const o = el('option', '', n + ' hours before'); o.value = n; ap.append(o); }); ap.value = String(pr.airportHours);
    ap.addEventListener('change', () => saveSettings({ prefs: { airportHours: Number(ap.value) } }));
    sc.append(settingRow('Head-to-airport alert', ap));
    sc.append(settingRow('Push notifications', button('Manage', () => $('#bellBtn').click(), 'ghost small')));
    const we = el('input'); we.type = 'checkbox'; we.checked = !!pr.weeklyEmail;
    we.addEventListener('change', () => saveSettings({ prefs: { weeklyEmail: we.checked } }, we.checked ? 'Week ahead will also be emailed.' : 'Week ahead: app only.'));
    sc.append(settingRow('Also email the Week ahead', we, 'It always appears in the app on Sunday afternoon.'));
    const tsug = el('input'); tsug.type = 'checkbox'; tsug.checked = pr.textSuggestions !== false;
    tsug.addEventListener('change', () => saveSettings({ prefs: { textSuggestions: tsug.checked } }, tsug.checked ? 'Text suggestions on.' : 'Text suggestions off.'));
    sc.append(settingRow('Suggest texts to send', tsug, 'Birthday wishes, thank-yous, check-ins… drafted and sent to you as a notification at the right time.'));
    list.append(sc);

    } else if (key === 'maps') {
      list.append(mapsCard());
    } else if (key === 'email') {
      if (!forSearch) list.append(emailCard());
    } else if (key === 'security') {
      if (!forSearch) list.append(devicesCard());
    } else if (key === 'status') {
      if (!forSearch) list.append(activityCard());
    // Status & account
    const st = el('section', 'card');
    st.append(el('h3', 'b-title', 'System status'));
    const h = settingsData.health || { ok: true, issues: [] };
    if (h.ok) st.append(el('p', '', '● All systems normal'));
    (h.issues || []).filter(i => i.minor).forEach(i => st.append(el('p', 'muted', '⚠ ' + i.label + ': ' + i.message)));
    (h.issues || []).filter(i => !i.minor).forEach(i => {
      st.append(el('p', 'error', i.label + ': ' + i.message));
      if (i.job === 'push') {
        if (i.detail) st.append(el('p', 'muted set-hint', 'Push service said: ' + i.detail));
        st.append(button('Send test notification', async () => {
          try {
            const r2 = await api('pushTest');
            showStatus(r2.sent ? 'Test sent. If it arrives, the warning clears.' : 'Still no device. Tap Manage under Push notifications and turn them on.', !r2.sent);
            if (r2.sent) { settingsData = null; render(); }
          } catch (err) { showStatus(err.message, true); }
        }, 'ghost small'));
        return;
      }
      if (i.detail && i.detail !== i.message) st.append(el('p', 'muted set-hint', 'Google said: ' + i.detail));
      else if (i.job !== 'calendar') st.append(el('p', 'muted set-hint', 'Recorded before the latest update (no details saved). Retry to check it now.'));
      if (i.job && i.job !== 'calendar') {
        st.append(button('Retry now', async () => {
          showStatus('Running ' + i.label.toLowerCase() + ' now… this can take up to a minute.');
          try {
            const r2 = await api('runJob', { job: i.job });
            health = r2.health; renderHealth();
            settingsData.health = r2.health;
            showStatus(r2.succeeded ? i.label + ' ran successfully. The warning is cleared.' : i.label + ' failed again: ' + (r2.detail || r2.error), !r2.succeeded);
            render();
          } catch (err) { showStatus(err.message, true); }
        }, 'primary small'));
      }
    });
    const bk = settingsData.backup || {};
    const bl = el('div', 'set-label'); bl.append(el('div', '', 'Weekly backup'), el('div', 'muted set-hint', bk.last ? 'Last backup ' + fmtDate(bk.last) + ' · 6 weeks kept' : 'First backup runs this Sunday'));
    const brow = el('div', 'set-row'); brow.append(bl);
    if (bk.url) { const a = el('a', 'ghost-link', 'Open'); a.href = bk.url; a.target = '_blank'; a.rel = 'noopener'; brow.append(a); }
    st.append(brow);
    st.append(el('p', 'muted set-hint', 'Skylight: Wilma checks she can still reach the calendar Skylight syncs from, but can\'t see inside Skylight itself. If events stop appearing on the frame while this says normal, open the Skylight app → Calendar → sync settings and re-select the calendar.'));
    list.append(st);
    } else if (key === 'display') {
      const sc = el('section', 'card');
      sc.append(el('h3', 'b-title', 'Display & help'));
    const ts = el('select');
    [['1', 'Normal'], ['1.12', 'Large'], ['1.25', 'Extra large']].forEach(([v, l]) => { const o = el('option', '', l); o.value = v; ts.append(o); });
    ts.value = store.get('textScale') || '1';
    ts.addEventListener('change', () => { store.set('textScale', ts.value); applyTextSize(ts.value); showStatus('Text size: ' + ts.options[ts.selectedIndex].text + '.'); });
    sc.append(settingRow('Text size', ts, 'This device only.'));
      sc.append(settingRow('Help & tips', button('Open', () => go('help'), 'ghost small')));
      list.append(sc);
    }
    return out;
  }

  // ---------- Automatic tasks & alerts ----------
  /** Push notifications for this phone: status, on/off and a test, at the top of Notifications & automations. */
  function pushCard() {
    const el = elx;
    const c = el('section', 'card accent');
    c.append(el('h3', 'b-title', 'Push notifications'));
    const state = el('p', '', 'Checking this phone…');
    const btns = el('div', 'set-pair');
    c.append(state, btns);
    (async () => {
      if (!pushSupported) { state.textContent = 'This browser can\'t receive notifications. Open Wilma from its app icon (Chrome on Android, or Add to Home Screen on iPhone).'; return; }
      if (Notification.permission === 'denied') { state.textContent = 'Notifications are blocked for Wilma. Allow them in your phone\'s settings (Apps → Wilma → Notifications), then come back here.'; }
      const sub = await currentSubscription().catch(() => null);
      if (Notification.permission !== 'denied') state.textContent = sub ? '● On for this phone.' : 'Off for this phone.';
      state.className = sub ? 'ok-text' : 'muted';
      // the buttons reuse the notification dialog's handlers; their errors land in the (closed) dialog, so show them here
      const go = (id) => () => {
        $('#notifyError').hidden = true; $(id).click();
        setTimeout(() => { const er = $('#notifyError'); if (!er.hidden) showStatus(er.textContent, true); render(); }, 3000);
      };
      if (sub) {
        btns.append(button('Send test', go('#notifyTest'), 'primary small'));
        btns.append(button('Turn off', go('#notifyOff'), 'ghost small'));
      } else if (Notification.permission !== 'denied') {
        btns.append(button('Turn on', go('#notifyOn'), 'primary small'));
      }
    })();
    c.append(el('p', 'muted set-hint', 'Each task and event has its own Notify choice (tap a task → When…, or edit an event). If a notification ever reaches no phone, System status says so.'));
    return c;
  }

  // Google Maps: the key is sent once and stored in Script Properties; it is never shown or sent back
  function mapsCard() {
    const el = elx;
    const mp = settingsData.maps || {};
    const c = el('section', 'card');
    c.append(el('h3', 'b-title', 'Google Maps'));
    const st = el('p', mp.configured && !mp.lastError ? 'ok-text' : 'muted',
      mp.configured ? (mp.lastError ? '⚠ ' + mp.lastError : '● Key saved' + (mp.lastOk ? ' · last worked ' + fmtDate(mp.lastOk) : ' · not tested yet')) : 'No key saved yet.');
    c.append(st);
    if (mp.keyHint) c.append(el('p', mp.keyLooksWrong ? 'warn-text' : 'muted set-hint', 'Saved key ends in ' + mp.keyHint + (mp.keyLooksWrong ? ': that isn\'t a Google API key (they start with AIza and are 39 characters). Paste the right one below.' : '. A Google key is 39 characters.')));

    // plain text with no autofill: a password box invites the browser to drop a saved password in here
    const key = el('input'); key.type = 'text'; key.autocomplete = 'off'; key.spellcheck = false;
    key.setAttribute('autocapitalize', 'off'); key.setAttribute('autocorrect', 'off'); key.setAttribute('data-lpignore', 'true');
    key.placeholder = mp.configured ? 'Paste a new key to replace it' : 'Paste your API key';
    key.setAttribute('aria-label', 'Google Maps API key');
    const home = el('input'); home.type = 'text'; home.autocomplete = 'street-address'; home.value = mp.home || '';
    home.placeholder = 'Street, town, state'; home.setAttribute('aria-label', 'Home address');
    const keyRow = settingRow('API key', key, 'From Google Cloud → Keys & Credentials → Show key. Saved privately in Wilma; never shown again.'); keyRow.classList.add('stack');
    const homeRow = settingRow('Home address', home, 'Where drives start from.'); homeRow.classList.add('stack');
    c.append(keyRow, homeRow);
    const save = button('Save', async () => {
      const patch = { home: home.value };
      if (key.value.trim()) patch.key = key.value.trim();
      save.disabled = true;
      try { const r = await api('mapsSave', patch); key.value = ''; settingsData.maps = r.maps; showStatus('Google Maps settings saved.'); render(); }
      catch (err) { showStatus(err.message, true); }
      finally { save.disabled = false; }
    }, 'primary small');
    const sp = el('div', 'set-pair'); sp.append(save); c.append(sp);

    if (mp.configured) {
      c.append(el('div', 'set-sub', 'Test a drive'));
      const to = el('input'); to.type = 'text'; to.placeholder = 'e.g. the nearest airport, or an address';
      to.setAttribute('aria-label', 'Test destination');
      const out = el('p', 'muted');
      const test = button('Test', async () => {
        if (!to.value.trim()) { showStatus('Type a place to drive to.', true); return; }
        test.disabled = true; out.className = 'muted'; out.textContent = 'Asking Google Maps…';
        try {
          const r = await api('mapsTest', { to: to.value.trim() });
          const rt = r.route; settingsData.maps = r.maps;
          out.className = 'ok-text';
          out.textContent = '✓ ' + rt.minutes + ' min (' + rt.miles + ' mi) from home right now' + (rt.typicalMinutes && rt.typicalMinutes !== rt.minutes ? ', usually ' + rt.typicalMinutes + ' min' : '') + '. Maps is working.';
        } catch (err) { out.className = 'warn-text'; out.textContent = err.message; }
        finally { test.disabled = false; }
      }, 'ghost small');
      const tr = settingRow('Drive to', to); tr.classList.add('stack');
      const tp = el('div', 'set-pair'); tp.append(test); c.append(tr, tp, out);
      c.append(el('p', 'muted set-hint', (mp.callsToday || 0) + ' of ' + (mp.cap || 200) + ' Maps lookups used today (Wilma\'s own daily cap).'));
    }
    return c;
  }

  function automationsCard() {
    const el = elx;
    const au = settingsData.automations || { state: {}, list: [] };
    const card = el('section', 'card'); card.id = 'automationsCard';
    card.append(el('h3', 'b-title', 'Automatic tasks & alerts'));
    card.append(el('p', 'muted set-hint', 'Things Wilma adds or sends on her own. Switch off any you don\'t want; it only affects new ones.'));
    let group = '';
    au.list.forEach(a => {
      if (a.group !== group) { group = a.group; card.append(el('div', 'set-sub', group)); }
      const tog = el('input'); tog.type = 'checkbox'; tog.checked = au.state[a.key] !== false;
      tog.setAttribute('aria-label', a.label);
      tog.addEventListener('change', () => {
        au.state[a.key] = tog.checked;
        saveInBackground('settingsSave', { automations: { [a.key]: tog.checked } });
        showStatus(a.label + (tog.checked ? ': on.' : ': off.'));
      });
      card.append(settingRow(a.label, tog, a.hint));
      if (a.key === 'travelCalendar') {
        const gr = el('select');
        [['either', 'Parking or a ride'], ['rideshare', 'Uber/Lyft'], ['parking', 'Parking'], ['none', 'Off']].forEach(([v, t]) => { const o = el('option', '', t); o.value = v; gr.append(o); });
        gr.value = (settingsData.prefs && settingsData.prefs.travelGround) || 'either';
        gr.addEventListener('change', () => saveSettings({ prefs: { travelGround: gr.value } }, 'Ride / parking tasks updated.'));
        card.append(settingRow('Ride / parking tasks', gr, 'The day before you leave (and for the ride home)'));
      }
    });
    card.append(el('p', 'muted set-hint', 'Recommended maintenance items can be turned off one by one on the Maintenance screen.'));
    return card;
  }

  // ---------- Work schedule ----------
  function workScheduleCard() {
    const el = elx;
    const ws = settingsData.workSchedule || { set: false, days: {}, commute: 0, lunch: '', notes: '' };
    const DAYS = [['mon', 'Mon'], ['tue', 'Tue'], ['wed', 'Wed'], ['thu', 'Thu'], ['fri', 'Fri'], ['sat', 'Sat'], ['sun', 'Sun']];
    const card = el('section', 'card ws-card'); card.id = 'workScheduleCard';
    card.append(el('h3', 'b-title', 'Work schedule'));
    card.append(el('p', 'muted set-hint', 'Used in briefings, the evening wind-down and when Wilma suggests times, so personal things land outside work hours. You can also tell Wilma, e.g. "I work 8 to 4 on Fridays now".'));
    const form = el('form', 'ws-form');
    const grid = el('div', 'ws-grid');
    DAYS.forEach(([k, label]) => {
      const d = (ws.days && ws.days[k]) || {};
      const defaults = ws.set ? d : { on: k !== 'sat' && k !== 'sun', start: '09:00', end: '17:00', where: 'office' };
      const row = el('div', 'ws-row' + (defaults.on ? '' : ' off')); row.dataset.day = k;
      const on = el('label', 'check ws-on'); const cb = el('input'); cb.type = 'checkbox'; cb.name = k + '_on'; cb.checked = !!defaults.on; on.append(cb, document.createTextNode(' ' + label));
      const st = el('input'); st.type = 'time'; st.name = k + '_start'; st.value = defaults.start || '09:00'; st.setAttribute('aria-label', label + ' start');
      const en = el('input'); en.type = 'time'; en.name = k + '_end'; en.value = defaults.end || '17:00'; en.setAttribute('aria-label', label + ' end');
      const wh = el('select'); wh.name = k + '_where'; wh.setAttribute('aria-label', label + ' location');
      [['office', 'Office'], ['home', 'WFH'], ['site', 'On site'], ['varies', 'Varies']].forEach(([v, t]) => { const o = el('option', '', t); o.value = v; wh.append(o); });
      wh.value = defaults.where || 'office';
      cb.addEventListener('change', () => row.classList.toggle('off', !cb.checked));
      row.append(on, st, el('span', 'muted', '–'), en, wh);
      grid.append(row);
    });
    form.append(grid);
    const copy = button('Copy Monday to Tue–Fri', () => {
      const f = form.elements;
      ['tue', 'wed', 'thu', 'fri'].forEach(k => { f[k + '_on'].checked = f.mon_on.checked; f[k + '_start'].value = f.mon_start.value; f[k + '_end'].value = f.mon_end.value; f[k + '_where'].value = f.mon_where.value; form.querySelector('[data-day="' + k + '"]').classList.toggle('off', !f.mon_on.checked); });
    }, 'ghost small');
    copy.type = 'button'; form.append(copy);
    const extras = el('div', 'row2');
    const cm = el('label', '', 'Commute (minutes each way)'); const cmi = el('input'); cmi.type = 'number'; cmi.min = 0; cmi.max = 240; cmi.name = 'commute'; cmi.value = ws.commute || ''; cm.append(cmi);
    const lu = el('label', '', 'Lunch'); const lui = el('input'); lui.name = 'lunch'; lui.maxLength = 40; lui.placeholder = 'e.g. 12–12:30'; lui.value = ws.lunch || ''; lu.append(lui);
    extras.append(cm, lu); form.append(extras);
    const no = el('label', '', 'Notes'); const noi = el('input'); noi.name = 'notes'; noi.maxLength = 500; noi.placeholder = 'e.g. No meetings before 9 · in-office Tue/Thu · school pickup 3:15'; noi.value = ws.notes || ''; no.append(noi); form.append(no);
    const actions = el('div', 'sheet-actions'); actions.append(el('span', 'spacer'));
    const save = el('button', 'primary', ws.set ? 'Save schedule' : 'Set schedule'); save.type = 'submit'; actions.append(save); form.append(actions);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const f = form.elements, days = {};
      DAYS.forEach(([k]) => { days[k] = { on: f[k + '_on'].checked, start: f[k + '_start'].value, end: f[k + '_end'].value, where: f[k + '_where'].value }; });
      const schedule = { days, commute: Number(f.commute.value) || 0, lunch: f.lunch.value, notes: f.notes.value };
      settingsData.workSchedule = Object.assign({ set: true }, schedule);
      showStatus('Work schedule saved.');
      saveInBackground('workScheduleSave', { schedule }, { ok: (r) => { if (r && r.schedule) settingsData.workSchedule = r.schedule; } });
    });
    card.append(form);
    return card;
  }

  // ---------- Email senders ----------
  let scrollToEmail = false;
  let inboxActivity = null;
  function emailCard() {
    const el = elx;
    const em = settingsData.email || { reportTo: [], mine: [], allowed: [], recent: [] };
    const strict = !!settingsData.prefs.emailFromMeOnly;
    const card = el('section', 'card'); card.id = 'emailCard';
    card.append(el('h3', 'b-title', 'Email'));
    card.append(el('p', 'muted set-hint', 'Every email in Wilma\'s inbox is read for tasks, dates and bookings, including school and other automated emails. Only emails from your own addresses can also give her instructions, like "remind me Friday" or "remember this".'));

    // Your addresses
    card.append(el('div', 'set-sub', 'Your addresses'));
    em.reportTo.forEach(a => { const r = el('div', 'addr-row'); r.append(el('span', '', a), el('span', 'muted small', 'main · briefings go here')); card.append(r); });
    em.mine.forEach(a => {
      const r = el('div', 'addr-row'); r.append(el('span', '', a));
      r.append(button('Remove', () => saveSettings({ email: { removeMine: a } }, 'Removed ' + a + '.'), 'ghost small'));
      card.append(r);
    });
    card.append(addAddress('Add another address of yours', 'you@work.com', (v) => saveSettings({ email: { addMine: v } }, 'Added ' + v + '. Its emails can now give Wilma instructions.')));

    // Recent senders
    const recent = em.recent || [];
    if (recent.length) {
      card.append(el('div', 'set-sub', 'Recent senders'));
      card.append(el('p', 'muted set-hint', 'Tap "That\'s me" for any address of yours.' + (strict ? ' "Allow" keeps reading a sender (like a school) while "Only email involving me" is on.' : '')));
      recent.slice(0, 10).forEach(s => {
        const r = el('div', 'addr-row sender');
        const info = el('div', 'addr-info');
        info.append(el('div', '', (s.name ? s.name + ' · ' : '') + s.address));
        const tags = [s.n + ' email' + (s.n === 1 ? '' : 's') + (s.s ? ' · "' + s.s + '"' : '')];
        if (s.likelyMe) tags.push('looks like you');
        if (s.skipped && !s.allowed) tags.push('skipped');
        if (s.allowed) tags.push('allowed');
        info.append(el('div', 'muted small', tags.join(' · ')));
        r.append(info);
        const acts = el('div', 'addr-acts');
        acts.append(button('That\'s me', () => saveSettings({ email: { addMine: s.address } }, 'Added ' + s.address + ' to your addresses.'), s.likelyMe ? 'primary small' : 'ghost small'));
        if (strict && !s.allowed) {
          acts.append(button('Allow', () => saveSettings({ email: { addAllowed: s.address } }, 'Wilma will read emails from ' + s.address + '.'), 'ghost small'));
          const dom = '@' + s.address.split('@')[1];
          if (!/^@(gmail|googlemail|yahoo|outlook|hotmail|icloud|aol|live|me)\./.test(dom))
            acts.append(button('Allow all ' + dom, () => saveSettings({ email: { addAllowed: dom } }, 'Wilma will read emails from anyone at ' + dom.slice(1) + '.'), 'ghost small'));
        }
        r.append(acts); card.append(r);
      });
    }

    // Strict mode + allowed list
    const fm = el('input'); fm.type = 'checkbox'; fm.checked = strict;
    fm.addEventListener('change', () => saveSettings({ prefs: { emailFromMeOnly: fm.checked } }, fm.checked ? 'Wilma will only read emails involving you, plus senders you allow.' : 'Wilma will read every email in her inbox.'));
    card.append(settingRow('Only email involving me', fm, 'Off (recommended): Wilma reads everything, so school and automated emails just work. On: she skips emails that aren\'t from you, don\'t include you and aren\'t from an allowed sender (labelled wilma/ignored). Useful if Wilma\'s address starts getting junk.'));
    if (strict || em.allowed.length) {
      card.append(el('div', 'set-sub', 'Always read'));
      em.allowed.forEach(a => {
        const r = el('div', 'addr-row'); r.append(el('span', '', a.charAt(0) === '@' ? 'Anyone at ' + a.slice(1) : a));
        r.append(button('Remove', () => saveSettings({ email: { removeAllowed: a } }, 'Removed ' + a + '.'), 'ghost small'));
        card.append(r);
      });
      card.append(addAddress('Add a sender or @domain', 'office@school.org or @school.org', (v) => saveSettings({ email: { addAllowed: v } }, 'Wilma will read emails from ' + v + '.')));
    }
    // What Wilma did with recent emails, with "Process again"
    card.append(el('div', 'set-sub', 'Recent emails'));
    if (inboxActivity === null) {
      card.append(el('p', 'muted small', 'Loading…'));
      api('inboxActivity').then(r => { inboxActivity = r.items || []; if (tab === 'settings') render(); }).catch(() => { inboxActivity = []; });
    } else if (!inboxActivity.length) {
      card.append(el('p', 'muted small', 'Nothing yet. Emails Wilma reads show up here with what she did.'));
    } else {
      inboxActivity.slice(0, 10).forEach(a => {
        const r = el('div', 'addr-row sender');
        const info = el('div', 'addr-info');
        const parts = String(a.note).split(' ⟶ ');
        info.append(el('div', '', parts.length > 1 ? parts[0] : a.note));
        info.append(el('div', 'muted small', (a.kind === 'ignored' ? 'Skipped: not from you' : a.kind === 'skipped' ? 'Gave up after 3 tries' : parts[1] || '') + ' · ' + fmtDate(String(a.at).slice(0, 10))));
        r.append(info);
        if (a.threadId) r.append(button('Process again', async () => {
          showStatus('Reading that email again… this can take up to a minute.');
          try { const res = await api('emailReprocess', { threadId: a.threadId }); inboxActivity = res.activity; health = res.health; renderHealth(); tasks = []; load(); trips = null; events = null; render(); showStatus('Done. See the result under Recent emails.'); }
          catch (err) { showStatus(err.message, true); }
        }, 'ghost small'));
        card.append(r);
      });
    }
    if (scrollToEmail) { scrollToEmail = false; [200, 900].forEach(ms => setTimeout(() => { const c = $('#emailCard'); if (c) c.scrollIntoView({ block: 'start' }); }, ms)); }
    return card;
  }
  function addAddress(label, placeholder, onAdd) {
    const f = elx('form', 'addr-add');
    const inp = elx('input'); inp.type = 'email'; inp.placeholder = placeholder; inp.setAttribute('aria-label', label);
    if (placeholder.indexOf('@domain') >= 0 || placeholder.indexOf(' or @') >= 0) inp.type = 'text';
    const b = elx('button', 'ghost small', 'Add'); b.type = 'submit';
    f.append(inp, b);
    f.addEventListener('submit', async (e) => { e.preventDefault(); const v = inp.value.trim(); if (v) await onAdd(v); });
    return f;
  }

  // ---------- Signed-in devices ----------
  let devices = null;
  function devicesCard() {
    const el = elx;
    const card = el('section', 'card');
    card.append(el('h3', 'b-title', 'Signed-in devices'));
    card.append(el('p', 'muted set-hint', 'Each phone or computer that entered the access code has its own sign-in. Sign out any you don\'t recognise. Devices unused for 6 months are signed out automatically, and changing ACCESS_CODE signs out all of them.'));
    if (devices === null) {
      card.append(el('p', 'muted', 'Loading…'));
      api('devices').then(r => { devices = r.devices; if (tab === 'settings') render(); }).catch(err => { devices = []; showStatus(err.message, true); });
      return card;
    }
    devices.forEach(d => {
      const lbl = el('div', 'set-label');
      lbl.append(el('div', '', d.name + (d.current ? ' (this device)' : '')),
        el('div', 'muted set-hint', 'Signed in ' + fmtDate(String(d.createdAt).slice(0, 10)) + ' · last used ' + fmtDate(String(d.lastUsedAt).slice(0, 10))));
      const row = el('div', 'set-row'); row.append(lbl);
      if (!d.current) row.append(button('Sign out', async () => {
        if (!confirm('Sign out ' + d.name + '?')) return;
        try { await api('deviceRevoke', { id: d.id }); devices = devices.filter(x => x.id !== d.id); render(); showStatus('Signed out.'); }
        catch (err) { showStatus(err.message, true); }
      }, 'ghost small danger'));
      card.append(row);
    });
    if (devices.some(d => !d.current)) {
      card.append(settingRow('Sign out all other devices', button('Sign out others', async () => {
        if (!confirm('Sign out every device except this one?')) return;
        try { await api('deviceRevoke', { all: true }); devices = devices.filter(x => x.current); render(); showStatus('Other devices signed out.'); }
        catch (err) { showStatus(err.message, true); }
      }, 'ghost small danger')));
    }
    card.append(settingRow('Lock Wilma on this device', button('Lock', () => $('#logoutBtn').click(), 'ghost small'),
      'Signs this device out and clears Wilma\'s saved data from it. You\'ll need the access code to open it again.'));
    return card;
  }

  // ---------- Memory ----------
  const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const KIND_ICON = { fact: '', birthday: 'cake', anniversary: 'heart', expiry: 'doc', date: 'pin' };

  async function loadMemory() {
    try { memory = await api('memory'); } catch (err) { memory = { items: [], upcoming: [] }; showStatus(err.message, true); }
    if (tab === 'memory' || tab === 'people' || tab === 'home') bgRender();
  }

  function fmtMemDate(m) {
    if (!m.date) return '';
    if (m.date.startsWith('0000')) return new Date('2000' + m.date.slice(4) + 'T12:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    return new Date(m.date + 'T12:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function renderMemory(list) {
    if (memory === null) { skeleton(list); loadMemory(); return; }
    if (personOpen) { renderPerson(list); return; }
    const bar = mk('div', 'mem-bar');
    const search = mk('input'); search.placeholder = 'Search memory…'; search.value = memQuery; search.type = 'search';
    search.addEventListener('input', () => { memQuery = search.value; const pos = search.selectionStart; render(); const s2 = $('.mem-bar input'); if (s2) { s2.focus(); s2.setSelectionRange(pos, pos); } });
    const add = mk('button', 'primary', '+ Remember');
    add.addEventListener('click', () => { const f = $('#memForm'); if (!f.hidden && !f.elements.id.value) { f.hidden = true; return; } openMemForm(null); });
    const imp = mk('button', 'ghost', 'Import');
    imp.title = 'Import birthdays from a contacts file (.vcf or .csv)';
    imp.addEventListener('click', () => $('#contactsFile').click());
    const addP = mk('button', 'ghost', '+ Person');
    addP.addEventListener('click', () => openPerson('new'));
    bar.append(search, imp, addP, add); list.append(bar);

    // Add / edit form (tap any memory to edit it)
    const form = mk('form', 'card mem-form'); form.id = 'memForm'; form.hidden = true;
    form.innerHTML = `
      <h3 class="b-title mem-form-title">Remember</h3>
      <input type="hidden" name="id">
      <div class="row2">
        <label>Type<select name="kind"><option value="fact">Fact / note</option><option value="birthday">Birthday</option>
          <option value="anniversary">Anniversary</option><option value="expiry">Expiry / renewal</option><option value="date">Other date</option></select></label>
        <label>Date<input name="date" type="date"></label>
      </div>
      <label class="check mem-noyear"><input type="checkbox" name="noYear"> Year unknown (just remember the day)</label>
      <label>About<input name="subject" required maxlength="120" placeholder="e.g. Leo, Passport (Matt), Plumber"></label>
      <label>Detail<input name="detail" maxlength="1000" placeholder="e.g. Shoe size 5 · Joe 555-0100 · loves Lego"></label>
      <p class="muted small mem-tip">Tip: you can also tell Wilma, e.g. "Leo's birthday is actually March 3".</p>
      <div class="sheet-actions"><button type="button" class="ghost danger mem-delete" hidden>Forget</button><span class="spacer"></span><button type="button" class="ghost mem-cancel">Cancel</button><button class="primary" type="submit">Save</button></div>`;
    const syncNoYear = () => { const yearly = form.elements.kind.value === 'birthday' || form.elements.kind.value === 'anniversary'; form.querySelector('.mem-noyear').hidden = !yearly; };
    form.elements.kind.addEventListener('change', syncNoYear);
    form.querySelector('.mem-cancel').addEventListener('click', () => { form.reset(); form.elements.id.value = ''; form.hidden = true; });
    form.querySelector('.mem-delete').addEventListener('click', async () => {
      const id = form.elements.id.value;
      if (!id || !confirm('Forget this?')) return;
      try { await api('forget', { id }); memory.items = memory.items.filter(x => x.id !== id); memory = null; render(); showStatus('Forgotten.'); }
      catch (err) { showStatus(err.message, true); }
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = form.elements;
      const yearly = f.kind.value === 'birthday' || f.kind.value === 'anniversary';
      const date = f.date.value && yearly && f.noYear.checked ? f.date.value.slice(5) : f.date.value;   // MM-DD = no year
      const params = { kind: f.kind.value, subject: f.subject.value, detail: f.detail.value, date };
      if (f.id.value) params.id = f.id.value;
      // show it right away; the server's copy replaces it when the save finishes
      const local = Object.assign({ id: params.id || 'tmp' + Date.now(), personId: '' }, params, { date: date.length === 5 ? '0000-' + date : date });
      const existing = memory.items.find(x => x.id === params.id);
      if (existing) Object.assign(existing, local, { personId: existing.personId }); else memory.items.push(local);
      form.hidden = true; showStatus(f.id.value ? 'Updated.' : 'Saved to memory.'); render();
      saveInBackground('remember', params, { refresh: refreshMemoryQuietly });
    });
    list.append(form);
    syncNoYear();

    const q = memQuery.trim().toLowerCase();
    const items = memory.items.filter(m => !q || (m.subject + ' ' + m.detail).toLowerCase().includes(q));

    if (!q && memory.upcoming.length) {
      const card = mk('section', 'card mem-upcoming');
      card.append(mk('h3', 'b-title', 'Coming up'));
      memory.upcoming.slice(0, 8).forEach(u => {
        const row = mk('div', 'ev');
        row.append(mk('div', 'ev-time', u.inDays === 0 ? 'Today' : u.inDays === 1 ? 'Tomorrow' : 'In ' + u.inDays + 'd'));
        const body = mk('div');
        const ud = mk('div', 'mem-up'); if (KIND_ICON[u.kind]) ud.append(svgEl(KIND_ICON[u.kind], 15)); ud.append(document.createTextNode(' ' + (u.display || u.subject) + (u.kind === 'birthday' ? ' · birthday' : u.kind === 'anniversary' ? ' · anniversary' : u.kind === 'expiry' ? ' expires' : ''))); body.append(ud);
        const sub = [fmtDate(u.when), u.turning ? 'turning ' + u.turning : '', u.detail].filter(Boolean).join(' · ');
        body.append(mk('div', 'muted', sub));
        row.append(body);
        const full = memory.items.find(x => x.id === u.id);
        if (u.personId && (memory.people || []).some(p => p.id === u.personId)) { row.classList.add('mem-edit'); row.title = 'Open profile'; row.addEventListener('click', () => openPerson(u.personId)); }
        else if (full) { row.classList.add('mem-edit'); row.title = 'Edit'; row.addEventListener('click', () => openMemForm(full)); }
        card.append(row);
      });
      list.append(card);
    }

    // People
    const people = filterPeople(q);
    if (people.length) list.append(peopleCard(people));

    // linked rows that a profile doesn't show (e.g. an expiry date about someone) stay listed here so they can be edited
    const others = items.filter(m => !m.personId || ['birthday', 'anniversary', 'fact'].indexOf(m.kind) < 0);
    if (!others.length) {
      if (!people.length) empty(list, q ? 'Nothing matches.' : 'Nothing saved yet. Tell Wilma "remember Leo\'s shoe size is 5", tap + Person, or tap + Remember.');
      return;
    }
    if (people.length) list.append(mk('h3', 'b-title mem-section', 'Other memories'));
    const bySubject = {};
    others.forEach(m => (bySubject[m.subject] = bySubject[m.subject] || []).push(m));
    Object.keys(bySubject).sort((a, b) => a.localeCompare(b)).forEach(subject => {
      const card = mk('section', 'card mem-card');
      const ch = mk('div', 'mem-card-head');
      ch.append(mk('h3', 'mem-subject', subject));
      if (bySubject[subject].some(m => !m.personId && m.kind !== 'expiry')) {
        ch.append(button('Make a profile', async () => {
          const name = prompt('Name for ' + subject + '\'s profile (you can add their role next):', subject.replace(/^(teacher|coach|dr\.?|doctor|mr\.?|mrs\.?|ms\.?|miss)\s+/i, (x) => /^(dr|mr|mrs|ms|miss)/i.test(x) ? x : ''));
          if (name === null || !name.trim()) return;
          const roleGuess = (subject.match(/^(teacher|coach|doctor|dentist|nanny|babysitter|neighbou?r)\b/i) || [])[1] || '';
          const role = prompt('Relationship or role (optional), e.g. "Leo\'s teacher":', roleGuess.toLowerCase());
          try {
            const r = await api('personFromSubject', { subject, name: name.trim(), relationship: role || '' });
            memory = null; showStatus('Profile created for ' + name.trim() + '.'); openPerson(r.id);
          } catch (err) { showStatus(err.message, true); }
        }, 'ghost small', 'Turn these notes into a person profile with editable bullets'));
      }
      card.append(ch);
      bySubject[subject].forEach(m => {
        const row = mk('div', 'mem-row');
        const text = mk('div', 'mem-text');
        const mi = mk('span', 'mem-icon'); if (KIND_ICON[m.kind]) mi.append(svgEl(KIND_ICON[m.kind], 15)); else mi.textContent = '•'; text.append(mi);
        const label = (m.kind === 'fact' ? m.detail : [m.kind === 'birthday' ? 'Birthday' : m.kind === 'anniversary' ? 'Anniversary' : m.kind === 'expiry' ? 'Expires' : 'Date', fmtMemDate(m), m.detail].filter(Boolean).join(' · ')) || '(no details)';
        text.append(document.createTextNode(label));
        text.setAttribute('role', 'button'); text.tabIndex = 0; text.title = 'Edit';
        text.addEventListener('click', () => openMemForm(m));
        text.addEventListener('keydown', (e) => { if (e.key === 'Enter') openMemForm(m); });
        const edit = button('Edit', () => openMemForm(m), 'ghost small mem-edit-btn');
        const del = mk('button', 'chip-x', '×'); del.title = 'Forget this'; del.setAttribute('aria-label', 'Forget this');
        del.addEventListener('click', async () => {
          if (!confirm('Forget this?')) return;
          try { await api('forget', { id: m.id }); memory.items = memory.items.filter(x => x.id !== m.id); render(); showStatus('Forgotten.'); }
          catch (err) { showStatus(err.message, true); }
        });
        const tools = mk('div', 'mem-tools'); tools.append(edit, del);
        row.append(text, tools); card.append(row);
      });
      list.append(card);
    });
  }

  // ---------- Phone numbers ----------
  /** Same format the server saves: US numbers as "(555) 010-0200"; others as typed. */
  function fmtPhone(v) {
    const raw = String(v || '').trim();
    if (!raw) return '';
    let d = raw.replace(/\D/g, '');
    if (raw[0] !== '+' || /^\+1\D*\d/.test(raw)) {
      if (d.length === 11 && d[0] === '1') d = d.slice(1);
      if (d.length === 10) return '(' + d.slice(0, 3) + ') ' + d.slice(3, 6) + '-' + d.slice(6);
    }
    return raw;
  }
  const dialable = (v) => String(v || '').replace(/[^\d+]/g, '');
  // any phone box: tidy the number when you finish typing (or a contact is picked)
  document.addEventListener('change', (e) => { const t = e.target; if (t && t.matches && t.matches('input[type=tel]')) t.value = fmtPhone(t.value); }, true);

  // ---------- People (contacts) ----------
  let peopleQuery = '';
  /** "Paul Racone (Teacher Paul)" when other names are saved. */
  const nameWithAka = (p) => p.aliases && String(p.aliases).trim() ? p.name + ' (' + String(p.aliases).trim() + ')' : p.name;
  function filterPeople(q) {
    return ((memory && memory.people) || []).filter(p => !q || [p.name, p.aliases, p.relationship, p.phone, p.email, p.address]
      .concat(p.facts.map(f => f.text)).join(' ').toLowerCase().includes(q));
  }
  function peopleCard(people, opts) {
    opts = opts || {};
    const pc = mk('section', 'card people-card');
    if (!opts.noTitle) pc.append(mk('h3', 'b-title', 'People · ' + people.length));
    people.forEach(p => {
      const line = mk('div', 'person-line');
      const row = mk('button', 'person-row'); row.type = 'button';
      row.append(mk('span', 'person-avatar', initials(p.name)));
      const info = mk('span', 'person-info');
      info.append(mk('span', 'person-name', nameWithAka(p)));
      const bits = [p.relationship, p.birthday ? 'Birthday ' + fmtMemDate({ date: '0000' + p.birthday.date.slice(4) }) + (p.birthday.inDays <= 30 ? ' (' + (p.birthday.inDays === 0 ? 'today' : 'in ' + p.birthday.inDays + 'd') + ')' : '') : '',
        p.facts.length ? p.facts.length + ' fact' + (p.facts.length === 1 ? '' : 's') : ''].filter(Boolean);
      info.append(mk('span', 'muted small', bits.join(' · ') || 'No details yet'));
      row.append(info);
      row.addEventListener('click', () => openPerson(p.id));
      line.append(row);
      if (opts.quick && p.phone) {
        const call = mk('a', 'person-quick', ''); call.href = 'tel:' + dialable(p.phone); call.title = 'Call ' + p.name; call.setAttribute('aria-label', 'Call ' + p.name); call.append(svgEl('phone', 17));
        const text = mk('a', 'person-quick', ''); text.href = 'sms:' + dialable(p.phone); text.title = 'Text ' + p.name; text.setAttribute('aria-label', 'Text ' + p.name); text.append(svgEl('chat', 17));
        line.append(call, text);
      } else line.append(mk('span', 'person-chev', '›'));
      pc.append(line);
    });
    return pc;
  }
  function renderPeople(list) {
    const bar = mk('div', 'mem-bar');
    const search = mk('input'); search.type = 'search'; search.placeholder = 'Search people…'; search.value = peopleQuery;
    search.addEventListener('input', () => { peopleQuery = search.value; const pos = search.selectionStart; render(); const s2 = $('.mem-bar input'); if (s2) { s2.focus(); s2.setSelectionRange(pos, pos); } });
    const add = mk('button', 'primary', '+ Person'); add.addEventListener('click', () => openPerson('new'));
    bar.append(search, add); list.append(bar);
    const all = (memory.people || []);
    const q = peopleQuery.trim().toLowerCase();
    // Birthdays coming up
    const soon = all.filter(p => p.birthday && p.birthday.inDays <= 30).sort((a, b) => a.birthday.inDays - b.birthday.inDays);
    if (!q && soon.length) {
      const sc = mk('section', 'card mem-upcoming');
      sc.append(mk('h3', 'b-title', 'Birthdays coming up'));
      soon.slice(0, 5).forEach(p => {
        const row = mk('div', 'ev mem-edit');
        row.append(mk('div', 'ev-time', p.birthday.inDays === 0 ? 'Today' : p.birthday.inDays === 1 ? 'Tomorrow' : 'In ' + p.birthday.inDays + 'd'));
        const body = mk('div'); body.append(mk('div', '', nameWithAka(p)), mk('div', 'muted', fmtMemDate({ date: '0000' + p.birthday.date.slice(4) }) + (p.birthday.turning ? ' · turning ' + p.birthday.turning : '')));
        row.append(body); row.addEventListener('click', () => openPerson(p.id));
        sc.append(row);
      });
      list.append(sc);
    }
    const people = filterPeople(q);
    if (!people.length) { empty(list, q ? 'No one matches.' : 'No people yet. Tap + Person, import birthdays on the Memory screen, or tell Wilma about someone.'); return; }
    list.append(peopleCard(people, { quick: true }));
    const more = mk('p', 'muted small people-more');
    const ml = mk('a', 'ghost-link', 'Other memories →'); ml.href = '#memory';
    more.append(ml); list.append(more);
  }

  // ---------- Person profiles ----------
  const initials = (n) => String(n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('') || '?';
  const KID_REL = /\b(son|daughter|child|kid|stepson|stepdaughter|step-son|step-daughter|boy|girl)\b/i;
  function openPerson(id) { location.hash = 'person/' + encodeURIComponent(id); }
  let personEditing = false;
  let factEditing = null;

  function renderPerson(list) {
    const isNew = personOpen === 'new';
    const p = isNew ? { id: '', name: '', aliases: '', relationship: '', phone: '', email: '', address: '', birthday: null, anniversary: null, facts: [] }
      : (memory.people || []).find(x => x.id === personOpen);
    if (!p) { empty(list, 'That person isn\'t in your memory any more.'); return; }
    const head = mk('section', 'card person-head accent');
    const top = mk('div', 'person-top');
    top.append(mk('span', 'person-avatar big', isNew ? '+' : initials(p.name)));
    const tt = mk('div'); tt.append(mk('h2', 'person-title', isNew ? 'New person' : p.name));
    if (p.relationship) tt.append(mk('div', 'muted', p.relationship));
    if (p.aliases) tt.append(mk('div', 'muted small', 'Also: ' + p.aliases));
    top.append(tt); head.append(top);

    if (!isNew && !personEditing) {
      const rows = mk('div', 'person-attrs');
      const attr = (icon, label, value, actions) => {
        const r = mk('div', 'person-attr');
        const ic = mk('span', 'person-attr-ic'); if (ICONS[icon]) ic.append(svgEl(icon, 16)); r.append(ic);
        const l = mk('div', 'person-attr-l'); l.append(mk('div', 'muted small', label), mk('div', '', value));
        r.append(l);
        if (actions) { const a = mk('div', 'person-acts'); actions.forEach(x => a.append(x)); r.append(a); }
        rows.append(r);
      };
      const link = (text, href) => { const a = mk('a', 'ghost-link', text); a.href = href; if (/^https/.test(href)) { a.target = '_blank'; a.rel = 'noopener'; } return a; };
      if (p.birthday) attr('cake', 'Birthday', fmtMemDate(p.birthday) + (p.birthday.turning ? ' · turning ' + p.birthday.turning : '') + ' · ' + (p.birthday.inDays === 0 ? 'today 🎉' : 'in ' + p.birthday.inDays + ' days'));
      if (p.anniversary) attr('heart', 'Anniversary', fmtMemDate(p.anniversary) + ' · in ' + p.anniversary.inDays + ' days');
      if (p.phone) attr('phone', 'Phone', p.phone, [link('Call', 'tel:' + dialable(p.phone)), link('Text', 'sms:' + dialable(p.phone))]);
      if (p.email) attr('mail', 'Email', p.email, [link('Email', 'mailto:' + p.email)]);
      if (p.address) attr('pin', 'Address', p.address, [link('Map', 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(p.address))]);
      if (!rows.childNodes.length) rows.append(mk('p', 'muted', 'No details yet. Add a birthday, phone number or address.'));
      head.append(rows);
      head.append(button('Edit details', () => { personEditing = true; render(); }, 'ghost small'));
    }
    if (isNew || personEditing) head.append(personForm(p, isNew));
    list.append(head);
    if (isNew) return;

    // Key facts: one short bullet each
    const fc = mk('section', 'card person-facts');
    const fh = mk('div', 'person-facts-head'); fh.append(mk('h3', 'b-title', 'Key facts'));
    if (p.facts.length > 1) fh.append(button('Tidy up', async () => {
      showStatus('Summarising… this takes a few seconds.');
      try { const r = await api('personTidy', { id: p.id }); memory = null; await loadMemory(); showStatus('Tidied into ' + r.count + ' bullet' + (r.count === 1 ? '' : 's') + '.'); }
      catch (err) { showStatus(err.message, true); }
    }, 'ghost small', 'Merge duplicates and shorten the bullets'));
    fc.append(fh);
    const ul = mk('ul', 'fact-list');
    p.facts.forEach(f => {
      const li = mk('li', 'fact');
      if (factEditing === f.id) {
        const form = mk('form', 'fact-edit');
        const inp = mk('input'); inp.value = f.text; inp.maxLength = 300; inp.setAttribute('aria-label', 'Edit fact');
        const save = mk('button', 'primary small', 'Save'); save.type = 'submit';
        const cancel = mk('button', 'ghost small', 'Cancel'); cancel.type = 'button';
        cancel.addEventListener('click', () => { factEditing = null; render(); });
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const v = inp.value.trim(); if (!v) return;
          const old = f.text; f.text = v; factEditing = null; render();
          saveInBackground('personFact', { personId: p.id, factId: f.id, text: v }, { fail: () => { f.text = old; render(); } });
        });
        form.append(inp, save, cancel); li.append(form);
        setTimeout(() => inp.focus(), 0);
      } else {
        const t = mk('span', 'fact-text' + (f.text ? '' : ' muted'), f.text || '(empty: tap to edit)'); t.setAttribute('role', 'button'); t.tabIndex = 0; t.title = 'Edit';
        t.addEventListener('click', () => { factEditing = f.id; render(); });
        const del = mk('button', 'chip-x', '×'); del.title = 'Delete this fact'; del.setAttribute('aria-label', 'Delete this fact');
        del.addEventListener('click', async () => {
          const before = p.facts.slice();
          p.facts = p.facts.filter(x => x.id !== f.id); memory.items = memory.items.filter(x => x.id !== f.id); render();
          showUndo('Deleted.', () => api('personFact', { personId: p.id, text: f.text }).then(refreshMemoryQuietly));
          saveInBackground('forget', { id: f.id }, { fail: () => { p.facts = before; render(); } });
        });
        li.append(t, del);
      }
      ul.append(li);
    });
    if (!p.facts.length) fc.append(mk('p', 'muted', 'Nothing yet. Add a fact below, or tell Wilma, e.g. "' + p.name.split(' ')[0] + '\'s shoe size is 5".'));
    fc.append(ul);
    const add = mk('form', 'fact-add');
    const ai = mk('input'); ai.placeholder = 'Add a fact, e.g. Loves Lego'; ai.maxLength = 300;
    const ab = mk('button', 'ghost small', 'Add'); ab.type = 'submit';
    add.append(ai, ab);
    add.addEventListener('submit', async (e) => {
      e.preventDefault();
      const v = ai.value.trim(); if (!v) return;
      const item = { id: 'tmp' + Date.now(), text: v };
      p.facts.push(item); render();
      const box = $('.fact-add input'); if (box) box.focus();
      saveInBackground('personFact', { personId: p.id, text: v }, { ok: (r) => { if (r && r.id) item.id = r.id; }, fail: () => { p.facts = p.facts.filter(x => x !== item); render(); } });
    });
    fc.append(add);
    list.append(fc);

    // Details Wilma has learned go with them (teacher, class, team…), used to tag school and activity events
    if (p.id && (p.links || []).length + (KID_REL.test(p.relationship || '') ? 1 : 0)) {
      const lc = mk('section', 'card person-links');
      lc.append(mk('h3', 'b-title', 'Wilma links to ' + p.name.split(' ')[0]));
      lc.append(mk('p', 'muted set-hint', 'Details seen with ' + p.name.split(' ')[0] + '\'s name in emails and messages. Wilma uses them to tag events that don\'t name them. Grey = shared with someone else, not enough on its own.'));
      const row = mk('div', 'link-chips');
      (p.links || []).forEach(l => {
        const c = mk('span', 'link-chip' + (l.shared ? ' shared' : ''), l.text + (l.count > 1 ? ' ×' + l.count : ''));
        const x = mk('button', 'chip-x', '×'); x.type = 'button'; x.title = 'Remove'; x.setAttribute('aria-label', 'Remove ' + l.text);
        x.addEventListener('click', () => {
          const before = p.links.slice();
          p.links = p.links.filter(y => y !== l); render();
          saveInBackground('personLinkForget', { personId: p.id, key: l.key }, { fail: () => { p.links = before; render(); } });
        });
        c.append(x); row.append(c);
      });
      if (!(p.links || []).length) row.append(mk('span', 'muted', 'Nothing yet.'));
      lc.append(row);
      const lf = mk('form', 'fact-add');
      const li = mk('input'); li.placeholder = 'Add one, e.g. Mrs. Lopez or Hornets'; li.maxLength = 60;
      const lb = mk('button', 'ghost small', 'Add'); lb.type = 'submit';
      lf.append(li, lb);
      lf.addEventListener('submit', async (e) => {
        e.preventDefault();
        const v = li.value.trim(); if (!v) return;
        try { const r = await api('personLinkAdd', { personId: p.id, text: v }); p.links = r.links || p.links; render(); }
        catch (err) { showStatus(err.message, true); }
      });
      lc.append(lf);
      list.append(lc);
    }

    // Other dates linked to them (expiry, one-off dates)
    if ((p.dates || []).length) {
      const dc = mk('section', 'card');
      dc.append(mk('h3', 'b-title', 'Dates'));
      p.dates.forEach(d => {
        const r = mk('div', 'mem-row');
        r.append(mk('div', 'mem-text', (d.kind === 'expiry' ? 'Expires ' : '') + fmtMemDate(d) + (d.detail ? ' · ' + d.detail : '')));
        const full = memory.items.find(x => x.id === d.id);
        const tools = mk('div', 'mem-tools');
        if (full) tools.append(button('Edit', () => { history.back(); setTimeout(() => openMemForm(full), 300); }, 'ghost small'));
        r.append(tools); dc.append(r);
      });
      list.append(dc);
    }

    // Notes that mention them but aren't on the profile yet
    if ((p.related || []).length) {
      const rc = mk('section', 'card related-card');
      rc.append(mk('h3', 'b-title', 'Notes that mention ' + p.name.split(' ')[0]));
      rc.append(mk('p', 'muted small', 'Saved before this profile existed. Add them to the profile to edit them as key facts.'));
      p.related.forEach(n => {
        const r = mk('div', 'mem-row');
        const t = mk('div', 'mem-text'); t.append(mk('div', 'small muted', n.subject), mk('div', '', n.detail || '(no details)'));
        const tools = mk('div', 'mem-tools');
        tools.append(button('Add to profile', async () => {
          try { await api('linkMemory', { id: n.id, personId: p.id }); memory = null; await loadMemory(); showStatus('Added to ' + p.name + '.'); }
          catch (err) { showStatus(err.message, true); }
        }, 'ghost small'));
        const del = mk('button', 'chip-x', '×'); del.title = 'Forget this note'; del.setAttribute('aria-label', 'Forget this note');
        del.addEventListener('click', async () => {
          if (!confirm('Forget this note?')) return;
          try { await api('forget', { id: n.id }); p.related = p.related.filter(x => x.id !== n.id); render(); }
          catch (err) { showStatus(err.message, true); }
        });
        tools.append(del);
        r.append(t, tools); rc.append(r);
      });
      if (p.related.length > 1) rc.append(button('Add all ' + p.related.length, async () => {
        try { for (const n of p.related) await api('linkMemory', { id: n.id, personId: p.id }); memory = null; await loadMemory(); showStatus('Added to ' + p.name + '.'); }
        catch (err) { showStatus(err.message, true); }
      }, 'primary small'));
      list.append(rc);
    }

    const danger = mk('section', 'card');
    danger.append(button('Delete ' + p.name + '\'s profile', async () => {
      if (!confirm('Delete ' + p.name + ' and their birthday, anniversary and facts?')) return;
      try {
        await api('personDelete', { id: p.id }); memory = null;
        tags = tags.filter(k => k.id !== p.id); if (calWho === p.id) { calWho = ''; store.set('calWho', ''); }
        history.back(); showStatus('Deleted.');
      }
      catch (err) { showStatus(err.message, true); }
    }, 'ghost small danger'));
    list.append(danger);
  }

  function personForm(p, isNew) {
    const form = mk('form', 'mem-form person-form');
    const dateParts = (d) => { if (!d) return ['', false]; const v = d.date || d; return v.startsWith('0000') ? ['2000' + v.slice(4), true] : [v, false]; };
    const [bd, bdNoYear] = dateParts(p.birthday), [an, anNoYear] = dateParts(p.anniversary);
    form.innerHTML = `
      <label>Name<input name="name" required maxlength="80" placeholder="e.g. Sam Rivera"></label>
      <div class="row2">
        <label>Relationship<input name="relationship" maxlength="60" placeholder="e.g. sister, coworker"></label>
        <label>Also known as<input name="aliases" maxlength="200" placeholder="e.g. Mom, Linda"></label>
      </div>
      <div class="row2">
        <label>Birthday<input name="birthday" type="date"></label>
        <label>Anniversary<input name="anniversary" type="date"></label>
      </div>
      <label class="check"><input type="checkbox" name="bdNoYear"> Birth year unknown</label>
      <div class="row2">
        <label>Phone<input name="phone" type="tel" maxlength="25" autocomplete="off"></label>
        <label>Email<input name="email" type="email" maxlength="120" autocomplete="off"></label>
      </div>
      <label>Address<input name="address" maxlength="300" autocomplete="off"></label>
      <div class="sheet-actions"><span class="spacer"></span><button type="button" class="ghost person-cancel">Cancel</button><button class="primary" type="submit">Save</button></div>`;
    const f = form.elements;
    f.name.value = p.name; f.relationship.value = p.relationship || ''; f.aliases.value = p.aliases || '';
    f.birthday.value = bd; f.bdNoYear.checked = bdNoYear; f.anniversary.value = an;
    f.phone.value = p.phone || ''; f.email.value = p.email || ''; f.address.value = p.address || '';
    form.querySelector('.person-cancel').addEventListener('click', () => { personEditing = false; if (isNew) history.back(); else render(); });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const person = { name: f.name.value.trim(), relationship: f.relationship.value, aliases: f.aliases.value, phone: f.phone.value, email: f.email.value, address: f.address.value,
        birthday: f.birthday.value && f.bdNoYear.checked ? f.birthday.value.slice(5) : f.birthday.value,
        anniversary: f.anniversary.value && anNoYear && f.anniversary.value.slice(0, 4) === '2000' ? f.anniversary.value.slice(5) : f.anniversary.value };
      if (!isNew) person.id = p.id;
      if (!isNew) {
        // update the profile on screen now; birthdays/ages are recalculated by the server and refreshed after
        Object.assign(p, { name: person.name || p.name, relationship: person.relationship, aliases: person.aliases, phone: fmtPhone(person.phone), email: person.email, address: person.address });
        const asDate = (v, old) => !v ? null : Object.assign({}, old || { inDays: 0 }, { date: v.length === 5 ? '0000-' + v : v, turning: v.length === 5 ? null : (old && old.date && old.date.slice(0, 4) === v.slice(0, 4) ? old.turning : null) });
        p.birthday = asDate(person.birthday, p.birthday); p.anniversary = asDate(person.anniversary, p.anniversary);
        const tg = tags.find(k => k.id === p.id);   // tag buttons use the first "also known as" name
        if (tg) { tg.name = p.name; tg.short = String(p.aliases || '').split(',').map(x => x.trim()).filter(Boolean)[0] || p.name.split(' ')[0]; }
        personEditing = false; render(); showStatus('Saved.');
        saveInBackground('personSave', { person }, { refresh: refreshMemoryQuietly });
        return;
      }
      try {
        const r = await api('personSave', { person });
        personEditing = false;
        history.replaceState(null, '', '#person/' + encodeURIComponent(r.id));
        personOpen = r.id;
        await refreshMemoryQuietly();
        showStatus('Added ' + person.name + '.');
      } catch (err) { showStatus(err.message, true); }
    });
    if (isNew) setTimeout(() => f.name.focus(), 0);
    return form;
  }

  /** Opens the memory form, empty for a new memory or filled in to edit `m`. */
  function openMemForm(m) {
    const form = $('#memForm'); if (!form) return;
    const f = form.elements;
    form.reset();
    f.id.value = m ? m.id : '';
    form.querySelector('.mem-form-title').textContent = m ? 'Edit memory' : 'Remember';
    form.querySelector('.mem-delete').hidden = !m;
    if (m) {
      f.kind.value = m.kind || 'fact';
      f.subject.value = m.subject || '';
      f.detail.value = m.detail || '';
      const d = String(m.date || '');
      if (d.startsWith('0000')) { f.date.value = '2000' + d.slice(4); f.noYear.checked = true; } else f.date.value = d;
    }
    f.kind.dispatchEvent(new Event('change'));
    form.hidden = false;
    form.scrollIntoView({ block: 'center', behavior: 'smooth' });
    (m ? f.detail : f.subject).focus({ preventScroll: true });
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
  const SEG_ICON = { flight: 'plane', hotel: 'hotel', car: 'car', train: 'train', other: 'pin' };

  async function loadTrips() {
    try { const r = await api('trips'); trips = r.trips; if (r.destinations) destinations = r.destinations; } catch (err) { trips = []; showStatus(err.message, true); }
    if (tab === 'trips' || tab === 'home' || tab === 'destinations') bgRender();
  }

  function fmtTime(hm) {
    if (!hm) return '';
    const [h, m] = hm.split(':').map(Number);
    return new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  function renderTrips(list) {
    if (trips === null) { skeleton(list); loadTrips(); return; }
    const upcoming = trips.filter(t => (t.endDate || t.startDate) >= today);
    const past = trips.filter(t => (t.endDate || t.startDate) < today).reverse();
    const tb = mk('div', 'mem-bar trips-bar');
    tb.append(mk('span', 'muted small', (destinations || []).length ? (destinations.length + ' saved destination' + (destinations.length === 1 ? '' : 's')) : 'Save the places you travel to'));
    tb.append(button('Saved destinations', () => go('destinations'), 'ghost small'));
    list.append(tb);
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

  // ---------- Saved destinations ----------
  function destinationRow(t) {
    const wrap = mk('div', 'trip-dest');
    const lab = mk('label', 'trip-purpose');
    lab.append(document.createTextNode('Destination '));
    const sel = mk('select');
    const opt = (v, txt) => { const o = mk('option', '', txt); o.value = v; sel.append(o); };
    opt('', '— Not set —');
    (destinations || []).slice().sort((a, b) => (b.timesUsed || 0) - (a.timesUsed || 0) || a.name.localeCompare(b.name)).forEach(d => opt(d.id, d.name));
    opt('__new', '+ New destination…');
    sel.value = t.destinationId || '';
    sel.addEventListener('change', () => {
      if (sel.value === '__new') { sel.value = t.destinationId || ''; wrap.append(destinationForm(null, (d) => assign(d.id))); return; }
      assign(sel.value);
    });
    const assign = (id) => {
      const d = (destinations || []).find(x => x.id === id);
      t.destinationId = id;
      if (d && (/^Trip( to |$)/.test(t.name))) t.name = 'Trip to ' + d.name;
      t.placesList = (t.placesList || []).filter(p => p.kind !== 'destination');
      if (d) { t.placesList.unshift({ kind: 'destination', label: 'Destination · ' + d.name, query: d.address || d.name }); if (d.kind === 'work' && !t.purpose) t.purpose = 'work'; }
      render();
      saveInBackground('tripDestination', { id: t.id, destinationId: id }, { refresh: loadTrips });
    };
    lab.append(sel); wrap.append(lab);
    // one-tap suggestions: saved destinations near the arrival airport
    const sugg = (t.destinationSuggestions || []).map(id => (destinations || []).find(d => d.id === id)).filter(Boolean);
    if (!t.destinationId && sugg.length) {
      const chips = mk('div', 'dest-sugg');
      chips.append(mk('span', 'muted small', 'Going to '));
      sugg.forEach(d => chips.append(button(d.name + '?', () => assign(d.id), 'chip')));
      wrap.append(chips);
    }
    return wrap;
  }

  function destinationForm(d, onSaved) {
    const form = mk('form', 'card mem-form dest-form');
    form.innerHTML = `
      <h3 class="b-title">${d ? 'Edit destination' : 'New destination'}</h3>
      <label>Name<input name="name" required maxlength="80" placeholder="e.g. Acme Fremont plant, Mom's house"></label>
      <label>Address<input name="address" maxlength="300" placeholder="Street, city"></label>
      <div class="row2">
        <label>Usual airport<input name="airport" maxlength="4" placeholder="e.g. SFO" autocapitalize="characters"></label>
        <label>Type<select name="kind"><option value="work">Work</option><option value="personal">Personal</option></select></label>
      </div>
      <label>Notes<input name="notes" maxlength="500" placeholder="e.g. Badge at front desk · Building C · ask for Priya"></label>
      <p class="muted small">Trips that fly into the usual airport get this destination automatically (when it's the only one there).</p>
      <div class="sheet-actions"><span class="spacer"></span><button type="button" class="ghost dest-cancel">Cancel</button><button class="primary" type="submit">Save</button></div>`;
    const f = form.elements;
    if (d) { f.name.value = d.name; f.address.value = d.address || ''; f.airport.value = d.airport || ''; f.kind.value = d.kind || 'work'; f.notes.value = d.notes || ''; }
    form.querySelector('.dest-cancel').addEventListener('click', () => form.remove());
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = { id: d ? d.id : undefined, name: f.name.value, address: f.address.value, airport: f.airport.value, kind: f.kind.value, notes: f.notes.value };
      try {
        const r = await api('destinationSave', { destination: payload });
        destinations = (destinations || []).filter(x => x.id !== r.destination.id).concat([r.destination]);
        form.remove(); showStatus('Saved ' + r.destination.name + '.');
        if (onSaved) onSaved(r.destination); else render();
      } catch (err) { showStatus(err.message, true); }
    });
    setTimeout(() => f.name.focus(), 0);
    return form;
  }

  function renderDestinations(list) {
    if (destinations === null) { skeleton(list); loadTrips(); return; }
    const bar = mk('div', 'mem-bar');
    bar.append(mk('span', 'muted small', 'Offices, plants, client sites, family: the places your trips are for. Not hotels or airports.'));
    const add = button('+ Destination', () => { const fm = destinationForm(null); bar.after(fm); }, 'primary');
    bar.append(add); list.append(bar);
    if (!destinations.length) { empty(list, 'No saved destinations yet. Add one here, or pick "+ New destination…" on a trip.'); return; }
    const card = mk('section', 'card');
    destinations.slice().sort((a, b) => a.name.localeCompare(b.name)).forEach(d => {
      const row = mk('div', 'place-row');
      const ic = mk('span', 'place-ic'); ic.append(svgEl('pin', 17)); row.append(ic);
      const info = mk('div', 'place-info');
      info.append(mk('div', 'place-label', d.name));
      info.append(mk('div', 'muted small', [d.kind === 'personal' ? 'Personal' : 'Work', d.airport ? 'flies into ' + d.airport : '', d.address,
        d.timesUsed ? d.timesUsed + ' trip' + (d.timesUsed === 1 ? '' : 's') + (d.lastUsed ? ', last ' + fmtDate(d.lastUsed) : '') : 'not used yet'].filter(Boolean).join(' · ')));
      if (d.notes) info.append(mk('div', 'muted small', d.notes));
      row.append(info);
      const acts = mk('div', 'place-acts');
      if (d.address || d.name) { const m = mk('a', 'ghost-link small', 'Map'); m.href = mapsSearch(d.address || d.name); m.target = '_blank'; m.rel = 'noopener'; acts.append(m); }
      acts.append(button('Edit', () => { const fm = destinationForm(d); row.after(fm); }, 'ghost small'));
      const x = mk('button', 'chip-x', '×'); x.title = 'Delete destination'; x.setAttribute('aria-label', 'Delete destination');
      x.addEventListener('click', async () => {
        if (!confirm('Delete "' + d.name + '"? Trips keep their bookings.')) return;
        destinations = destinations.filter(y => y.id !== d.id); render();
        saveInBackground('destinationDelete', { id: d.id }, { refresh: loadTrips });
      });
      acts.append(x); row.append(acts); card.append(row);
    });
    list.append(card);
  }

  let focusParkTrip = null;   // from the "Parked at the airport?" notification
  function parkingBlock(t) {
    const box = mk('div', 'parking');
    const save = (spot) => {
      focusParkTrip = null;
      t.parking = spot; t.parkedAt = spot ? new Date().toISOString() : ''; render();
      showStatus(spot ? 'Parking saved: ' + spot + '.' : 'Parking cleared.');
      saveInBackground('tripParking', { id: t.id, spot });
    };
    if (t.parking) {
      const row = mk('div', 'parking-row');
      row.append(mk('span', 'parking-p', 'P'));
      const info = mk('div', 'parking-info');
      info.append(mk('div', 'parking-spot', t.parking));
      info.append(mk('div', 'muted small', 'Where you parked' + (t.parkedAt ? ' · saved ' + new Date(t.parkedAt).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : '') + '. Wilma reminds you when your return flight lands.'));
      row.append(info);
      const acts = mk('div', 'place-acts');
      acts.append(button('Edit', () => { const v = prompt('Where did you park?', t.parking); if (v !== null) save(v.trim()); }, 'ghost small'));
      const x = mk('button', 'chip-x', '×'); x.title = 'Clear parking spot'; x.setAttribute('aria-label', 'Clear parking spot'); x.addEventListener('click', () => save(''));
      acts.append(x); row.append(acts); box.append(row);
    } else {
      const form = mk('form', 'parking-add');
      const inp = mk('input'); inp.maxLength = 60; inp.placeholder = 'Where did you park? e.g. West 5G'; inp.setAttribute('aria-label', 'Parking spot');
      inp.autocapitalize = 'characters';
      const b = mk('button', 'ghost small', 'Save'); b.type = 'submit';
      form.append(inp, b);
      form.addEventListener('submit', (e) => { e.preventDefault(); if (inp.value.trim()) save(inp.value.trim()); });
      box.append(form);
      // keep focusing through the first few refreshes after opening from the notification
      if (focusParkTrip && focusParkTrip.id === t.id && Date.now() < focusParkTrip.until) setTimeout(() => { if (!inp.isConnected) return; box.scrollIntoView({ block: 'center' }); inp.focus(); }, 300);
    }
    return box;
  }

  const mapsSearch = (q) => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q);
  const mapsDirections = (q) => 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(q);
  const PLACE_ICON = { airport: 'plane', station: 'train', hotel: 'hotel', car: 'car', place: 'pin', destination: 'pin' };
  function placesBlock(t) {
    const box = mk('div', 'places');
    const head = mk('div', 'briefing-head');
    head.append(mk('h4', 'b-title', 'Places'));
    const addBtn = button('+ Place', () => { form.hidden = !form.hidden; if (!form.hidden) form.elements.label.focus(); }, 'ghost small');
    head.append(addBtn); box.append(head);
    const places = t.placesList || [];
    if (!places.length) box.append(mk('p', 'muted small', 'Addresses from your bookings and calendar show here. Add an office, plant or venue with + Place.'));
    places.forEach(pl => {
      const row = mk('div', 'place-row');
      const ic = mk('span', 'place-ic'); ic.append(svgEl(ICONS[PLACE_ICON[pl.kind]] ? PLACE_ICON[pl.kind] : 'pin', 17)); row.append(ic);
      const info = mk('div', 'place-info');
      info.append(mk('div', 'place-label', pl.label));
      if (!pl.label.includes(pl.query)) info.append(mk('div', 'muted small', pl.query));
      row.append(info);
      const acts = mk('div', 'place-acts');
      const m = mk('a', 'ghost-link small', 'Map'); m.href = mapsSearch(pl.query); m.target = '_blank'; m.rel = 'noopener';
      const d = mk('a', 'ghost-link small', 'Directions'); d.href = mapsDirections(pl.query); d.target = '_blank'; d.rel = 'noopener';
      acts.append(m, d);
      if (pl.source === 'manual' && pl.id) {
        const x = mk('button', 'chip-x', '×'); x.title = 'Remove place'; x.setAttribute('aria-label', 'Remove place');
        x.addEventListener('click', () => {
          t.placesList = places.filter(p => p !== pl); t.places = (t.places || []).filter(p => p.id !== pl.id); render();
          saveInBackground('tripPlaceDelete', { id: t.id, placeId: pl.id });
        });
        acts.append(x);
      }
      row.append(acts); box.append(row);
    });
    const form = mk('form', 'place-add'); form.hidden = true;
    form.innerHTML = '<input name="label" maxlength="80" placeholder="Name, e.g. Acme plant" aria-label="Place name"><input name="address" maxlength="300" required placeholder="Address" aria-label="Address"><button class="primary small" type="submit">Add</button><label class="check place-save"><input type="checkbox" name="save"> Save as this trip\'s destination (reusable on future trips)</label>';
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const label = form.elements.label.value.trim(), address = form.elements.address.value.trim();
      if (!address) return;
      if (form.elements.save.checked) {
        // a reusable destination instead of a one-off place
        const air = (t.segments || []).filter(s => s.type === 'flight').sort((a, b) => (a.startDate < b.startDate ? -1 : 1))[0];
        api('destinationSave', { destination: { name: label || address, address, airport: air ? air.to : '', kind: t.purpose === 'personal' ? 'personal' : 'work' } })
          .then(r => { destinations = (destinations || []).concat([r.destination]); return api('tripDestination', { id: t.id, destinationId: r.destination.id }); })
          .then(() => { showStatus('Saved as a destination.'); loadTrips(); })
          .catch(err => showStatus(err.message, true));
        t.placesList = [{ kind: 'destination', label: 'Destination · ' + (label || address), query: address }].concat(places); render();
        return;
      }
      t.placesList = places.concat([{ kind: 'place', label: label || address, query: address, source: 'manual' }]); render();
      saveInBackground('tripPlaceAdd', { id: t.id, label, address }, { refresh: async () => { try { trips = (await api('trips')).trips; if (tab === 'trips') render(); } catch (e2) { /* keep */ } } });
    });
    box.append(form);
    return box;
  }

  /** Correct a booking's dates, times or details; the calendar entry moves with it. */
  function segmentForm(sg) {
    const form = mk('form', 'mem-form seg-form');
    const isStay = sg.type === 'hotel' || sg.type === 'car';
    form.innerHTML = `
      <label>Name<input name="title" maxlength="150"></label>
      <div class="row2">
        <label>${sg.type === 'hotel' ? 'Check-in' : sg.type === 'car' ? 'Pick-up' : 'Departs'}<input name="startDate" type="date" required></label>
        <label>Time<input name="startTime" type="time"></label>
      </div>
      <div class="row2">
        <label>${sg.type === 'hotel' ? 'Check-out' : sg.type === 'car' ? 'Drop-off' : 'Arrives'}<input name="endDate" type="date"></label>
        <label>Time<input name="endTime" type="time"></label>
      </div>
      ${isStay ? '<label>Address<input name="address" maxlength="150"></label>' : ''}
      <label>Confirmation<input name="confirmation" maxlength="60"></label>
      <div class="sheet-actions"><span class="spacer"></span><button type="button" class="ghost seg-cancel">Cancel</button><button class="primary" type="submit">Save</button></div>`;
    const f = form.elements;
    f.title.value = sg.title || ''; f.startDate.value = sg.startDate || ''; f.startTime.value = sg.startTime || '';
    f.endDate.value = sg.endDate || ''; f.endTime.value = sg.endTime || ''; f.confirmation.value = sg.confirmation || '';
    if (f.address) f.address.value = sg.address || '';
    form.querySelector('.seg-cancel').addEventListener('click', () => form.remove());
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const segment = { title: f.title.value, startDate: f.startDate.value, startTime: f.startTime.value, endDate: f.endDate.value, endTime: f.endTime.value, confirmation: f.confirmation.value };
      if (f.address) segment.address = f.address.value;
      Object.assign(sg, segment);
      form.remove(); render(); showStatus('Booking updated. Moving the calendar entry…');
      saveInBackground('segmentUpdate', { id: sg.id, segment }, { ok: () => { showStatus('Booking and calendar updated.'); events = null; }, refresh: loadTrips });
    });
    return form;
  }

  const expandedTrips = new Set();   // trip ids opened (or '!id' closed) on this visit
  const segKey = (sg) => (sg.startDate || '') + 'T' + (sg.startTime || (sg.type === 'hotel' ? '23:59' : '00:00'));
  const sortedSegments = (t) => (t.segments || []).slice().sort((a, b) => segKey(a) < segKey(b) ? -1 : segKey(a) > segKey(b) ? 1 : 0);
  function tripSummary(t, isPast) {
    const segs = sortedSegments(t);
    const bits = [];
    const fl = segs.find(s => s.type === 'flight' || s.type === 'train');
    if (fl) bits.push((fl.type === 'train' ? '🚆 ' : '✈️ ') + fmtDate(fl.startDate).replace(/,.*$/, '') + (fl.startTime ? ' ' + fmtTime(fl.startTime) : '') + (fl.number ? ' ' + fl.number : ''));
    const ho = segs.find(s => s.type === 'hotel');
    if (ho) bits.push('🏨 ' + (ho.provider || ho.title.replace(/^Check in:\s*/, '')));
    const car = segs.find(s => s.type === 'car');
    if (car) bits.push('🚗 ' + (car.provider || 'Rental car'));
    if (!isPast) {
      if (t.parking) bits.push('🅿️ ' + t.parking);
      else if (t.ground === 'rideshare') bits.push('🚕 Uber/Lyft');
      else if (t.ground === 'dropoff') bits.push('🚗 Drop-off');
      else if (t.ground === 'parking') bits.push('🅿️ Parking');
      else if (fl) bits.push('Park or ride?');
    }
    if (!isPast && t.wear && t.wear.counts) {
      const c = t.wear.counts;
      const w = [c.shorts ? '🩳' + c.shorts : '', c.light ? '🧥' + c.light : '', c.bundle ? '🧣' + c.bundle : '', c.rain ? '☔' + c.rain : '', c.snow ? '❄️' + c.snow : ''].filter(Boolean).join(' ');
      if (w) bits.push(w);
    }
    return bits.join(' · ') || (segs.length + ' booking' + (segs.length === 1 ? '' : 's'));
  }
  function tripWearBlock(tw) {
    const box = mk('div', 'trip-wear');
    box.append(mk('h4', 'b-title', 'Weather · ' + tw.total + ' day' + (tw.total === 1 ? '' : 's') + (tw.place ? ' in ' + tw.place.split(',')[0] : '')));
    const counts = mk('div', 'tw-counts');
    const c = tw.counts || {};
    Object.keys(WEAR).forEach(k => { if (!c[k]) return; const ch = mk('span', 'tw-chip'); ch.append(svgEl(WEAR[k].icon, 16), document.createTextNode(' ' + c[k] + ' ' + WEAR[k].label.toLowerCase())); counts.append(ch); });
    Object.keys(WEAR_FLAG).forEach(k => { if (!c[k]) return; const ch = mk('span', 'tw-chip wf-' + k); ch.append(svgEl(k, 15), document.createTextNode(' ' + c[k] + ' ' + WEAR_FLAG[k].label.toLowerCase())); counts.append(ch); });
    box.append(counts);
    const strip = mk('div', 'tw-days');
    (tw.days || []).forEach(d => {
      const cell = mk('div', 'tw-day' + (d.estimate ? ' est' : ''));
      cell.title = fmtDate(d.date) + ' · ' + WEAR[d.cat].label + ' · ' + d.high + '°/' + d.low + '°' + (d.flags.length ? ' · ' + d.flags.map(f => WEAR_FLAG[f].label).join(', ') : '');
      cell.append(mk('span', 'tw-dn', new Date(d.date + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'narrow' }) + ' ' + Number(d.date.slice(8))), svgEl(WEAR[d.cat].icon, 18));
      const fl = mk('span', 'tw-fl'); d.flags.forEach(f => { const ic = svgEl(f, 11); ic.classList.add('wf-' + f); fl.append(ic); }); cell.append(fl);
      strip.append(cell);
    });
    box.append(strip);
    if (tw.estimate) box.append(mk('p', 'muted small', 'Days beyond the 16-day forecast are estimated from the same dates last year. Updates as the trip gets closer.'));
    return box;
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
    // Collapsed by default: a one-line summary; tap to see everything (underway trips start open)
    const open = expandedTrips.has(t.id) || (!expandedTrips.has('!' + t.id) && !isPast && days <= 0) || (focusParkTrip && focusParkTrip.id === t.id);
    const toggle = () => { if (open) { expandedTrips.delete(t.id); expandedTrips.add('!' + t.id); } else { expandedTrips.add(t.id); expandedTrips.delete('!' + t.id); } render(); };
    title.classList.add('trip-toggle'); title.setAttribute('role', 'button'); title.tabIndex = 0; title.setAttribute('aria-expanded', String(open));
    title.addEventListener('click', toggle);
    title.addEventListener('keydown', (e) => { if (e.key === 'Enter') toggle(); });
    if (!open) {
      card.classList.add('collapsed');
      const sum = mk('button', 'trip-summary'); sum.type = 'button'; sum.addEventListener('click', toggle);
      sum.append(mk('span', '', tripSummary(t, isPast)), mk('span', 'linkish', 'Details ▾'));
      card.append(sum);
      return card;
    }
    if (!isPast) {
      const pw = mk('label', 'trip-purpose');
      pw.append(document.createTextNode('Purpose '));
      const sel = mk('select'); sel.innerHTML = '<option value="personal">Personal</option><option value="work">Work</option><option value="mixed">Mixed</option>';
      sel.value = t.purpose || 'personal';
      sel.addEventListener('change', async () => {
        try {
          await api('tripPurpose', { id: t.id, purpose: sel.value }); t.purpose = sel.value;
          showStatus('Saved.');
        } catch (err) { showStatus(err.message, true); }
      });
      pw.append(sel); card.append(pw);
      card.append(destinationRow(t));
    }

    // Bookings, in time order (a hotel with no time sorts after the same day's flight)
    sortedSegments(t).forEach(sg => {
      const row = mk('div', 'seg');
      const si = mk('div', 'seg-icon'); si.append(svgEl(SEG_ICON[sg.type] || 'pin', 20)); row.append(si);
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
      const edit = button('Edit', () => { if (row.nextSibling && row.nextSibling.classList && row.nextSibling.classList.contains('seg-form')) { row.nextSibling.remove(); return; } row.after(segmentForm(sg)); }, 'ghost small seg-edit');
      body.append(edit);
      const del = mk('button', 'chip-x', '×'); del.title = 'Remove booking'; del.setAttribute('aria-label', 'Remove booking');
      del.addEventListener('click', async () => {
        if (!confirm('Remove this booking from the trip?')) return;
        try { await api('segmentDelete', { id: sg.id }); trips = null; render(); } catch (err) { showStatus(err.message, true); }
      });
      row.append(body, del); card.append(row);
    });

    // Where I parked
    if (!isPast) card.append(parkingBlock(t));

    // Places: Google Maps links for the key addresses
    if (!isPast) card.append(placesBlock(t));

    // Weather: days per wear category and flag (instead of a packing list)
    if (!isPast && t.wear) card.append(tripWearBlock(t.wear));
    return card;
  }

  // ---------- Event editor ----------
  const dlg = $('#eventDialog');
  const ef = $('#eventForm').elements;
  let editing = null;

  let evNotify = '', notifyTimed = null;
  function syncAllDay() {
    $('.times', dlg).hidden = ef.allDay.checked;
    const timed = !ef.allDay.checked;
    if (timed === notifyTimed) return;
    const cur = notifyTimed === null ? evNotify : ef.notify.value;
    fillNotify(ef.notify, timed, timed ? cur : (/^\d+$/.test(cur) ? '' : cur), timed ? 'Default (15 min before)' : '');
    notifyTimed = timed;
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
    ef.title.value = e ? (e.baseTitle || e.title) : '';
    evPeople = e ? String(e.people || '').split(',').filter(Boolean) : [];
    drawEvPeople();
    ef.date.value = e ? e.date : today;
    ef.allDay.checked = e ? e.allDay : false;
    ef.startTime.value = e && !e.allDay ? e.startHM : '09:00';
    ef.endTime.value = e && !e.allDay ? e.endHM : '10:00';
    ef.location.value = e ? e.location : '';
    ef.notes.value = e ? (e.notes || '') : '';
    evNotify = e ? (e.notify || '') : '';
    notifyTimed = null;
    syncAllDay();
    showDriveRow(e);
    if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
    if (!e) setTimeout(() => ef.title.focus(), 50);
  }
  // Drive time and directions for an event with a place (Google Maps; directions is a plain link, no key)
  function showDriveRow(e) {
    const row = $('#evDrive'), out = $('#evDriveOut');
    const loc = e ? String(e.location || '').trim() : '';
    row.hidden = !e || e.allDay || loc.length < 4 || /https?:\/\/|zoom|teams|meet\.google/i.test(loc);
    if (row.hidden) return;
    $('#evDirections').href = 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(loc);
    out.className = 'muted';
    out.textContent = e.drive ? driveText(e.drive) : '';
  }
  $('#evDriveBtn').addEventListener('click', async () => {
    const e = editing; if (!e) return;
    const btn = $('#evDriveBtn'), out = $('#evDriveOut');
    btn.disabled = true; out.className = 'muted'; out.textContent = 'Asking Google Maps…';
    try {
      const r = await api('eventDrive', { id: e.id, start: e.start });
      e.drive = r.drive; out.className = 'ok-text'; out.textContent = driveText(r.drive);
      (events || []).forEach(x => { if (x.id === e.id && x.start === e.start) x.drive = r.drive; });
      bgRender();
    } catch (err) { out.className = 'warn-text'; out.textContent = err.message; }
    finally { btn.disabled = false; }
  });
  // Who the event is for (Me, partner, kids, others): the names go in front of the title on the calendar
  let evPeople = [];
  function drawEvPeople() {
    const box = $('#evPeople'); box.textContent = '';
    box.append(elx('span', 'kp-label', 'For'));
    tagChips(box, evPeople, next => { evPeople = next; drawEvPeople(); });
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
      location: ef.location.value, notes: ef.notes.value, notify: ef.notify.value, people: evPeople.join(',')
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
          location: ev.location || '', notes: ev.notes || '', people: ev.people || '' });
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
    const pm = h.match(/^person\/(.+)$/);
    const sm = h.match(/^settings\/(\w+)$/);
    if (pm) { tab = 'people'; personOpen = decodeURIComponent(pm[1]); }
    else if (sm) { personOpen = null; tab = 'settings'; settingsSection = sm[1]; }
    else { personOpen = null; tab = VIEWS[h] ? h : 'home'; if (tab === 'settings') settingsSection = null; }
    $('#status').hidden = true;
    render();
    window.scrollTo(0, 0);
  }
  window.addEventListener('hashchange', syncFromHash);

  // ---------- Resume where you left off ----------
  // sessionStorage lives as long as this app window: it survives the phone reloading Wilma in the background,
  // but is cleared when you close (swipe away) the app. So: a fresh launch shows the welcome screen and opens on
  // home; returning to an app that was left open goes straight back to the screen (and scroll spot) you were on.
  const sess = {
    get(k) { try { return sessionStorage.getItem('wilma.' + k); } catch (e) { return null; } },
    set(k, v) { try { sessionStorage.setItem('wilma.' + k, v); } catch (e) { /* private mode: no resume */ } }
  };
  const saveSpot = () => { sess.set('view', location.hash || ''); sess.set('scroll', String(Math.round(window.scrollY || 0))); };
  window.addEventListener('hashchange', () => sess.set('view', location.hash || ''));
  document.addEventListener('visibilitychange', () => { if (document.hidden) saveSpot(); });
  window.addEventListener('pagehide', saveSpot);
  $('#homeBtn').addEventListener('click', () => {
    if (history.length > 1 && location.hash) history.back();
    else { history.replaceState(null, '', location.pathname); syncFromHash(); }
  });
  $('#refreshBtn').addEventListener('click', () => {
    if (tab === 'settings') { settingsData = null; render(); return; }
    loadHome();
  });
  $('#settingsBtn').addEventListener('click', () => go('settings'));
  // Pull down at the top of the screen to refresh
  (() => {
    const ptr = $('#ptr'); let y0 = null, pulling = 0;
    document.addEventListener('touchstart', (e) => {
      if (welcomeOpen || window.scrollY > 0 || e.touches.length !== 1 || document.querySelector('dialog[open]') || e.target.closest('.swipeable')) { y0 = null; return; }
      y0 = e.touches[0].clientY; pulling = 0;
    }, { passive: true });
    document.addEventListener('touchmove', (e) => {
      if (y0 === null) return;
      pulling = Math.max(0, e.touches[0].clientY - y0);
      if (pulling > 8) { ptr.style.transform = 'translate(-50%,' + Math.min(pulling * 0.5, 60) + 'px)'; ptr.style.opacity = Math.min(pulling / 80, 1); ptr.classList.toggle('ready', pulling > 80); }
    }, { passive: true });
    document.addEventListener('touchend', () => {
      if (y0 === null) return;
      if (pulling > 80) { ptr.classList.add('spin'); $('#refreshBtn').click(); setTimeout(() => ptr.classList.remove('spin'), 1200); }
      ptr.style.transform = ''; ptr.style.opacity = ''; ptr.classList.remove('ready'); y0 = null;
    });
  })();
  $('#searchBtn').addEventListener('click', () => go('search'));

  // ---------- Manual add ----------
  $('#moreBtn').addEventListener('click', () => {
    const form = $('#manualAdd');
    form.hidden = !form.hidden;
    $('#moreBtn').setAttribute('aria-expanded', String(!form.hidden));
    if (!form.hidden) { manualKids = []; drawManualKids(); setTimeout(() => form.elements.title.focus(), 50); }
  });
  let manualKids = [];
  function drawManualKids() {
    const box = $('#manualKids');
    box.replaceChildren();
    box.hidden = false;
    box.append(elx('span', 'kp-label', 'For'));
    tagChips(box, manualKids, next => { manualKids = next; drawManualKids(); });
  }
  $('#manualCancel').addEventListener('click', () => { $('#manualAdd').reset(); $('#manualAdd').hidden = true; manualSource = ''; });

  $('#manualAdd').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const f = form.elements;
    try {
      const data = await api('add', {
        title: f.title.value, details: f.details.value, due: f.due.value, dueTime: f.dueTime.value, remind: f.remind.value,
        category: f.category.value, priority: f.priority.value, waitingOn: f.waitingOn.value,
        repeat: f.repeat.value, focus: f.focus.checked, needsDecision: f.needsDecision.checked, source: manualSource || undefined,
        people: manualKids.join(',')
      });
      manualKids = [];
      if (manualSource) { manualSource = ''; maint = null; }
      tasks.push(data.task);
      form.reset(); form.hidden = true;
      render(); showStatus('Added.');
    } catch (err) {
      if (isNetErr(err)) {
        const params = { title: f.title.value, details: f.details.value, due: f.due.value || (f.dueTime.value ? today : ''), dueTime: f.dueTime.value, remind: f.remind.value, category: f.category.value, priority: f.priority.value,
          waitingOn: f.waitingOn.value, repeat: f.repeat.value, focus: f.focus.checked, needsDecision: f.needsDecision.checked, source: manualSource || undefined };
        enqueue('add', params);
        tasks.push(Object.assign({ id: 'offline-' + Date.now(), status: params.waitingOn ? 'waiting' : 'open', source: 'added offline' }, params));
        form.reset(); form.hidden = true; render();
        return showStatus('Saved offline. It will sync when you\'re back online.');
      }
      showStatus(err.message, true);
    }
  });

  // ---------- Ask Wilma ----------
  const askForm = $('#askForm');
  const askInput = askForm.elements.message;

  function renderReply(busy) {
    const box = $('#askReply');
    box.replaceChildren();
    const recent = chat.filter(m => m.at && m.at > replyHiddenAt && Date.now() - m.at < 3 * 3600e3);
    const last = showHistory ? chat : recent.slice(-2);
    if (!last.length && !busy && !showHistory) { box.hidden = true; return; }
    box.hidden = false;
    let lastDay = '';
    last.forEach(m => {
      if (showHistory && m.at) {
        const day = new Date(m.at).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
        if (day !== lastDay) { box.append(elx('div', 'b-title chat-day', day)); lastDay = day; }
      }
      const p = document.createElement('p');
      p.className = m.role === 'user' ? 'you' : 'wilma';
      p.textContent = m.text;
      box.append(p);
    });
    box.classList.toggle('history', showHistory);
    if (busy) {
      const p = document.createElement('p'); p.className = 'wilma thinking';
      p.textContent = 'Working on it';
      box.append(p);
    }
    if (!busy) {
      const tools = elx('div', 'reply-tools');
      const hist = elx('button', 'ghost small', showHistory ? 'Hide history' : 'History (' + chat.filter(m => m.role === 'user').length + ')');
      hist.type = 'button'; hist.addEventListener('click', () => { showHistory = !showHistory; renderReply(false); if (showHistory) box.scrollTop = box.scrollHeight; });
      const close = elx('button', 'ghost small', showHistory ? 'Clear history' : 'Close');
      close.type = 'button';
      close.addEventListener('click', () => {
        if (showHistory) {
          if (!confirm('Delete your Ask Wilma history on this device?')) return;
          chat = []; saveChat(); showHistory = false;
        } else {
          replyHiddenAt = Date.now(); store.set('replyHidden', String(replyHiddenAt));
        }
        renderReply(false);
      });
      tools.append(hist, close); box.append(tools);
    }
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
    // context: only the recent conversation (last 3 hours), so old chats don't confuse new requests
    const history = chat.filter(m => m.at && Date.now() - m.at < 3 * 3600e3).slice(-8).map(m => ({ role: m.role, text: m.text }));
    const sending = attachments;
    showHistory = false;
    chat.push({ role: 'user', text: message || ('Shared ' + sending.map(a => a.name).join(', ')), at: Date.now() });
    attachments = []; renderAttachments();
    askInput.value = ''; askInput.disabled = true;
    renderReply(true);
    try {
      const data = await api('ask', { message, history, attachments: sending });
      chat.push({ role: 'assistant', text: data.reply, at: Date.now() });
      if (data.changed) { events = null; memory = null; trips = null; maint = null; load(); if (tab === 'calendar' || tab === 'today') loadEvents(); }
    } catch (err) {
      if (sending.length) {
        // The reply never arrived (often the phone dropped the connection while a flier was being read), but Wilma
        // may have finished the job anyway: don't re-attach automatically, offer to send again instead.
        chat.push({ role: 'assistant', text: '⚠ ' + err.message + ' Wilma may still have handled it: check your tasks and calendar before sending again.', at: Date.now() });
        events = null; load();
        showRetry('Didn\'t get Wilma\'s reply.', () => { attachments = sending; renderAttachments(); askWilma(message); });
      } else chat.push({ role: 'assistant', text: '⚠ ' + err.message, at: Date.now() });
    }
    askInput.disabled = false;
    saveChat();
    renderReply(false);
  }

  askForm.addEventListener('submit', (e) => { e.preventDefault(); const v = askInput.value.trim(); collapseAsk(true); askWilma(v); });

  // The box grows when selected so longer notes are easy to write and read back
  const askBox = askForm.querySelector('.ask-input');
  const touchDevice = window.matchMedia && matchMedia('(pointer: coarse)').matches;
  function fitAsk() {
    askInput.style.height = 'auto';
    const max = Math.round(window.innerHeight * 0.45);
    askInput.style.height = Math.min(Math.max(askInput.scrollHeight, 132), max) + 'px';
    const n = askInput.value.length;
    askForm.querySelector('.ask-count').textContent = n > 200 ? n + ' / 4000' : '';
  }
  function expandAsk() {
    if (askBox.classList.contains('open')) return;
    askBox.classList.add('open'); askForm.querySelector('.ask-bar').hidden = false; fitAsk();
  }
  function collapseAsk(force) {
    if (!force && askInput.value.trim()) return;   // keep a half-written note open
    askBox.classList.remove('open'); askForm.querySelector('.ask-bar').hidden = true; askInput.style.height = '';
  }
  askInput.addEventListener('focus', expandAsk);
  askInput.addEventListener('input', () => { expandAsk(); fitAsk(); });
  askInput.addEventListener('blur', () => setTimeout(() => { if (document.activeElement && askBox.contains(document.activeElement)) return; collapseAsk(false); }, 150));
  askInput.addEventListener('keydown', (e) => {
    // Keyboard: Enter sends, Shift+Enter adds a line. On a phone, Enter adds a line and Send sends.
    if (e.key === 'Enter' && !e.shiftKey && !touchDevice && !e.isComposing) { e.preventDefault(); askForm.requestSubmit ? askForm.requestSubmit() : askForm.dispatchEvent(new Event('submit')); }
    if (e.key === 'Escape') { askInput.blur(); collapseAsk(false); }
  });
  askForm.querySelector('.ask-cancel').addEventListener('click', () => { askInput.blur(); collapseAsk(true); });

  // Voice input (Chrome on Android supports this; hidden where unavailable)
  const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (Speech) {
    const mic = $('#micBtn');
    mic.hidden = false;
    askBox.classList.add('has-mic');
    let rec = null;
    mic.addEventListener('click', () => {
      if (rec) { rec.stop(); return; }
      rec = new Speech();
      rec.lang = navigator.language || 'en-US';
      rec.interimResults = true;
      mic.classList.add('listening');
      rec.onresult = (ev) => {
        const text = Array.from(ev.results).map(r => r[0].transcript).join('');
        askInput.value = text; expandAsk(); fitAsk();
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
    if (!/^image\/(jpeg|png|gif|webp)$/.test(small.type || '')) throw new Error('This photo format can\'t be read. Save it as JPG or take a screenshot of it and try again.');
    return { kind: 'image', mediaType: small.type || 'image/jpeg', name: file.name || 'image', data: await blobToBase64(small) };
  }
  // 📎 in the Ask box: photos of fliers (or PDFs) from the camera or gallery
  $('#clipBtn').addEventListener('click', () => $('#flierFile').click());
  $('#flierFile').addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length) return;
    let added = 0;
    for (const f of files) {
      if (attachments.length >= 8) { showStatus('Up to 8 files at a time.', true); break; }
      try { attachments.push(await toAttachment(f)); added++; } catch (err) { showStatus((f.name || 'File') + ': ' + err.message, true); }
    }
    if (!added) return;
    renderAttachments(); expandAsk(); fitAsk();
    showStatus('Add a note if you like (e.g. "this is for Sam"), then send.');
    askInput.focus();
  });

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
      askInput.value = text; expandAsk(); fitAsk();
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
    dot.title = health.ok ? 'All systems normal' : majorIssues().map(i => i.label + ': ' + i.message).join('\n');
  }
  $('#healthDot').addEventListener('click', () => {
    if (health.ok) showStatus('All systems normal.');
    else showStatus(majorIssues().map(i => i.label + ': ' + i.message).join(' · '), true);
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
  /**
   * Keeps this phone signed up for notifications: if it has notification permission but Wilma no longer has its
   * subscription (expired, or removed after a failed delivery), sign it up again quietly. At most every 6 hours.
   */
  async function healPush() {
    try {
      if (!pushSupported || !session || Notification.permission !== 'granted') return;
      const last = +(store.get('pushHeal2') || 0);
      if (Date.now() - last < 6 * 3600e3) return;
      const reg = await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub && !store.get('pushOn')) return;          // never turned on here
      if (!sub) {
        const { publicKey } = await api('pushKey');
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) });
      }
      const device = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || 'device';
      const { token } = await api('pushSubscribe', { endpoint: sub.endpoint, device });
      await savePushConfig(token);
      store.set('pushOn', '1'); store.set('pushHeal2', String(Date.now()));
    } catch (e) { /* offline or blocked: try again next time */ }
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
      const oldEndpoint = sub ? sub.endpoint : '';
      if (sub) await sub.unsubscribe();
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) });
      const device = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || 'device';
      const { token } = await api('pushSubscribe', { endpoint: sub.endpoint, device, oldEndpoint });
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
    tasks = h.tasks || tasks; today = h.today || today; if (h.groundTasks) groundTasks = h.groundTasks; if (h.tags) tags = h.tags;
    if (h.health) { health = h.health; renderHealth(); }
    briefing = h.briefing || null;
    events = h.events || events;
    if (h.weather) weather = h.weather;
    if (h.evening) evening = h.evening;
    if (h.maintenance) maint = h.maintenance;
    if (h.memory) memory = h.memory;
    if (h.trips) trips = h.trips;
    if (h.destinations) destinations = h.destinations;
    if (h.weekly !== undefined) weekly = h.weekly;
    if (h.texts) texts = h.texts;
  }
  async function loadHome() {
    $('#refreshBtn').classList.add('spin');
    try {
      const h = await api('home');
      applyHome(h);
      try { localStorage.setItem('wilma.home', JSON.stringify(h)); } catch (e) { /* storage full or unavailable */ }
      bgRender();
      updateWelcome();
      flushQueue();
    } catch (err) {
      if (/access code|signed out/i.test(err.message)) return signedOut(err.message);
      showStatus(isNetErr(err) ? 'Offline: showing your last saved copy.' : err.message, true);
    }
    $('#refreshBtn').classList.remove('spin');
  }

  // ---------- Welcome screen ----------
  let welcomeOpen = false, wlClock = null, bootShown = false;
  // Faint scrolling "data streams" for the welcome screen edges
  function streamText() {
    const hex = '0123456789ABCDEF';
    let out = '';
    for (let i = 0; i < 60; i++) { let l = ''; for (let j = 0; j < 4; j++) l += hex[Math.floor(Math.random() * 16)]; out += l + '\n'; }
    return out;
  }
  // Boot log: real checks, typed out one line at a time
  function bootLines() {
    const issues = health.ok ? [] : majorIssues();
    const has = (job) => issues.some(i => i.job === job || (job === 'calendar' && i.job === 'calendar'));
    const due = tasks.filter(t => t.status === 'open' && (t.focus || (t.due && t.due <= today))).length;
    const ev = (events || []).filter(e => e.date === today).length;
    return [
      ['Neural core', 'ONLINE', true],
      ['Calendar link', has('calendar') ? 'CHECK' : 'OK', !has('calendar')],
      ['Inbox monitor', has('processInbox') ? 'ATTN' : 'OK', !has('processInbox')],
      ['Weather array', weather && weather.current ? weather.current.temp + '° ' + String(weather.current.conditions).toUpperCase() : 'STANDBY', true],
      ['Task matrix', due + ' ACTIVE · ' + ev + ' EVENT' + (ev === 1 ? '' : 'S'), true],
      [issues.length ? issues.length + ' item(s) need attention' : 'All systems nominal', '', !issues.length]
    ];
  }
  function playBoot() {
    if (bootShown) return;
    bootShown = true;
    const box = $('#wlBoot'); box.replaceChildren();
    bootLines().forEach((l, i) => {
      const row = document.createElement('div');
      row.className = 'wl-line' + (l[2] ? '' : ' warn');
      row.style.animationDelay = (1.9 + i * 0.22) + 's';
      const k = document.createElement('span'); k.textContent = '› ' + l[0];
      const dots = document.createElement('span'); dots.className = 'wl-dots';
      const v = document.createElement('span'); v.className = 'wl-val'; v.textContent = l[1];
      row.append(k, dots, v);
      box.append(row);
    });
  }
  function showWelcome() {
    const w = $('#welcome');
    $('#wlGreet').textContent = greeting();
    document.querySelectorAll('.wl-stream').forEach(el => { el.textContent = streamText() + streamText(); });
    const tick = () => { $('#wlClock').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }); };
    tick(); wlClock = setInterval(tick, 1000);
    w.hidden = false; welcomeOpen = true;
    document.body.classList.add('wl-open');
    const close = () => {
      if (!welcomeOpen) return;
      welcomeOpen = false;
      w.classList.add('leaving');
      clearInterval(wlClock);
      document.body.classList.remove('wl-open');
      setTimeout(() => { w.hidden = true; w.classList.remove('leaving'); }, 520);
    };
    w.addEventListener('click', close, { once: true });
    w.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') close(); });
    setTimeout(() => w.focus(), 50);
  }
  function updateWelcome() {
    if (!welcomeOpen) return;
    const act_ = tasks.filter(t => t.status === 'open' && !(t.snoozeUntil && t.snoozeUntil > today));
    const due = act_.filter(t => t.focus || (t.due && t.due <= today)).length;
    const bits = [];
    const mi = majorIssues().length;
    if (!health.ok) bits.push(mi + ' thing' + (mi === 1 ? '' : 's') + ' need' + (mi === 1 ? 's' : '') + ' attention');
    bits.push(due ? due + ' to do today' : 'Nothing due today');
    if (weather && weather.current) bits.push(weather.current.temp + '° ' + String(weather.current.conditions).toLowerCase());
    const nowMs = Date.now();
    const next = (events || []).find(e => !e.allDay && new Date(e.start).getTime() > nowMs);
    if (next) bits.push('Next: ' + next.title + (next.date === today ? ' at ' + next.time : ' · ' + fmtDate(next.date)));
    const st = $('#wlStatus'); st.textContent = bits.join('  ·  '); st.classList.add('ready');
    $('#wlCore').textContent = health.ok ? 'NOMINAL' : 'ATTENTION';
    $('#wlCore').classList.toggle('warn', !health.ok);
    $('#wlTasks').textContent = due + ' TODAY';
    $('#wlEnv').textContent = weather && weather.current ? weather.current.temp + '° · ' + (weather.today ? weather.today.rainChance + '% RAIN' : '') : '--';
    if (tasks.length || events) playBoot();
  }

  // Opens a section on top of home. Browsers turn a navigation made while the page is still loading into a
  // replacement (so "back" would leave the app), so wait for the load to finish first.
  function pushView(h) {
    const go_ = () => { location.hash = h; };
    if (document.readyState === 'complete') setTimeout(go_, 0); else window.addEventListener('load', () => setTimeout(go_, 0), { once: true });
  }

  function start(opts) {
    const resumed = sess.get('open') === '1';   // this app window was already open (left open, not closed)
    sess.set('open', '1');
    $('#login').hidden = true;
    $('#app').hidden = false;
    $('#greeting').textContent = greeting();
    try { const cached = JSON.parse(localStorage.getItem('wilma.home') || 'null'); if (cached && cached.today === localDate(new Date())) { applyHome(cached); render(); } } catch (e) { /* no cache */ }
    const params = new URLSearchParams(location.search);
    const deepLink = params.get('tab');
    if (params.get('health')) setTimeout(() => $('#healthDot').click(), 1500);
    if (params.get('email')) scrollToEmail = true;
    if (params.get('park')) { focusParkTrip = { id: params.get('park'), until: Date.now() + 10000 }; if (!deepLink) setTimeout(() => go('trips'), 0); }
    if (params.get('shared')) loadShared();
    if (params.get('text')) setTimeout(() => openTextById(params.get('text')), 400);
    if (params.get('ask')) setTimeout(() => { askInput.focus(); askInput.scrollIntoView({ block: 'center' }); }, 300);
    if (location.search) history.replaceState(null, '', location.pathname + location.hash);
    if (deepLink && VIEWS[deepLink] && deepLink !== 'home') {
      // land on home first, then the section, so "back" returns home
      if (location.hash) history.replaceState(null, '', location.pathname);
      pushView(deepLink);
    } else if (location.hash) syncFromHash();
    else if (resumed && sess.get('view') && /^#[\w\/%.-]+$/.test(sess.get('view')) && !params.get('text') && !params.get('ask') && !params.get('shared') && !params.get('park')) {
      pushView(sess.get('view').slice(1));   // on top of home, so "back" still returns home
    }
    if (resumed) {
      const y = Number(sess.get('scroll')) || 0;
      if (y > 0) [350, 1200].forEach(ms => setTimeout(() => { if (window.scrollY < 10) window.scrollTo(0, y); }, ms));
    }
    if (pushSupported) currentSubscription().then(sub => $('#bellBtn').classList.toggle('on', !!sub)).catch(() => {});
    healPush();
    $('#dateline').textContent = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }) + '';
    loadHome();
    renderReply(false);
    if (opts && opts.welcome && !resumed && !deepLink && !params.get('text') && !params.get('ask') && !params.get('shared') && !params.get('health') && !location.hash) {
      showWelcome();
      updateWelcome();   // from the saved copy; refreshed when live data arrives
    }
  }

  $('#list').addEventListener('input', (e) => { const f = e.target; if (f.matches && f.matches(TEXT_FIELD)) { if (f.value) f.dataset.typed = '1'; else delete f.dataset.typed; } });
  $('#list').addEventListener('focusout', () => { if (renderPending) setTimeout(() => { if (renderPending && !typingInList()) bgRender(); }, 400); });
  setInterval(() => { if (!document.hidden && session) load(); }, 120000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && session) loadHome(); });

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }

  if (session) start({ welcome: true });
  else if (code) signIn().then(() => start({ welcome: true }), (err) => { if (/access code|locked/i.test(err.message)) { code = ''; store.del('code'); showLogin(err.message); } else start({ welcome: true }); });
  else showLogin();
})();
