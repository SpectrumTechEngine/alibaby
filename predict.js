// AliBaby predictions: when the next nap and the next feed are likely, counted forward from
// what was last logged. Used by the app (window.AliPredict) and by the reminder server
// (functions/, which gets a copy of this file when it is deployed). Keep it plain JavaScript.
(function (root) {
  const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;

  // Typical starting points by age: awake time between sleeps and time between feeds.
  // Rough averages only; the parent can change them, and her own logs take over once there are enough.
  const BY_AGE = [ // [up to this many weeks old, awake minutes, feed gap minutes]
    [4, 45, 120], [8, 60, 150], [12, 75, 180], [16, 90, 180], [26, 120, 210],
    [35, 150, 240], [44, 180, 240], [52, 210, 240], [78, 240, 240], [Infinity, 300, 240]
  ];

  function ageWeeks(dob, now) {
    if (!dob) return null;
    const born = new Date(dob + 'T00:00:00').getTime();
    if (isNaN(born) || born > now) return null;
    return (now - born) / (7 * DAY);
  }

  function suggested(dob, now) {
    const w = ageWeeks(dob, now || Date.now());
    const row = BY_AGE.find(r => (w === null ? 12 : w) < r[0]);
    return { awakeMins: row[1], feedGapMins: row[2] };
  }

  function ageText(dob, now) {
    const w = ageWeeks(dob, now || Date.now());
    if (w === null) return '';
    if (w < 1) return 'newborn';
    if (w < 9) return Math.floor(w) + (Math.floor(w) === 1 ? ' week' : ' weeks');
    const months = Math.floor(w / 4.345);
    if (months < 24) return months + (months === 1 ? ' month' : ' months');
    return Math.floor(months / 12) + ' years';
  }

  function median(list) {
    const s = list.slice().sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  // Her usual awake time, from the gaps between sleeps in the last 4 days (needs at least 3).
  function learnedAwake(events, now) {
    const sleeps = events.filter(e => e.kind === 'sleep' && e.end !== null && e.start > now - 4 * DAY)
      .sort((a, b) => a.start - b.start);
    const gaps = [];
    for (let i = 1; i < sleeps.length; i++) {
      const g = sleeps[i].start - sleeps[i - 1].end;
      if (g >= 10 * MIN && g <= 8 * HOUR) gaps.push(g);
    }
    return gaps.length >= 3 ? Math.round(median(gaps) / MIN) : null;
  }

  // Feeds and bottles close together (one side then the other) count as one feed.
  function feedSessions(events) {
    const starts = events.filter(e => e.kind === 'feed' || e.kind === 'bottle').map(e => e.start).sort((a, b) => a - b);
    const out = [];
    starts.forEach(t => { if (!out.length || t - out[out.length - 1] > 45 * MIN) out.push(t); });
    return out;
  }

  // Her usual time between feeds, from the last 4 days (needs at least 4 gaps).
  function learnedFeedGap(events, now) {
    const s = feedSessions(events.filter(e => e.start > now - 4 * DAY));
    const gaps = [];
    for (let i = 1; i < s.length; i++) {
      const g = s[i] - s[i - 1];
      if (g >= 30 * MIN && g <= 8 * HOUR) gaps.push(g);
    }
    return gaps.length >= 4 ? Math.round(median(gaps) / MIN) : null;
  }

  // The times in use: her logs when there are enough (unless the parent turned that off), else the parent's.
  function timesInUse(events, profile, now) {
    const p = profile || {};
    const base = suggested(p.dob, now);
    const chosenAwake = Number(p.awakeMins) || base.awakeMins;
    const chosenFeed = Number(p.feedGapMins) || base.feedGapMins;
    const useLogs = p.useLogs !== false;
    const la = useLogs ? learnedAwake(events, now) : null;
    const lf = useLogs ? learnedFeedGap(events, now) : null;
    return {
      awakeMins: la || chosenAwake, awakeFromLogs: !!la,
      feedGapMins: lf || chosenFeed, feedFromLogs: !!lf
    };
  }

  // Next nap = when she last woke + awake time. Next feed = when the last feed started + feed gap.
  function next(events, profile, now) {
    now = now || Date.now();
    const t = timesInUse(events, profile, now);
    const sleeping = events.find(e => e.kind === 'sleep' && e.end === null) || null;
    const feeding = events.find(e => e.kind === 'feed' && e.end === null) || null;

    let nap = null;
    const lastSleep = events.filter(e => e.kind === 'sleep' && e.end !== null).sort((a, b) => b.end - a.end)[0];
    if (!sleeping && lastSleep) nap = { at: lastSleep.end + t.awakeMins * MIN, from: lastSleep.end };

    let feed = null;
    const s = feedSessions(events);
    if (!feeding && s.length) feed = { at: s[s.length - 1] + t.feedGapMins * MIN, from: s[s.length - 1] };

    return { sleeping, feeding, nap, feed, times: t };
  }

  const api = { suggested, ageText, ageWeeks, timesInUse, next, learnedAwake, learnedFeedGap };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AliPredict = api;
})(this);
