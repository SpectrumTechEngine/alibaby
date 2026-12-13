// AliBaby: log sleep, feeds, bottles and nappies. Entries are kept on this device and,
// when signed in, in one shared baby log that a partner can join.
const KEY = 'alibaby-events-v1';
const PROFILE_KEY = 'alibaby-profile-v1'; // the baby's details and settings (shared with a partner)
const ME_KEY = 'alibaby-me-v1';           // this parent's own name
const PUSH_KEY = 'alibaby-push-v1';       // reminders on this phone
const PUSH_URL = 'https://europe-west1-ste-owner.cloudfunctions.net/alibabyPush';
const WIND_TEXT = 'Nap coming up, time to start winding down.';
const NAMES = { nap: 'Nap', night: 'Night sleep', wet: 'Wet nappy', dirty: 'Dirty nappy', both: 'Wet and dirty nappy' };
const TYPES = {
  sleep: [['nap', '☀️ Nap'], ['night', '🌙 Night sleep']],
  feed: [['left', 'Left tit'], ['right', 'Right tit'], ['both', 'Both sides'], ['unknown', 'Side not recorded']],
  bottle: [],
  diaper: [['wet', '💧 Wet'], ['dirty', '💩 Dirty'], ['both', '💧💩 Both']],
  pump: [['both', 'Both sides'], ['left', 'Left'], ['right', 'Right']],
  solids: [['some', 'Some'], ['bit', 'A little'], ['lots', 'Lots']],
  meds: [], growth: [], temp: []
};
// Which extra boxes each kind of entry has in the edit box.
const FIELDS = {
  sleep: [], feed: [], bottle: ['ml'], diaper: [], pump: ['ml'], solids: ['what', 'note'],
  meds: ['what', 'dose', 'note'], growth: ['weight', 'length', 'head'], temp: ['temp', 'note']
};
const ALL_FIELDS = ['ml', 'what', 'dose', 'weight', 'length', 'head', 'temp', 'note'];
const KIND_NAMES = { sleep: 'sleep', feed: 'breastfeed', bottle: 'bottle', diaper: 'nappy', pump: 'pumping', solids: 'solids', meds: 'medicine', growth: 'growth', temp: 'temperature' };
const TIMED = { sleep: true, feed: true };

function loadJSON(key, fallback) {
  try { const v = JSON.parse(localStorage.getItem(key)); return v === null ? fallback : v; } catch (e) { return fallback; }
}

let events = loadEvents();
let profile = loadJSON(PROFILE_KEY, null);
let me = loadJSON(ME_KEY, {});
let sharedCount = 1;    // how many people share this baby log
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
  if (!ev.by && me.name) ev.by = me.name; // who logged it, shown when a partner shares the log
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
  if (e.kind === 'pump') return 'Pumped' + (e.ml ? ', ' + e.ml + ' ml' : '') + (e.type === 'left' || e.type === 'right' ? ' (' + e.type + ')' : ' (both sides)');
  if (e.kind === 'solids') return 'Solids: ' + e.what + ({ bit: ' (a little)', some: ' (some)', lots: ' (lots)' }[e.type] || '');
  if (e.kind === 'meds') return 'Medicine: ' + e.what + (e.dose ? ', ' + e.dose : '');
  if (e.kind === 'growth') return 'Growth: ' + [e.weight && e.weight + ' kg', e.length && e.length + ' cm', e.head && 'head ' + e.head + ' cm'].filter(Boolean).join(', ');
  if (e.kind === 'temp') return 'Temperature ' + e.temp + ' °C';
  return NAMES[e.type] || e.type;
}

function iconFor(e) {
  if (e.kind === 'sleep') return e.type === 'nap' ? '☀️' : '🌙';
  if (e.kind === 'feed') return '🤱';
  if (e.kind === 'bottle') return '🍼';
  const extra = { pump: '🥛', solids: '🥣', meds: '💊', growth: '📏', temp: '🌡️' }[e.kind];
  if (extra) return extra;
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
  renderHero();
  renderNext();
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
  // Only the feed buttons this baby needs (chosen in setup); a feed already going always shows.
  const mode = feedMode();
  $('breasts').hidden = mode === 'bottle' && !feeding;
  $('feed-status').hidden = mode === 'bottle' && !feeding;
  $('bottle-row').hidden = mode === 'breast';
  $('bottle-row').classList.toggle('only', mode === 'bottle' && !feeding);
  document.querySelector('#feed-card .icon').textContent = mode === 'bottle' ? '🍼' : '🤱';
}

function feedMode() {
  return (profile && profile.feeding) || 'both';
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
    if (e.note) when += ' · ' + e.note;
    if (sharedCount > 1 && e.by) when += ' · ' + e.by;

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
  $('f-type-label').textContent = kind === 'solids' ? 'How much' : kind === 'pump' ? 'Side' : 'Type';
  $('f-what-label').textContent = kind === 'meds' ? 'Medicine name' : 'What food';
  ALL_FIELDS.forEach(n => { $('f-' + n + '-wrap').hidden = !FIELDS[kind].includes(n); });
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

function openEditor(ev, presetKind) {
  editing = ev;
  $('f-error').hidden = true;
  const kind = ev ? ev.kind : (presetKind || 'feed');
  $('edit-title').textContent = ev ? 'Change entry' : presetKind ? 'Add ' + KIND_NAMES[kind] : 'Add a missed entry';
  $('f-delete').hidden = !ev;
  $('f-kind').value = kind;
  fillTypes(kind, ev && ev.type);
  ALL_FIELDS.forEach(n => { $('f-' + n).value = ev && ev[n] != null ? ev[n] : ''; });
  if (ev) {
    $('f-start').value = toInput(ev.start);
    $('f-end').value = ev.end === null ? '' : toInput(ev.end);
  } else {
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

  const ev = { id: editing ? editing.id : newId(), kind, type: TYPES[kind].length ? $('f-type').value : kind, start, end };
  if (editing && editing.by) ev.by = editing.by;
  const f = FIELDS[kind], text = n => $('f-' + n).value.trim(), num = n => Number($('f-' + n).value);
  if (f.includes('ml')) {
    if (!num('ml') || num('ml') <= 0) return editError('Enter how many ml.');
    ev.ml = num('ml');
  }
  if (f.includes('what')) {
    if (!text('what')) return editError(kind === 'meds' ? 'Type the medicine name.' : 'Type what food.');
    ev.what = text('what');
  }
  if (f.includes('dose') && text('dose')) ev.dose = text('dose');
  if (kind === 'growth') {
    if (!(num('weight') > 0) && !(num('length') > 0)) return editError('Enter a weight or a height.');
    ['weight', 'length', 'head'].forEach(n => { if (num(n) > 0) ev[n] = num(n); });
  }
  if (kind === 'temp') {
    if (!(num('temp') >= 30 && num('temp') <= 45)) return editError('Enter a temperature between 30 and 45 °C.');
    ev.temp = num('temp');
  }
  if (f.includes('note') && text('note')) ev.note = text('note');
  $('edit').close();
  putEvent(ev);
}

// ---- Header: baby photo and name ----

function renderHero() {
  const photo = $('baby-photo');
  if (profile && profile.photo) {
    const img = document.createElement('img');
    img.src = profile.photo;
    img.alt = '';
    photo.replaceChildren(img);
  } else {
    photo.textContent = '👶';
  }
  const bits = profile ? [profile.babyName, AliPredict.ageText(profile.dob)].filter(Boolean) : [];
  $('baby-chip').textContent = !profile ? '⚙️ Set up your baby' : bits.length ? '⚙️ ' + bits.join(' · ') : '⚙️ Baby and settings';
}

// ---- Coming up: next nap and next feed ----

const MIN = 60000;
let confirming = null;  // 'nap' or 'feed' while the "has this happened?" question is showing
let confirmTimer = null;

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function nextRow(which, icon, title, sub, opts) {
  const b = el('button', 'next-row ' + which + (opts.due ? ' due' : ''));
  b.dataset.action = 'next-tap';
  b.dataset.which = which;
  b.disabled = !!opts.off;
  const text = el('span');
  text.append(el('b', '', title), el('small', '', sub));
  b.append(el('span', 'next-icon', icon), text);
  return b;
}

function confirmBox(which) {
  const box = el('div', 'confirm ' + which);
  const name = profile && profile.babyName;
  box.append(el('p', '', which === 'nap'
    ? 'Is ' + (name || 'the baby') + ' going to sleep now?'
    : 'Starting a feed now?'));
  const btns = el('div', 'btns');
  const yes = (label, type) => {
    const b = el('button', 'btn', label);
    b.dataset.action = 'next-yes';
    b.dataset.which = which;
    b.dataset.type = type;
    return b;
  };
  if (which === 'nap') btns.append(yes('☀️ Nap', 'nap'), yes('🌙 Night', 'night'));
  else if (which === 'bottle') {
    box.firstChild.textContent = 'Bottle now? How many ml?';
    const ml = el('input');
    ml.id = 'next-ml';
    ml.type = 'number';
    ml.min = '1';
    ml.inputMode = 'numeric';
    ml.placeholder = 'ml';
    ml.setAttribute('aria-label', 'Bottle amount in ml');
    const add = el('button', 'btn', '🍼 Add bottle');
    add.dataset.action = 'next-bottle-add';
    btns.append(ml, add);
  } else {
    if (feedMode() !== 'bottle') btns.append(yes('Left tit', 'left'), yes('Right tit', 'right'));
    if (feedMode() !== 'breast') {
      const b = el('button', 'btn', '🍼 Bottle');
      b.dataset.action = 'next-bottle';
      btns.append(b);
    }
  }
  const no = el('button', 'btn ghost', 'Not yet');
  no.dataset.action = 'next-no';
  btns.append(no);
  box.append(btns);
  return box;
}

function renderNext() {
  const now = Date.now();
  const p = AliPredict.next(events, profile, now);
  const name = profile && profile.babyName;
  $('next-title').textContent = name ? 'Coming up for ' + name : 'Coming up';
  if (p.sleeping && confirming === 'nap') confirming = null;
  if (p.feeding && confirming === 'feed') confirming = null;

  // Nap
  let nap;
  if (confirming === 'nap') nap = confirmBox('nap');
  else if (p.sleeping) nap = nextRow('nap', '😴', 'Sleeping now', 'Since ' + fmtTime(p.sleeping.start), { off: true });
  else if (p.nap) {
    const due = now >= p.nap.at;
    nap = nextRow('nap', '☀️', due ? 'Nap due now' : 'Next nap around ' + fmtTime(p.nap.at),
      (due ? 'It was due around ' + fmtTime(p.nap.at) : 'In ' + fmtDuration(p.nap.at - now)) + ' · '
        + fmtDuration(p.times.awakeMins * MIN) + ' after waking. Tap when it starts.', { due });
  } else nap = nextRow('nap', '☀️', 'Next nap', 'Log a sleep and the next nap time shows here.', { off: true });
  $('next-nap').replaceChildren(nap);

  // Feed (leave the ml box alone while someone is typing in it)
  let feed;
  if (confirming === 'bottle' && $('next-ml')) feed = null;
  else if (confirming === 'bottle') feed = confirmBox('bottle');
  else if (confirming === 'feed') feed = confirmBox('feed');
  else if (p.feeding) feed = nextRow('feed', '🤱', 'Feeding now', 'Since ' + fmtTime(p.feeding.start), { off: true });
  else if (p.feed) {
    const due = now >= p.feed.at;
    feed = nextRow('feed', '🍼', due ? 'Feed due now' : 'Next feed around ' + fmtTime(p.feed.at),
      (due ? 'It was due around ' + fmtTime(p.feed.at) : 'In ' + fmtDuration(p.feed.at - now)) + ' · '
        + fmtDuration(p.times.feedGapMins * MIN) + ' after the last feed started. Tap when it starts.', { due });
  } else feed = nextRow('feed', '🍼', 'Next feed', 'Log a feed and the next feed time shows here.', { off: true });
  if (feed) $('next-feed').replaceChildren(feed);

  // Wind-down message, a little before a nap is due (the parent can reword it or turn it off)
  const wind = profile ? profile.windDown !== false : true;
  const lead = ((profile && Number(profile.windMins)) || 15) * MIN;
  const show = wind && !p.sleeping && p.nap && now >= p.nap.at - lead && now < p.nap.at + 30 * MIN;
  $('winddown').hidden = !show;
  if (show) $('winddown-text').textContent = '🌙 ' + ((profile && profile.windText) || WIND_TEXT);

  $('next-note').textContent = 'A guess from ' + (name ? name + "'s" : 'the') + " recent logs. Follow your baby's cues."
    + (profile ? '' : ' Tap the baby photo to set the times.');
}

function askNext(which) {
  if (which === 'feed' && feedMode() === 'bottle') which = 'bottle'; // straight to the ml box
  confirming = which;
  clearTimeout(confirmTimer);
  // The question goes away by itself, except the ml box, which waits for the parent to type.
  if (which !== 'bottle') confirmTimer = setTimeout(() => { confirming = null; renderNext(); }, 15000);
  renderNext();
  if (which === 'bottle') $('next-ml').focus();
}

function addBottleFromNext() {
  const ml = Number($('next-ml').value);
  if (!ml || ml <= 0) { $('next-ml').focus(); return; }
  confirming = null;
  addInstant('bottle', 'bottle', { ml });
}

function answerNext(which, type) {
  confirming = null;
  clearTimeout(confirmTimer);
  startTimed(which === 'nap' ? 'sleep' : 'feed', type);
}

// ---- Setup and settings ----

const TIME_CHOICES = [30, 45, 60, 75, 90, 105, 120, 135, 150, 165, 180, 210, 240, 270, 300, 330, 360];
let setupFirst = false;  // true when it opened by itself for a new user
let setupPhoto = '';     // the photo being chosen (a small picture as text), '' for none
let timesTouched = false;
let setupChecked = false;

function fillTimes(id, value) {
  const sel = $(id);
  const list = TIME_CHOICES.includes(value) ? TIME_CHOICES : TIME_CHOICES.concat(value).sort((a, b) => a - b);
  sel.replaceChildren(...list.map(m => {
    const o = el('option', '', fmtDuration(m * MIN));
    o.value = m;
    return o;
  }));
  sel.value = value;
}

function showSetupPhoto() {
  const box = $('s-photo-preview');
  if (setupPhoto) {
    const img = el('img');
    img.src = setupPhoto;
    img.alt = '';
    box.replaceChildren(img);
  } else box.textContent = '👶';
  $('s-photo-remove').hidden = !setupPhoto;
}

function setupTimesTitle() {
  const age = AliPredict.ageText($('s-dob').value);
  $('s-times-title').textContent = age ? 'Suggested times for ' + age : 'Suggested times';
}

function showWindFields() {
  const on = $('s-wind-on').checked;
  $('s-wind-text-wrap').hidden = !on;
  $('s-wind-mins-wrap').hidden = !on;
}

function openSetup(first) {
  setupFirst = first;
  const p = profile || {};
  $('s-error').hidden = true;
  $('setup-title').textContent = first ? 'Welcome to AliBaby' : 'Baby and settings';
  $('setup-intro').hidden = !first;
  $('s-skip').hidden = first; // the first time, details must be gone through (every box is optional)
  $('s-save').textContent = first ? 'Continue' : 'Save';
  $('s-skip-note').hidden = !first;
  $('s-me').value = me.name || (user && user.displayName ? user.displayName.split(' ')[0] : '');
  $('s-baby').value = p.babyName || '';
  $('s-dob').value = p.dob || '';
  $('s-feeding').value = p.feeding || 'both';
  setupPhoto = p.photo || '';
  showSetupPhoto();
  const sug = AliPredict.suggested(p.dob);
  timesTouched = !!p.awakeMins;
  fillTimes('s-awake', Number(p.awakeMins) || sug.awakeMins);
  fillTimes('s-feedgap', Number(p.feedGapMins) || sug.feedGapMins);
  $('s-uselogs').checked = p.useLogs !== false;
  const la = AliPredict.learnedAwake(events, Date.now()), lf = AliPredict.learnedFeedGap(events, Date.now());
  $('s-learned').textContent = la || lf
    ? 'From the logs right now: ' + [la && 'awake about ' + fmtDuration(la * MIN), lf && 'feeds about every ' + fmtDuration(lf * MIN)].filter(Boolean).join(', ') + '.'
    : 'Once a few days are logged, the times move to match the baby. Untick to always use the times above.';
  $('s-wind-on').checked = p.windDown !== false;
  $('s-wind-text').value = p.windText || WIND_TEXT;
  $('s-wind-mins').value = String(p.windMins || 15);
  showWindFields();
  setupTimesTitle();
  renderPushBox();
  $('setup').showModal();
}

// For a brand-new user, once we know there's no baby set up here or in a shared log.
function maybeSetup() {
  if (setupChecked || profile) return;
  setupChecked = true;
  openSetup(true);
}

function saveProfileEverywhere() {
  localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
  if (sync && user && babyId) sync.saveProfile(babyId, profile).catch(syncProblem);
}

function saveSetup() {
  const dob = $('s-dob').value;
  if (dob && new Date(dob + 'T00:00:00').getTime() > Date.now()) {
    const p = $('s-error');
    p.textContent = "The date of birth hasn't happened yet.";
    p.hidden = false;
    return;
  }
  profile = {
    babyName: $('s-baby').value.trim(),
    dob,
    feeding: $('s-feeding').value,
    photo: setupPhoto,
    awakeMins: Number($('s-awake').value),
    feedGapMins: Number($('s-feedgap').value),
    useLogs: $('s-uselogs').checked,
    windDown: $('s-wind-on').checked,
    windText: $('s-wind-text').value.trim() || WIND_TEXT,
    windMins: Number($('s-wind-mins').value),
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Dublin',
    updated: Date.now()
  };
  saveProfileEverywhere();
  me = { name: $('s-me').value.trim() };
  localStorage.setItem(ME_KEY, JSON.stringify(me));
  if (sync && user && me.name) sync.saveMyName(user.uid, me.name).catch(() => {});
  $('setup').close();
  render();
}

// Shrinks a chosen photo to a small square, so it's quick to sync.
function shrinkPhoto(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const s = Math.min(img.width, img.height), size = 240;
      const c = document.createElement('canvas');
      c.width = c.height = size;
      c.getContext('2d').drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.8));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('photo')); };
    img.src = url;
  });
}

$('s-photo').addEventListener('change', async () => {
  const file = $('s-photo').files[0];
  $('s-photo').value = '';
  if (!file) return;
  try { setupPhoto = await shrinkPhoto(file); showSetupPhoto(); }
  catch (e) { alert("That photo couldn't be opened. Try a different one."); }
});
$('s-dob').addEventListener('change', () => {
  setupTimesTitle();
  if (timesTouched) return; // keep times the parent chose
  const sug = AliPredict.suggested($('s-dob').value);
  fillTimes('s-awake', sug.awakeMins);
  fillTimes('s-feedgap', sug.feedGapMins);
});
['s-awake', 's-feedgap'].forEach(id => $(id).addEventListener('change', () => { timesTouched = true; }));
$('s-wind-on').addEventListener('change', showWindFields);
// The first setup can't be closed with the Back or Escape key: it has to be gone through.
$('setup').addEventListener('cancel', e => { if (setupFirst) e.preventDefault(); });
$('setup').addEventListener('close', () => { if (setupFirst && !profile) $('setup').showModal(); }); // if a browser closes it anyway
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'next-ml') addBottleFromNext(); });
$('setup-form').addEventListener('submit', e => { e.preventDefault(); saveSetup(); });

// ---- Phone reminders (Web Push, the same way as Laptop Cam) ----

function isIPhone() { return /iPhone|iPad|iPod/.test(navigator.userAgent); }
function onHomeScreen() { return navigator.standalone === true || matchMedia('(display-mode: standalone)').matches; }
function pushSupported() { return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; }

function fromB64u(s) {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(b, c => c.charCodeAt(0));
}

async function pushCall(body) {
  const token = user ? await user.getIdToken() : null;
  const r = await fetch(PUSH_URL, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({ token, babyId }, body))
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'error ' + r.status);
  return j;
}

function pushMsg(text) {
  const p = $('push-msg');
  if (p) p.textContent = text;
}

function renderPushBox() {
  const box = $('s-push-box');
  $('s-push').hidden = false;
  const note = text => box.replaceChildren(el('p', 'small-note', text));
  if (isIPhone() && !onHomeScreen()) {
    return note('On iPhone, reminders only work once AliBaby is on the Home Screen. Tap the Share button, then "Add to Home Screen", open AliBaby from there, and come back here.');
  }
  if (!pushSupported()) return note("This browser can't show reminders. Try Chrome or Safari.");
  if (!user || !babyId) return note('Sign in with Google first (the button at the top), then turn reminders on here.');
  const st = loadJSON(PUSH_KEY, null);
  const parts = [];
  if (!st) {
    parts.push(el('p', 'small-note', 'Get a reminder on this phone shortly before a nap or feed is due, even when AliBaby is closed. Nothing is sent while the baby is asleep.'));
    const on = el('button', 'btn', '🔔 Turn on reminders');
    on.type = 'button';
    on.dataset.action = 'push-on';
    parts.push(on);
  } else {
    const check = (id, label, value) => {
      const l = el('label', 'check');
      const c = el('input');
      c.type = 'checkbox';
      c.id = id;
      c.checked = value !== false;
      c.addEventListener('change', pushPrefs);
      l.append(c, el('span', '', label));
      return l;
    };
    parts.push(check('push-naps', 'Before a nap (the wind-down message, if it is on)', st.naps),
      check('push-feeds', 'Before a feed', st.feeds));
    const test = el('button', 'btn ghost', 'Send a test reminder');
    test.type = 'button';
    test.dataset.action = 'push-test';
    const off = el('button', 'btn ghost', 'Turn off reminders on this phone');
    off.type = 'button';
    off.dataset.action = 'push-off';
    parts.push(test, off);
  }
  const msg = el('p', 'small-note');
  msg.id = 'push-msg';
  parts.push(msg);
  box.replaceChildren(...parts);
}

async function pushOn() {
  pushMsg('Turning on…');
  try {
    if (await Notification.requestPermission() !== 'granted') {
      throw new Error("Notifications are blocked for AliBaby. Allow them in the phone's settings, then try again.");
    }
    const reg = await navigator.serviceWorker.ready;
    const { key } = await pushCall({ op: 'key' });
    const old = await reg.pushManager.getSubscription();
    if (old) await old.unsubscribe();
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromB64u(key) });
    const r = await pushCall({ op: 'sub', sub: sub.toJSON(), naps: true, feeds: true });
    localStorage.setItem(PUSH_KEY, JSON.stringify({ id: r.id, naps: true, feeds: true }));
    if (profile && !profile.tz) { profile.tz = Intl.DateTimeFormat().resolvedOptions().timeZone; profile.updated = Date.now(); saveProfileEverywhere(); }
    renderPushBox();
    pushMsg('Reminders are on for this phone.');
  } catch (e) {
    pushMsg(/^error|Failed to fetch/.test(e.message) ? "Couldn't reach the reminder service. Check the internet connection and try again." : e.message);
  }
}

async function pushOff() {
  const st = loadJSON(PUSH_KEY, null);
  try {
    const reg = await navigator.serviceWorker.ready;
    const s = await reg.pushManager.getSubscription();
    if (s) await s.unsubscribe();
    if (st) await pushCall({ op: 'unsub', id: st.id });
  } catch (e) { /* turned off on this phone either way */ }
  localStorage.removeItem(PUSH_KEY);
  renderPushBox();
  pushMsg('Reminders are off for this phone.');
}

async function pushPrefs() {
  const st = loadJSON(PUSH_KEY, null);
  if (!st) return;
  st.naps = $('push-naps').checked;
  st.feeds = $('push-feeds').checked;
  localStorage.setItem(PUSH_KEY, JSON.stringify(st));
  try { await pushCall({ op: 'prefs', id: st.id, naps: st.naps, feeds: st.feeds }); pushMsg('Saved.'); }
  catch (e) { pushMsg("Couldn't save that. Check the internet connection."); }
}

async function pushTest() {
  const st = loadJSON(PUSH_KEY, null);
  if (!st) return;
  pushMsg('Sending…');
  try { await pushCall({ op: 'test', id: st.id }); pushMsg('Sent. It should show on this phone in a few seconds.'); }
  catch (e) { pushMsg(e.message === 'gone' ? 'This phone is no longer signed up. Turn reminders off and on again.' : "Couldn't send. Check the internet connection."); }
}

// ---- Sharing with a partner ----

function setShareText(text) {
  $('share-status').textContent = text;
}

function renderShare(baby) {
  const n = baby && baby.members ? baby.members.length : 1;
  sharedCount = n;
  setShareText(n > 1
    ? 'This log is shared by ' + n + ' people. You both see the same entries.'
    : 'Only you can see this log right now.');
}

// The shared baby log changed: who shares it, and the baby's details and settings.
function onBaby(baby) {
  renderShare(baby);
  const remote = baby && baby.profile;
  if (remote && (!profile || (remote.updated || 0) >= (profile.updated || 0))) {
    profile = remote;
    localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
    if ($('setup').open && setupFirst) $('setup').close(); // a partner already set the baby up
  } else if (profile && (!remote || (profile.updated || 0) > (remote.updated || 0))) {
    sync.saveProfile(babyId, profile).catch(syncProblem); // set up on this phone before signing in
  }
  render();
  maybeSetup();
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
    profile = null; // use the baby details from the shared log
    localStorage.removeItem(PROFILE_KEY);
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
      ? "AliBaby can't read this file. It needs columns called Type and Start."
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
  else if (a === 'extras') $('extras').showModal();
  else if (a === 'extras-close') $('extras').close();
  else if (a === 'extra') { $('extras').close(); openEditor(null, btn.dataset.kind); }
  else if (a === 'settings') { if (!$('setup').open) openSetup(false); }
  else if (a === 'setup-skip') { if (!setupFirst) $('setup').close(); }
  else if (a === 'photo-remove') { setupPhoto = ''; showSetupPhoto(); }
  else if (a === 'next-tap') askNext(btn.dataset.which);
  else if (a === 'next-yes') answerNext(btn.dataset.which, btn.dataset.type);
  else if (a === 'next-bottle') askNext('bottle');
  else if (a === 'next-bottle-add') addBottleFromNext();
  else if (a === 'next-no') { confirming = null; clearTimeout(confirmTimer); renderNext(); }
  else if (a === 'push-on') pushOn();
  else if (a === 'push-off') pushOff();
  else if (a === 'push-test') pushTest();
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
setInterval(renderNext, 20000);
setInterval(render, 60000); // keeps "today" right after midnight
render();

// ---- What the chat helper is told about the baby (chat.js asks for this) ----

function aiContext() {
  const lines = ['Right now it is ' + fmtDate(Date.now(), true) + ', ' + fmtTime(Date.now()) + '.'];
  if (profile) {
    const age = AliPredict.ageText(profile.dob);
    lines.push("The baby's name: " + (profile.babyName || 'not given') + (profile.dob ? '. Born ' + profile.dob + ' (' + age + ' old)' : '') + '.');
  }
  if (me.name) lines.push("The parent asking is called " + me.name + " (don't use their name in every answer).");
  const p = AliPredict.next(events, profile, Date.now());
  lines.push("The app's own rough guesses: next nap " + (p.sleeping ? '(asleep now)' : p.nap ? 'around ' + fmtTime(p.nap.at) : 'unknown')
    + ', next feed ' + (p.feeding ? '(feeding now)' : p.feed ? 'around ' + fmtTime(p.feed.at) : 'unknown')
    + '. Times used: awake ' + fmtDuration(p.times.awakeMins * MIN) + (p.times.awakeFromLogs ? ' (from the logs)' : ' (set by the parent)')
    + ', ' + fmtDuration(p.times.feedGapMins * MIN) + ' between feeds' + (p.times.feedFromLogs ? ' (from the logs)' : ' (set by the parent)') + '.');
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
  stopWatching.push(sync.watchBaby(babyId, onBaby, () => maybeSetup()));
}

async function connect(u) {
  setSyncText('Signed in. Syncing…');
  try {
    babyId = await sync.findOrMakeBaby(u.uid);
  } catch (err) {
    syncProblem(err);
    maybeSetup();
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
      btn.classList.remove('small');
      setSyncText('Not signed in. Entries are saved on this device only.');
      maybeSetup();
      return;
    }
    btn.textContent = 'Sign out';
    btn.classList.add('small');
    if (me.name) mod.saveMyName(u.uid, me.name).catch(() => {});
    connect(u);
  });
}).catch(() => {
  setSyncText('Sync is unavailable right now. Entries are saved on this device only.');
  maybeSetup();
});
setTimeout(maybeSetup, 8000); // in case sync is very slow to answer
