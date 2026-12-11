// AliBaby: read a Huckleberry "Export tracking data as CSV" file and turn its rows into AliBaby entries.
// Huckleberry doesn't publish its file layout, so this reads it loosely (columns are found by
// name: Type, Start, End, Duration, Start Condition, Start Location, End Condition, Notes)
// and reports what it found before anything is saved.
window.HuckImport = (function () {
  const HOUR = 3600000;

  // Splits CSV text into rows of fields (handles quotes, commas inside quotes and Windows line ends).
  function parseCsv(text) {
    text = text.replace(/^﻿/, '');
    const rows = [];
    let row = [], field = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
        } else field += c;
      } else if (c === '"') quoted = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(field); rows.push(row); row = []; field = '';
      } else field += c;
    }
    if (field || row.length) { row.push(field); rows.push(row); }
    return rows.filter(r => r.some(f => f.trim()));
  }

  // Returns a date reader. For dates like 05/06/2026 it works out from the whole file whether
  // the day or the month comes first (a number over 12 gives it away).
  function dateReader(samples) {
    let dayFirst = null;
    for (const s of samples) {
      const m = /^(\d{1,2})[\/.](\d{1,2})[\/.]/.exec(s);
      if (!m) continue;
      if (+m[1] > 12) { dayFirst = true; break; }
      if (+m[2] > 12) { dayFirst = false; break; }
    }
    return function (s) {
      s = (s || '').trim();
      if (!s) return NaN;
      let y, mo, d, h, mi, sec, ap, m;
      if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T,]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?)?/i.exec(s))) {
        [, y, mo, d, h, mi, sec, ap] = m;
      } else if ((m = /^(\d{1,2})[\/.](\d{1,2})[\/.](\d{2,4}),?(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?)?/i.exec(s))) {
        const df = dayFirst === null ? !/am|pm/i.test(s) : dayFirst;
        d = df ? m[1] : m[2];
        mo = df ? m[2] : m[1];
        y = m[3].length === 2 ? '20' + m[3] : m[3];
        [h, mi, sec, ap] = [m[4], m[5], m[6], m[7]];
      } else {
        return Date.parse(s);
      }
      let hour = Number(h) || 0;
      if (ap) {
        ap = ap.toLowerCase();
        if (ap === 'pm' && hour < 12) hour += 12;
        if (ap === 'am' && hour === 12) hour = 0;
      }
      return new Date(+y, +mo - 1, +d, hour, Number(mi) || 0, Number(sec) || 0).getTime();
    };
  }

  // "1:30" (hours:minutes), "1:30:00", "1h 30m", "45 min" or "45".
  function durationMs(s) {
    s = (s || '').trim();
    if (!s) return NaN;
    let m = /^(\d+):(\d{2})(?::(\d{2}))?$/.exec(s);
    if (m) return ((+m[1] * 60 + +m[2]) * 60 + (+m[3] || 0)) * 1000;
    const h = /(\d+)\s*h/i.exec(s), mins = /(\d+)\s*m/i.exec(s);
    if (h || mins) return ((h ? +h[1] * 60 : 0) + (mins ? +mins[1] : 0)) * 60000;
    if (/^\d+$/.test(s)) return +s * 60000;
    return NaN;
  }

  // A bottle amount in ml ("120ml", "120 ml", "4 oz", "4.5oz"), or null.
  function mlIn(text) {
    const m = /(\d+(?:[.,]\d+)?)\s*(ml|oz)\b/i.exec(text);
    if (!m) return null;
    const n = parseFloat(m[1].replace(',', '.'));
    return Math.round(/oz/i.test(m[2]) ? n * 29.5735 : n);
  }

  const minuteOf = ms => Math.floor(ms / 60000);

  /** Reads the CSV text. `existing` is AliBaby's current entries, so repeats are skipped. */
  function read(text, existing) {
    const rows = parseCsv(text);
    if (rows.length < 2) throw new Error('empty');
    const head = rows[0].map(h => h.trim().toLowerCase());
    const col = name => head.indexOf(name);
    const iType = col('type'), iStart = col('start');
    if (iType < 0 || iStart < 0) throw new Error('not-huckleberry');
    const iEnd = col('end'), iDur = col('duration'), iSC = col('start condition'),
      iSL = col('start location'), iEC = col('end condition'), iNotes = col('notes');
    const get = (r, i) => (i >= 0 && r[i] ? r[i].trim() : '');
    const body = rows.slice(1);
    const readDate = dateReader(body.map(r => get(r, iStart)));

    // Entries already in AliBaby (or earlier in this file) count as repeats if they are the
    // same kind and start within a minute of each other.
    const taken = new Set(existing.map(e => e.kind + ':' + minuteOf(e.start)));
    const isTaken = (kind, start) => [-1, 0, 1].some(d => taken.has(kind + ':' + (minuteOf(start) + d)));

    const now = Date.now() + 60000;
    const events = [];
    const report = { sleep: 0, feed: 0, bottle: 0, diaper: 0, already: 0, unreadable: 0, skipped: {}, first: Infinity, last: -Infinity };

    body.forEach(r => {
      const typeText = get(r, iType);
      const type = typeText.toLowerCase();
      const start = readDate(get(r, iStart));
      if (isNaN(start) || start > now) { report.unreadable++; return; }
      let end = readDate(get(r, iEnd));
      if (isNaN(end)) {
        const dur = durationMs(get(r, iDur));
        end = isNaN(dur) ? NaN : start + dur;
      }
      const sc = get(r, iSC), sl = get(r, iSL), ec = get(r, iEC), notes = get(r, iNotes);
      const fields = [sc, sl, ec].join(' ');
      let ev;

      if (/sleep|nap/.test(type)) {
        if (isNaN(end) || end < start) { report.unreadable++; return; }
        const hour = new Date(start).getHours();
        const night = hour >= 19 || hour < 6 || end - start >= 5 * HOUR;
        ev = { kind: 'sleep', type: night ? 'night' : 'nap', start, end: Math.min(end, now) };
      } else if (/feed|nurs|breast|bottle/.test(type)) {
        const amount = mlIn(fields + ' ' + notes);
        let bottle;
        if (/bottle/i.test(sl + ' ' + type)) bottle = true;
        else if (/breast|nurs/i.test(sl + ' ' + type)) bottle = false;
        else if (/bottle|formula/i.test(fields)) bottle = true;
        else bottle = amount !== null;
        if (bottle) {
          if (amount === null) { report.unreadable++; return; }
          ev = { kind: 'bottle', type: 'bottle', ml: amount, start, end: start };
        } else {
          const left = /left/i.test(fields) || /(^|[^A-Za-z])L($|[^A-Za-z])/.test(fields);
          const right = /right/i.test(fields) || /(^|[^A-Za-z])R($|[^A-Za-z])/.test(fields);
          const side = left && right ? 'both' : left ? 'left' : right ? 'right' : 'unknown';
          ev = { kind: 'feed', type: side, start, end: isNaN(end) || end < start ? start : Math.min(end, now) };
        }
      } else if (/diaper|nappy/.test(type)) {
        const t = (fields + ' ' + notes).toLowerCase();
        const wet = /pee|wet|urine/.test(t), dirty = /poo|dirty|\bbm\b|stool/.test(t);
        const both = /both|mixed/.test(t) || (wet && dirty);
        if (!both && !wet && !dirty) { report.unreadable++; return; }
        ev = { kind: 'diaper', type: both ? 'both' : dirty ? 'dirty' : 'wet', start, end: start };
      } else {
        const name = typeText || 'Unknown';
        report.skipped[name] = (report.skipped[name] || 0) + 1;
        return;
      }

      if (isTaken(ev.kind, ev.start)) { report.already++; return; }
      taken.add(ev.kind + ':' + minuteOf(ev.start));
      ev.id = 'hb' + ev.kind.charAt(0) + ev.start.toString(36); // same row gets the same ID every time
      events.push(ev);
      report[ev.kind]++;
      report.first = Math.min(report.first, ev.start);
      report.last = Math.max(report.last, ev.start);
    });
    return { events, report };
  }

  return { read };
})();
