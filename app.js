// AliBaby: log sleep, feeds, bottles and nappies. Entries are kept on this device and,
// when signed in, in one shared baby log that a partner can join.
const KEY = 'alibaby-events-v1';
const NAMES = { nap: 'Nap', night: 'Night sleep', wet: 'Wet nappy', dirty: 'Dirty nappy', both: 'Wet and dirty nappy' };
const TYPES = {
  sleep: [['nap', '☀️ Nap'], ['night', '🌙 Night sleep']],
  feed: [['left', 'Left tit'], ['right', 'Right tit'], ['both', 'Both sides'], ['unknown', 'Side not recorded']],
  bottle: [],
  diaper: [['wet', '💧 Wet'], ['dirty', '💩 Dirty'], ['both', '💧💩 Both']]
};
const TIMED = { sleep: true, feed: true };

let events = loadEvents();
let user = null;        // the signed-in Google user, or null
let sync = null;        // the sync module, once it has loaded
let babyId = null;      // the shared baby log in use, once signed in
let stopWatching = [];
let viewDay = null;     // start of the day being shown; null means today
let weekOffset = 0;     // 0 = this week, -1 = last week, and so on
let editing = null;     // the entry open in the edit box; null when adding a missed one

const $ = id => document.getElementById(id);

function setSyncText(text) {
  $('sync-status').textContent = text;
}

function syncProblem(err) {
  setSyncText('Sync problem: ' + (err.code || err.message));
}

function pushRemote(ev) {
  if (sync && user && babyId) sync.saveEventRemote(babyId, ev).catch(syncProblem);
}

function deleteRemote(id) {
  if (sync && user && babyId) sync.deleteEventRemote(babyId, id).catch(syncProblem);
}

function loadEvents() {
  try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch (e) { return []; }
}

function saveEvents() {
  localStorage.setItem(KEY, JSON.stringify(events));
}

function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

// ---- Days and times ----

function dayStart(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function addDays(ms, n) { // safe across clock changes
  const d = new Date(ms);
  d.setDate(d.getDate() + n);
  return d.getTime();
}

function todayStart() { return dayStart(Date.now()); }
function shownDay() { return viewDay === null ? todayStart() : viewDay; }
function endOf(e) { return e.end === null ? Date.now() : e.end; }

function fmtTime(ms) {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function fmtDate(ms, long) {
  return new Date(ms).toLocaleDateString([], long
    ? { weekday: 'long', day: 'numeric', month: 'long' }
    : { weekday: 'short', day: 'numeric', month: 'short' });
}

function fmtDuration(ms) {
  const mins = Math.max(0, Math.round(ms / 60000));
  const h = Math.floor(mins / 60);
  return h ? h + 'h ' + (mins % 60) + 'm' : mins + 'm';
}

function dayTitle(from) {
  const t = todayStart();
  if (from === t) return 'Today';
  if (from === addDays(t, -1)) return 'Yesterday';
  return fmtDate(from, true);
}

// Time on the clock, with the date added when it isn't on the day being shown.
function fmtWhen(ms, from) {
  return dayStart(ms) === from ? fmtTime(ms) : fmtDate(ms) + ', ' + fmtTime(ms);
}

// For the edit box: a time as "2026-12-11T14:05" (local time).
function toInput(ms) {
  const d = new Date(ms), two = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) + 'T' + two(d.getHours()) + ':' + two(d.getMinutes());
}

function fromInput(value) {
  return value ? new Date(value).getTime() : NaN;
}

// ---- Entries ----

function activeEvent(kind) {
  return events.find(e => e.kind === kind && e.end === null) || null;
}

function putEvent(ev) {
  events = events.filter(e => e.id !== ev.id);
  events.push(ev);
  saveEvents();
  pushRemote(ev);
  render();
}

function startTimed(kind, type) {
  if (activeEvent(kind)) return;
  putEvent({ id: newId(), kind, type, start: Date.now(), end: null });
}

function stopTimed(kind) {
  const ev = activeEvent(kind);
  if (ev) putEvent(Object.assign({}, ev, { end: Date.now() }));
}

function addInstant(kind, type, extra) {
  const now = Date.now();
  putEvent(Object.assign({ id: newId(), kind, type, start: now, end: now }, extra || {}));
}

function removeEvent(id) {
  events = events.filter(e => e.id !== id);
  saveEvents();
  deleteRemote(id);
  render();
}

function labelFor(e) {
  if (e.kind === 'sleep') return NAMES[e.type];
  if (e.kind === 'feed') {
    if (e.type === 'left' || e.type === 'right') return 'Feed, ' + e.type + ' tit';
    return e.type === 'both' ? 'Feed, both sides' : 'Breastfeed';
  }
  if (e.kind === 'bottle') return 'Bottle, ' + e.ml + ' ml';
  return NAMES[e.type] || e.type;
}

function iconFor(e) {
  if (e.kind === 'sleep') return e.type === 'nap' ? '☀️' : '🌙';
  if (e.kind === 'feed') return '🤱';
  if (e.kind === 'bottle') return '🍼';
  return { wet: '💧', dirty: '💩', both: '💧💩' }[e.type] || '🧷';
}

// Entries for one day. Sleep counts on every day it touches (a night sleep shows on both days).
function dayEntries(from) {
  const to = addDays(from, 1);
  return events
    .filter(e => e.kind === 'sleep' ? e.start < to && endOf(e) > from : e.start >= from && e.start < to)
    .sort((a, b) => b.start - a.start);
}

// Totals for one day. Only the part of a sleep inside the day counts towards that day.
function dayStats(from) {
  const to = addDays(from, 1);
  const s = { sleepMs: 0, feeds: 0, bottles: 0, ml: 0, nappies: 0, any: false };
  dayEntries(from).forEach(e => {
    s.any = true;
    if (e.kind === 'sleep') s.sleepMs += Math.min(endOf(e), to) - Math.max(e.start, from);
    if (e.kind === 'feed') s.feeds++;
    if (e.kind === 'bottle') { s.bottles++; s.ml += Number(e.ml) || 0; }
    if (e.kind === 'diaper') s.nappies++;
  });
  return s;
}

// ---- Drawing the screen ----

function render() {
  updateButtons();
  renderDay();
  renderSummary();
  renderWeek();
  updateTimers();
}

function updateButtons() {
  const sleeping = activeEvent('sleep');
  const feeding = activeEvent('feed');
  document.querySelectorAll('[data-action="sleep-start"]').forEach(b => { b.disabled = !!sleeping; });
  document.querySelectorAll('[data-action="feed-start"]').forEach(b => {
    b.disabled = !!feeding;
    b.classList.toggle('on', !!feeding && feeding.type === b.dataset.type); // the side in use stays lit
  });
  $('sleep-stop').hidden = !sleeping;
  $('feed-stop').hidden = !feeding;
}

function fmtClock(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600), m = Math.floor(total % 3600 / 60), s = total % 60;
  const two = n => String(n).padStart(2, '0');
  return h ? h + ':' + two(m) + ':' + two(s) : m + ':' + two(s);
}

function showTimer(statusId, cardId, ev, liveLabel, idleText) {
  const el = $(statusId);
  el.textContent = ev ? liveLabel + '  ' + fmtClock(Date.now() - ev.start) : idleText;
  el.classList.toggle('live', !!ev);
  $(cardId).classList.toggle('running', !!ev);
}

function updateTimers() {
  const s = activeEvent('sleep');
  showTimer('sleep-status', 'sleep-card', s, s && s.type === 'nap' ? '☀️ Napping' : '🌙 Sleeping', 'Not sleeping');
  const f = activeEvent('feed');
  showTimer('feed-status', 'feed-card', f, f ? (f.type === 'left' ? 'Left tit' : 'Right tit') : '', 'Not feeding');
}

function renderDay() {
  const from = shownDay();
  const isToday = from === todayStart();
  $('day-title').textContent = dayTitle(from);
  $('day-next').disabled = isToday;
  $('day-today').hidden = isToday;

  const ul = $('list');
  ul.replaceChildren();
  const items = dayEntries(from);
  if (!items.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = isToday ? 'Nothing logged today yet. Tap a button above to start. ✨' : 'Nothing logged on this day.';
    ul.appendChild(li);
    return;
  }
  items.forEach(e => {
    const li = document.createElement('li');
    li.className = 'entry ' + e.kind;
    let when = fmtWhen(e.start, from);
    if (e.end === null) when += ' · still going';
    else if (e.end > e.start) when += ' to ' + fmtWhen(e.end, from) + ' · ' + fmtDuration(e.end - e.start);

    const main = document.createElement('button');
    main.className = 'entry-main';
    main.dataset.action = 'edit';
    main.dataset.id = e.id;
    main.setAttribute('aria-label', 'Change ' + labelFor(e));
    const icon = document.createElement('span');
    icon.className = 'entry-icon';
    icon.textContent = iconFor(e);
    const text = document.createElement('span');
    text.className = 'entry-text';
    const title = document.createElement('b');
    title.textContent = labelFor(e);
    const time = document.createElement('small');
    time.textContent = when;
    text.append(title, time);
    main.append(icon, text);

    const del = document.createElement('button');
    del.className = 'del';
    del.textContent = '✕';
    del.title = 'Delete';
    del.setAttribute('aria-label', 'Delete ' + labelFor(e));
    del.dataset.action = 'delete';
    del.dataset.id = e.id;
    li.append(main, del);
    ul.appendChild(li);
  });
}

function renderSummary() {
  const s = dayStats(shownDay());
  const chips = [
    ['sleep', '🌙', fmtDuration(s.sleepMs), 'sleep'],
    ['feed', '🤱', String(s.feeds), s.feeds === 1 ? 'feed' : 'feeds'],
    ['bottle', '🍼', s.ml + ' ml', s.bottles + (s.bottles === 1 ? ' bottle' : ' bottles')],
    ['diaper', '🧷', String(s.nappies), s.nappies === 1 ? 'nappy' : 'nappies']
  ];
  $('summary').replaceChildren(...chips.map(([kind, emoji, value, label]) => {
    const chip = document.createElement('div');
    chip.className = 'chip ' + kind;
    const icon = document.createElement('span');
    icon.className = 'chip-icon';
    icon.textContent = emoji;
    const text = document.createElement('div');
    const b = document.createElement('b');
    b.textContent = value;
    const small = document.createElement('small');
    small.textContent = label;
    text.append(b, small);
    chip.append(icon, text);
    return chip;
  }));
}

function weekStart(offset) {
  const t = todayStart();
  const sinceMonday = (new Date(t).getDay() + 6) % 7;
  return addDays(t, -sinceMonday + offset * 7);
}

function cell(row, text, tag) {
  const c = document.createElement(tag || 'td');
  if (text instanceof Node) c.appendChild(text); else c.textContent = text;
  row.appendChild(c);
  return c;
}

// The trends card: one row per day of the week, then totals and daily averages.
function renderWeek() {
  const from = weekStart(weekOffset);
  const today = todayStart();
  $('week-title').textContent = weekOffset === 0 ? 'This week' : weekOffset === -1 ? 'Last week' : 'Week of ' + fmtDate(from);
  $('week-next').disabled = weekOffset >= 0;

  const body = $('week-body');
  body.replaceChildren();
  const total = { sleepMs: 0, feeds: 0, ml: 0, nappies: 0 };
  let days = 0;
  for (let i = 0; i < 7; i++) {
    const d = addDays(from, i);
    if (d > today) break; // no rows for days still to come
    const s = dayStats(d);
    const row = document.createElement('tr');
    if (d === shownDay()) row.className = 'shown';
    const link = document.createElement('button');
    link.className = 'link';
    link.dataset.action = 'goto-day';
    link.dataset.day = d;
    link.textContent = d === today ? 'Today' : fmtDate(d);
    cell(row, link);
    if (s.any) {
      days++;
      total.sleepMs += s.sleepMs; total.feeds += s.feeds; total.ml += s.ml; total.nappies += s.nappies;
      cell(row, fmtDuration(s.sleepMs)); cell(row, s.feeds); cell(row, s.ml); cell(row, s.nappies);
    } else {
      cell(row, '–'); cell(row, '–'); cell(row, '–'); cell(row, '–');
    }
    body.appendChild(row);
  }

  const foot = $('week-foot');
  foot.replaceChildren();
  if (!days) {
    const row = document.createElement('tr');
    cell(row, 'Nothing logged this week.').colSpan = 5;
    foot.appendChild(row);
    return;
  }
  const one = n => (Math.round(n * 10) / 10).toString();
  const totals = document.createElement('tr');
  [ 'Total', fmtDuration(total.sleepMs), total.feeds, total.ml, total.nappies ].forEach(t => cell(totals, t));
  const avg = document.createElement('tr');
  [ 'Average a day', fmtDuration(total.sleepMs / days), one(total.feeds / days), Math.round(total.ml / days), one(total.nappies / days) ]
    .forEach(t => cell(avg, t));
  foot.append(totals, avg);
  $('week-note').textContent = 'Averages are over the ' + days + (days === 1 ? ' day' : ' days') + ' with entries.';
}

// ---- Edit box (change an entry, or add one you forgot) ----

function fillTypes(kind, chosen) {
  const sel = $('f-type');
  sel.replaceChildren(...TYPES[kind].map(([value, text]) => {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = text;
    return o;
  }));
  if (chosen) sel.value = chosen;
  $('f-type-wrap').hidden = !TYPES[kind].length;
  $('f-ml-wrap').hidden = kind !== 'bottle';
  $('f-end-wrap').hidden = !TIMED[kind];
  $('f-start-label').textContent = TIMED[kind] ? 'Started' : 'Time';
}

// Sensible times for a new missed entry: just now on today, midday on a past day.
function defaultTimes(kind) {
  const length = kind === 'sleep' ? 3600000 : 15 * 60000;
  const isToday = shownDay() === todayStart();
  const end = isToday ? Date.now() : shownDay() + 12 * 3600000;
  $('f-start').value = toInput(TIMED[kind] ? end - length : end);
  $('f-end').value = TIMED[kind] ? toInput(end) : '';
}

function openEditor(ev) {
  editing = ev;
  $('f-error').hidden = true;
  $('edit-title').textContent = ev ? 'Change entry' : 'Add a missed entry';
  $('f-delete').hidden = !ev;
  const kind = ev ? ev.kind : 'feed';
  $('f-kind').value = kind;
  fillTypes(kind, ev && ev.type);
  if (ev) {
    $('f-start').value = toInput(ev.start);
    $('f-end').value = ev.end === null ? '' : toInput(ev.end);
    $('f-ml').value = ev.ml || '';
  } else {
    $('f-ml').value = '';
    defaultTimes(kind);
  }
  $('edit').showModal();
}

function editError(text) {
  const p = $('f-error');
  p.textContent = text;
  p.hidden = false;
}

function saveEditor() {
  const kind = $('f-kind').value;
  const soon = Date.now() + 60000;
  const start = fromInput($('f-start').value);
  if (isNaN(start)) return editError('Pick a time.');
  if (start > soon) return editError("That time hasn't happened yet.");

  let end = start;
  if (TIMED[kind]) {
    end = $('f-end').value ? fromInput($('f-end').value) : null;
    if (end !== null && end < start) return editError('The end time is before the start time.');
    if (end !== null && end > soon) return editError("The end time hasn't happened yet.");
    if (end === null) {
      const other = events.find(e => e.kind === kind && e.end === null && (!editing || e.id !== editing.id));
      if (other) return editError('A ' + (kind === 'sleep' ? 'sleep' : 'feed') + ' is already going. Give this one an end time, or stop the other one first.');
    }
  }

  const ev = { id: editing ? editing.id : newId(), kind, type: kind === 'bottle' ? 'bottle' : $('f-type').value, start, end };
  if (kind === 'bottle') {
    const ml = Number($('f-ml').value);
    if (!ml || ml <= 0) return editError('Enter how many ml.');
    ev.ml = ml;
  }
  $('edit').close();
  putEvent(ev);
}

// ---- Sharing with a partner ----

function setShareText(text) {
  $('share-status').textContent = text;
}

function renderShare(baby) {
  const n = baby && baby.members ? baby.members.length : 1;
  setShareText(n > 1
    ? 'This log is shared by ' + n + ' people. You both see the same entries.'
    : 'Only you can see this log right now.');
}

async function invite() {
  if (!user || !babyId) return;
  try {
    const code = await sync.makeInvite(babyId, user.uid);
    $('invite-code').textContent = code;
    $('invite-out').hidden = false;
  } catch (err) {
    setShareText('Could not make a code: ' + (err.code || err.message));
  }
}

async function join() {
  if (!user) return;
  const code = $('join-code').value.trim().toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(code)) { alert('The code is 6 letters and numbers.'); return; }
  if (!confirm("Join your partner's log? You'll see and add to the same entries as them.")) return;
  try {
    babyId = await sync.joinWithCode(user.uid, code);
    $('join-code').value = '';
    events = [];
    saveEvents();
    watchBabyLog();
    render();
  } catch (err) {
    setShareText(err.message === 'bad-code'
      ? "That code didn't work. Check it, or ask for a new one (codes last 24 hours and work once)."
      : 'Could not join: ' + (err.code || err.message));
  }
}

// ---- Huckleberry import ----

let pendingImport = null; // what was read from the file, waiting for "Import"

function fmtFullDate(ms) {
  return new Date(ms).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
}

function plural(n, one, many) {
  return n + ' ' + (n === 1 ? one : many);
}

function previewImport(text) {
  $('import-status').textContent = '';
  $('import-preview').hidden = true;
  pendingImport = null;
  let result;
  try {
    result = HuckImport.read(text, events);
  } catch (err) {
    $('import-status').textContent = err.message === 'not-huckleberry'
      ? "This doesn't look like a Huckleberry export (it needs Type and Start columns)."
      : 'That file is empty or could not be read.';
    return;
  }
  const r = result.report;
  const lines = [];
  if (result.events.length) {
    lines.push('Found: ' + [
      plural(r.sleep, 'sleep', 'sleeps'), plural(r.feed, 'breastfeed', 'breastfeeds'),
      plural(r.bottle, 'bottle', 'bottles'), plural(r.diaper, 'nappy', 'nappies')
    ].join(', ') + '.');
    lines.push('Dates: ' + fmtFullDate(r.first) + ' to ' + fmtFullDate(r.last) + '. If those look wrong, don\'t import.');
  } else {
    lines.push('Nothing new to bring in.');
  }
  if (r.already) lines.push(plural(r.already, 'entry is', 'entries are') + ' already in AliBaby, so ' + (r.already === 1 ? 'it' : 'they') + ' will be skipped.');
  const skipped = Object.keys(r.skipped).map(k => r.skipped[k] + ' ' + k);
  if (skipped.length) lines.push("Left out (AliBaby doesn't track these yet): " + skipped.join(', ') + '.');
  if (r.unreadable) lines.push(plural(r.unreadable, 'row', 'rows') + ' could not be read and will be left out.');

  $('import-report').replaceChildren(...lines.map(t => {
    const li = document.createElement('li');
    li.textContent = t;
    return li;
  }));
  $('import-go').hidden = !result.events.length;
  $('import-go').textContent = 'Import ' + plural(result.events.length, 'entry', 'entries');
  $('import-preview').hidden = false;
  pendingImport = result.events.length ? result.events : null;
}

function runImport() {
  if (!pendingImport) return;
  const list = pendingImport;
  pendingImport = null;
  const ids = new Set(list.map(e => e.id));
  events = events.filter(e => !ids.has(e.id)).concat(list);
  saveEvents();
  if (sync && user && babyId) sync.saveManyRemote(babyId, list).catch(syncProblem);
  $('import-preview').hidden = true;
  $('import-status').textContent = 'Imported ' + plural(list.length, 'entry', 'entries') + '. Use the arrows on the day card or the week card to look back.';
  render();
}

$('import-file').addEventListener('change', async () => {
  const file = $('import-file').files[0];
  if (!file) return;
  const text = await file.text();
  $('import-file').value = ''; // so the same file can be picked again
  previewImport(text);
});

// ---- Buttons ----

document.addEventListener('click', e => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const a = btn.dataset.action;
  if (a === 'sleep-start') startTimed('sleep', btn.dataset.type);
  else if (a === 'sleep-stop') stopTimed('sleep');
  else if (a === 'feed-start') startTimed('feed', btn.dataset.type);
  else if (a === 'feed-stop') stopTimed('feed');
  else if (a === 'diaper') addInstant('diaper', btn.dataset.type);
  else if (a === 'bottle') {
    const input = $('ml');
    const ml = Number(input.value);
    if (!ml || ml <= 0) { alert('Enter how many ml.'); return; }
    addInstant('bottle', 'bottle', { ml });
    input.value = '';
  } else if (a === 'delete') {
    if (confirm('Delete this entry?')) removeEvent(btn.dataset.id);
  } else if (a === 'edit') {
    const ev = events.find(x => x.id === btn.dataset.id);
    if (ev) openEditor(ev);
  } else if (a === 'add-missed') openEditor(null);
  else if (a === 'edit-cancel') $('edit').close();
  else if (a === 'edit-delete') {
    if (editing && confirm('Delete this entry?')) { $('edit').close(); removeEvent(editing.id); }
  } else if (a === 'day-prev') { viewDay = addDays(shownDay(), -1); render(); }
  else if (a === 'day-next') { const n = addDays(shownDay(), 1); viewDay = n >= todayStart() ? null : n; render(); }
  else if (a === 'day-today') { viewDay = null; render(); }
  else if (a === 'goto-day') {
    const d = Number(btn.dataset.day);
    viewDay = d === todayStart() ? null : d;
    render();
    $('today-card').scrollIntoView({ behavior: 'smooth' });
  } else if (a === 'week-prev') { weekOffset--; renderWeek(); }
  else if (a === 'week-next') { if (weekOffset < 0) weekOffset++; renderWeek(); }
  else if (a === 'import-go') runImport();
  else if (a === 'import-cancel') { pendingImport = null; $('import-preview').hidden = true; }
  else if (a === 'invite') invite();
  else if (a === 'join') join();
  else if (a === 'sync' && sync) {
    const action = user ? sync.signOutUser() : sync.signIn();
    action.catch(err => setSyncText('Sign-in problem: ' + (err.code || err.message)));
  }
});

$('f-kind').addEventListener('change', () => {
  const kind = $('f-kind').value;
  fillTypes(kind);
  if (!editing) defaultTimes(kind);
});

$('edit-form').addEventListener('submit', e => {
  e.preventDefault();
  saveEditor();
});

setInterval(() => { updateTimers(); renderSummary(); }, 1000);
setInterval(render, 60000); // keeps "today" right after midnight
render();

// ---- What the chat helper is told about the baby (chat.js asks for this) ----

function aiContext() {
  const lines = ['Right now it is ' + fmtDate(Date.now(), true) + ', ' + fmtTime(Date.now()) + '.'];
  const sleeping = activeEvent('sleep'), feeding = activeEvent('feed');
  if (sleeping) lines.push('Asleep right now (' + NAMES[sleeping.type] + ') since ' + fmtTime(sleeping.start) + '.');
  if (feeding) lines.push('Feeding right now since ' + fmtTime(feeding.start) + '.');
  if (!events.length) return lines.concat('Nothing has been logged yet.').join('\n');

  // Every entry from the last 3 days, oldest first
  const from = addDays(todayStart(), -2);
  lines.push('', 'Every entry from the last 3 days, oldest first:');
  events.filter(e => endOf(e) >= from).sort((a, b) => a.start - b.start).forEach(e => {
    let when = fmtDate(e.start) + ' ' + fmtTime(e.start);
    if (TIMED[e.kind]) when += e.end === null ? ' until now' : ' to ' + fmtTime(e.end) + ' (' + fmtDuration(e.end - e.start) + ')';
    lines.push('- ' + when + ': ' + labelFor(e));
  });

  // Daily totals for this week and the 3 weeks before
  lines.push('', 'Daily totals, this week and the 3 weeks before (days with nothing logged are left out; today is so far):');
  for (let d = weekStart(-3); d <= todayStart(); d = addDays(d, 1)) {
    const s = dayStats(d);
    if (!s.any) continue;
    lines.push('- ' + fmtDate(d) + ': sleep ' + fmtDuration(s.sleepMs) + ', ' + s.feeds + ' breastfeeds, '
      + s.bottles + ' bottles (' + s.ml + ' ml), ' + s.nappies + ' nappies');
  }
  const first = events.reduce((m, e) => Math.min(m, e.start), Infinity);
  lines.push('', 'The first entry in the app is from ' + fmtDate(first, true) + ' ' + new Date(first).getFullYear() + '.');
  return lines.join('\n');
}
window.aliBabyContext = aiContext;

// ---- Sync ----

function stopAll() {
  stopWatching.forEach(stop => stop());
  stopWatching = [];
}

function watchBabyLog() {
  stopAll();
  stopWatching.push(sync.watchEvents(babyId, list => {
    events = list;
    saveEvents();
    render();
    setSyncText('Signed in and synced.');
  }, syncProblem));
  stopWatching.push(sync.watchBaby(babyId, renderShare, () => {}));
}

async function connect(u) {
  setSyncText('Signed in. Syncing…');
  try {
    babyId = await sync.findOrMakeBaby(u.uid);
  } catch (err) {
    syncProblem(err);
    return;
  }
  if (user !== u) return; // signed out while we waited
  $('share-card').hidden = false;
  events.forEach(pushRemote); // send up anything logged on this device before signing in
  watchBabyLog();
}

// Load sync separately, so the app still works on this device if Firebase can't load.
import('./sync.js').then(mod => {
  sync = mod;
  const btn = $('sync-btn');
  btn.hidden = false;
  mod.watchUser(u => {
    stopAll();
    if (user && !u) mod.forgetBaby(user.uid);
    user = u;
    babyId = null;
    $('share-card').hidden = true;
    $('invite-out').hidden = true;
    if (!u) {
      btn.textContent = 'Sign in with Google';
      setSyncText('Not signed in. Entries are saved on this device only.');
      return;
    }
    btn.textContent = 'Sign out';
    connect(u);
  });
}).catch(() => setSyncText('Sync is unavailable right now. Entries are saved on this device only.'));
