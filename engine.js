// Pure timer logic, shared by server and tests. All times in ms.

// Web Crypto: works in both Node >= 18 and browsers (this file is served to the client).
export const id = (n = 4) => Array.from(globalThis.crypto.getRandomValues(new Uint8Array(n)), b => b.toString(16).padStart(2, '0')).join('');

export function newRoom(name = 'Untitled event') {
  return {
    id: id(4), key: id(8), operatorKey: id(8), moderatorKey: id(8), name,
    // when the event was made and when it last changed: the list of events sorts by the second one
    createdAt: Date.now(), updatedAt: Date.now(),
    timers: [],
    // run state: which timer, whether running, and elapsed accounting
    run: { timerId: null, running: false, startedAt: 0, elapsedBase: 0 },
    message: { text: '', color: 'white', flash: false, visible: false },
    // blackout: the stage screen goes dark (a break, a private moment). The timer keeps running.
    blackout: { on: false, show: 'black' },
    // chimes: sounds the stage screen plays by itself at a threshold. Empty until someone turns one on.
    chimes: [],
    // preShow: before the event starts, the stage screen counts down to the planned start. On unless turned off.
    preShow: { on: true },
    // rehearsal: run the rundown through without it counting against the plan. Off unless someone turns it on.
    rehearsal: { on: false },
    // tz: the place the event happens in, so its clock is the same for everyone who opens it. null = the device's.
    tz: null,
    version: 0,
  };
}

// A visible message on the stage ends the blackout, so nothing sent to the room is ever swallowed.
// Whoever ends it leaves a note with what ended it, because the person running the show may not be the one
// who did it (a moderator can send a question from another room) and an unexplained lit-up stage is a scare.
const endBlackout = (room, by, text = '', now = Date.now()) => {
  if (!room.blackout?.on) return;
  room.blackout = { ...room.blackout, on: false };
  room.blackoutNote = { at: now, by, text: String(text || '').slice(0, 120) };
};

export function newTimer({ title = 'Timer', speaker = '', notes = '', duration = 300, mode = 'countdown', wrapYellow = 60, wrapRed = 15, linked = false, heading = false, startAt = null, date = null, brk = 0 } = {}) {
  return {
    id: id(3), title, speaker: heading ? '' : speaker, notes: heading ? '' : String(notes || '').slice(0, 500),
    duration: heading ? 0 : Math.max(0, Math.round(duration)), mode, wrapYellow, wrapRed, linked: !!linked && !heading, heading: !!heading,
    // a section may pin its own start: a lunch break, or day two of a congress
    ...(heading && startAt ? { startAt: String(startAt).slice(0, 5), date: date || null } : {}),
    // ...and it may say how long it lasts, so the afternoon starts after the break instead of at 13:00 sharp
    ...(heading && +brk > 0 ? { brk: Math.min(86400, Math.round(+brk)) } : {}),
  };
}

export function elapsed(run, now) {
  return run.elapsedBase + (run.running ? now - run.startedAt : 0);
}

// Display model for a timer at `now`.
export function display(room, now) {
  const t = room.timers.find(x => x.id === room.run.timerId);
  if (!t) return { timer: null, text: '--:--', phase: 'idle', remainingMs: 0 };
  const e = elapsed(room.run, now);
  const total = t.duration * 1000;
  if (t.mode === 'clock') return { timer: t, text: null, phase: 'clock', remainingMs: 0 };
  const remainingMs = t.mode === 'countup' ? e : total - e;
  let phase = 'normal';
  if (t.mode === 'countdown') {
    if (remainingMs < 0) phase = 'overtime';
    else if (remainingMs <= t.wrapRed * 1000) phase = 'red';
    else if (remainingMs <= t.wrapYellow * 1000) phase = 'yellow';
  }
  return { timer: t, remainingMs, phase, running: room.run.running };
}

export function fmt(ms, h = true) {
  const neg = ms < 0; const s = Math.floor(Math.abs(ms) / 1000);
  const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
  const p = n => String(n).padStart(2, '0');
  return (neg ? '-' : '') + (hh > 0 || h === 'always' ? `${p(hh)}:` : '') + `${p(mm)}:${p(ss)}`;
}

// Undo: the rundown is the thing a person builds in a hurry and cannot afford to lose, so every edit that can
// throw work away keeps a copy of the rundown as it was. It lives in the room, so it survives a page reload and
// the panel can offer it long after the click.
const UNDO_MAX = 20;
const snap = (room, label, title = '') => {
  room.undo ||= [];
  room.undo.push({ at: Date.now(), label, title: String(title || '').slice(0, 120), timers: JSON.parse(JSON.stringify(room.timers)) });
  if (room.undo.length > UNDO_MAX) room.undo.shift();
};
const undoLast = room => (room.undo && room.undo.length ? room.undo[room.undo.length - 1] : null);

// A rundown that lives in a Google Sheet: the link someone already has, turned into the CSV that the importer
// already understands. Only docs.google.com is ever fetched, and only the export URL of a spreadsheet id, so this
// cannot be pointed at the machine the server runs on or at some other site.
export const sheetId = link => {
  const s = String(link || '').trim();
  const m = s.match(/^https:\/\/docs\.google\.com\/spreadsheets\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{20,})/);
  if (!m) return null;
  const gid = (s.match(/[#&?]gid=(\d+)/) || [])[1];
  return { id: m[1], gid: gid || null };
};
export const sheetCsvUrl = link => {
  const x = sheetId(link); if (!x) return null;
  return `https://docs.google.com/spreadsheets/d/${x.id}/export?format=csv${x.gid ? '&gid=' + x.gid : ''}`;
};
// Google answers the export with a redirect to a signed address on googleusercontent.com, so the fetch follows
// redirects, but only to Google's own hosts: the machine the server runs on and every other site stay unreachable.
const googleHost = h => ['docs.google.com', 'drive.google.com'].includes(h) || /\.googleusercontent\.com$/.test(h);
export async function fetchSheet(link, { fetchImpl = globalThis.fetch, timeoutMs = 10000, maxBytes = 1000000 } = {}) {
  let url = sheetCsvUrl(link);
  if (!url) throw new Error('bad sheet link');
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    for (let hop = 0; hop < 5; hop++) {
      const r = await fetchImpl(url, { redirect: 'manual', signal: ctl.signal, headers: { accept: 'text/csv,text/plain' } });
      if (r.status >= 300 && r.status < 400) {
        const next = r.headers?.get?.('location');
        if (!next) throw new Error('sheet needs to be shared as a link');
        const abs = new URL(next, url);
        if (abs.protocol !== 'https:' || !googleHost(abs.hostname)) throw new Error('sheet needs to be shared as a link');
        url = abs.toString(); continue;
      }
      if (!r.ok) throw new Error(r.status === 404 ? 'no such sheet' : 'sheet not readable');
      const text = await r.text();
      if (text.length > maxBytes) throw new Error('sheet too large');
      if (/^\s*</.test(text)) throw new Error('sheet needs to be shared as a link'); // an HTML login page, not a CSV
      return text;
    }
    throw new Error('sheet needs to be shared as a link');
  } finally { clearTimeout(timer); }
}

// The event as a file: the rundown and the settings, nothing about the machine it runs on and no keys. It exists
// because a room lives in memory until the hosting question is settled, and losing an afternoon of planning to a
// restart is the kind of thing nobody forgives. Download it, keep it, put it back in a new room in two minutes.
export const BACKUP = 'timedstage-event';
export const exportRoom = room => ({
  app: BACKUP, version: 1, exportedAt: new Date().toISOString(),
  name: room.name || 'Event',
  startAt: room.startAt || null, startDate: room.startDate || null, startShiftMs: room.startShiftMs || 0,
  tz: room.tz || null,
  style: { ...(room.style || {}) },
  chimes: (room.chimes || []).map(c => ({ at: c.at, on: !!c.on })),
  preShow: { on: room.preShow?.on !== false },
  timers: room.timers.map(t => ({
    title: t.title, speaker: t.speaker || '', notes: t.notes || '', duration: t.duration || 0,
    mode: t.mode || 'countdown', wrapYellow: t.wrapYellow, wrapRed: t.wrapRed, linked: !!t.linked, heading: !!t.heading,
    ...(t.heading && t.startAt ? { startAt: t.startAt, date: t.date || null } : {}),
  })),
});

// Read a backup back. Anything that is not a backup of this app is refused rather than half applied, because a
// half-restored rundown in front of a room is worse than none.
export function readBackup(data) {
  const d = typeof data === 'string' ? JSON.parse(data) : data;
  if (!d || d.app !== BACKUP) throw new Error('not a Timedstage event file');
  if (!Array.isArray(d.timers)) throw new Error('the file has no rundown');
  if (d.timers.length > 200) throw new Error('too many talks in that file');
  const timers = d.timers.map(t => {
    if (!t || typeof t !== 'object') throw new Error('bad talk in the file');
    const title = String(t.title || '').slice(0, 120);
    if (!title) throw new Error('a talk in the file has no title');
    const heading = !!t.heading;
    const out = newTimer({
      title, heading,
      speaker: String(t.speaker || '').slice(0, 120),
      notes: String(t.notes || '').slice(0, 500),
      duration: Math.min(86400, Math.max(0, Math.round(+t.duration || 0))),
      mode: ['countdown', 'countup', 'clock'].includes(t.mode) ? t.mode : 'countdown',
      wrapYellow: Math.max(0, Math.round(+t.wrapYellow ?? 60)), wrapRed: Math.max(0, Math.round(+t.wrapRed ?? 15)),
      linked: !!t.linked,
      ...(heading && t.startAt && /^([01]?\d|2[0-3]):[0-5]\d$/.test(t.startAt) ? { startAt: t.startAt.padStart(5, '0'), date: /^\d{4}-\d{2}-\d{2}$/.test(t.date || '') ? t.date : null } : {}),
    });
    return out;
  });
  return {
    name: String(d.name || 'Event').slice(0, 120),
    startAt: /^([01]?\d|2[0-3]):[0-5]\d$/.test(d.startAt || '') ? String(d.startAt).padStart(5, '0') : null,
    startDate: /^\d{4}-\d{2}-\d{2}$/.test(d.startDate || '') ? d.startDate : null,
    startShiftMs: Math.round(+d.startShiftMs || 0),
    tz: typeof d.tz === 'string' && d.tz ? d.tz : null,
    style: d.style && typeof d.style === 'object' ? { ...d.style } : {},
    chimes: Array.isArray(d.chimes) ? d.chimes.slice(0, 6).map(c => ({ at: Math.min(3600, Math.max(0, Math.round(+c.at || 0))), on: !!c.on })).sort((a, b) => b.at - a.at) : [],
    preShow: { on: d.preShow?.on !== false },
    timers,
  };
}

// Apply a controller action; returns void, mutates room.
export function apply(room, a, now = Date.now()) {
  const run = room.run;
  const idx = () => room.timers.findIndex(t => t.id === run.timerId);
  switch (a.type) {
    case 'rename': room.name = String(a.name || '').slice(0, 120) || room.name; break;
    case 'addTimer': { const t = newTimer(a.timer || {}); snap(room, t.heading ? 'addSec' : 'add', t.title); room.timers.push(t); break; }
    case 'updateTimer': {
      const t = room.timers.find(x => x.id === a.id); if (!t) throw new Error('no such timer');
      snap(room, 'edit', t.title);
      for (const k of ['title', 'speaker', 'mode', 'notes', 'duration', 'wrapYellow', 'wrapRed', 'linked'])
        if (a[k] !== undefined) t[k] = k === 'linked' ? (a[k] === true || a[k] === 'true') : k === 'notes' ? String(a[k]).slice(0, 500) : (k === 'title' || k === 'speaker' || k === 'mode') ? String(a[k]).slice(0, 120) : Math.max(0, Math.round(+a[k]));
      break;
    }
    case 'deleteTimer': {
      const gone = room.timers.find(t => t.id === a.id);
      if (!gone) break;
      snap(room, gone.heading ? 'delSec' : 'del', gone.title);
      room.timers = room.timers.filter(t => t.id !== a.id);
      if (run.timerId === a.id) Object.assign(run, { timerId: null, running: false, startedAt: 0, elapsedBase: 0 });
      break;
    }
    case 'move': {
      const i = room.timers.findIndex(t => t.id === a.id), j = i + (a.dir < 0 ? -1 : 1);
      if (i < 0 || j < 0 || j >= room.timers.length) break;
      snap(room, 'move', room.timers[i].title);
      [room.timers[i], room.timers[j]] = [room.timers[j], room.timers[i]]; break;
    }
    case 'start': { // start (or resume) a timer
      const tid = a.id || run.timerId || room.timers.find(t => !t.heading)?.id; if (!tid || room.timers.find(t => t.id === tid)?.heading) break;
      if (tid !== run.timerId) Object.assign(run, { timerId: tid, elapsedBase: 0 });
      if (!run.running) { run.running = true; run.startedAt = now; }
      if (!run.anchorAt) run.anchorAt = now; // where the rundown started, for over/under
      break;
    }
    case 'pause': if (run.running) { run.elapsedBase += now - run.startedAt; run.running = false; } break;
    case 'reset': Object.assign(run, { running: false, elapsedBase: 0, startedAt: 0 }); break;
    case 'next': case 'prev': {
      const step = a.type === 'next' ? 1 : -1; let j = idx() + step;
      while (room.timers[j]?.heading) j += step;
      const t = room.timers[j]; if (!t) break;
      Object.assign(run, { timerId: t.id, running: true, startedAt: now, elapsedBase: 0 });
      if (!run.anchorAt) run.anchorAt = now;
      break;
    }
    case 'adjust': { // add/subtract seconds of remaining time (countdown): shifts elapsed
      const d = Math.round(+a.seconds || 0) * 1000;
      run.elapsedBase = run.elapsedBase - d; break;
    }
    case 'message': room.message = {
      text: String(a.text || '').slice(0, 300), color: ['white', 'green', 'red', 'yellow'].includes(a.color) ? a.color : 'white',
      flash: !!a.flash, visible: !!a.visible && !!a.text,
      // who sent it (the tab's own device id, when it says), so that tab is not told about its own message,
      // and when, so a screen that opens later does not alarm about something that happened an hour ago
      at: now, by: String(a.by || '').slice(0, 20),
    };
    // Something meant for the room wins over the blackout: a message nobody can read is worse than
    // a blackout that ends early. Hiding a message does not touch the blackout.
    if (room.message.visible) endBlackout(room, 'message', room.message.text, now);
    break;
    case 'blackout': { // the stage screen goes dark; the run is untouched, so the clock is right when it comes back
      const b = room.blackout || { on: false, show: 'black' };
      // `on` decides; a request that only changes what the stage shows leaves the blackout as it is; no fields toggles.
      const on = a.on !== undefined ? !!a.on : a.show !== undefined ? b.on : !b.on;
      room.blackout = { on, show: ['black', 'clock'].includes(a.show) ? a.show : b.show || 'black' };
      if (on) room.blackoutNote = null; // a fresh blackout makes the old note stale
      else if (b.on) room.blackoutNote = { at: now, by: 'button', text: '' }; // the person at the panel did this one
      break;
    }
    case 'schedule': { // start timer `id` at absolute epoch ms `at` (null clears)
      if (a.at == null) { room.schedule = null; break; }
      if (!room.timers.some(t => t.id === a.id)) throw new Error('no such timer');
      const at = Math.round(+a.at); if (!Number.isFinite(at)) throw new Error('bad time');
      room.schedule = { id: a.id, at }; break;
    }
    case 'ask': { // audience question (called by the server without the control key)
      const text = String(a.text || '').trim().slice(0, 280); if (!text) throw new Error('empty question');
      room.questions ||= []; if (room.questions.length >= 300) throw new Error('too many questions');
      room.questions.push({ id: id(3), text, name: String(a.name || '').trim().slice(0, 60), at: now, status: 'pending', by: String(a.by || '').slice(0, 20) }); break;
    }
    case 'fixDelay': { // accept the delay: over/under goes back to zero and the plan moves by the same amount
      if (room.rehearsal?.on) break; // a rehearsal never moves the plan
      const info = runInfo(room, now);
      if (info.overMs != null && Math.abs(info.overMs) >= 1000) {
        if (room.startAt) room.startShiftMs = (room.startShiftMs || 0) + info.overMs;
        else run.anchorAt = (run.anchorAt || now) + info.overMs;
      }
      break;
    }
    case 'questionStatus': {
      const q = (room.questions || []).find(x => x.id === a.id); if (!q) throw new Error('no such question');
      if (!['pending', 'shown', 'dismissed'].includes(a.status)) throw new Error('bad status'); q.status = a.status;
      if (a.status === 'shown') { room.message = { text: q.text, color: 'white', flash: false, visible: true }; endBlackout(room, 'question', q.text, now); }
      break;
    }
    case 'clearQuestions': room.questions = (room.questions || []).filter(q => q.status === 'pending'); break;
    case 'setStyle': { // look of the stage screen; the URL options (?theme= &size= &title=0) still override
      const s = room.style ||= {};
      if (a.theme !== undefined) { if (!['dark', 'light', 'green'].includes(a.theme)) throw new Error('bad theme'); s.theme = a.theme; }
      if (a.size !== undefined) { const n = Math.round(+a.size); if (!(n >= 10 && n <= 40)) throw new Error('bad size'); s.size = n; }
      if (a.title !== undefined) s.title = !!a.title;
      if (a.next !== undefined) s.next = !!a.next; // "next up" under the clock on the stage screen
      if (a.font !== undefined) { if (!['sans', 'mono', 'serif'].includes(a.font)) throw new Error('bad font'); s.font = a.font; }
      break;
    }
    case 'addHeading': { const h = newTimer({ title: String(a.title || 'Section').slice(0, 120), heading: true }); snap(room, 'addSec', h.title); room.timers.push(h); break; }
    case 'importTimers': { // append many talks at once (CSV import); one undo takes the whole batch back out
      if (!Array.isArray(a.timers)) throw new Error('bad timers');
      if (a.timers.length) snap(room, 'import', String(a.timers.length));
      for (const t of a.timers.slice(0, 200)) room.timers.push(newTimer({ title: String(t.title || 'Talk').slice(0, 120), speaker: String(t.speaker || '').slice(0, 120), notes: String(t.notes || '').slice(0, 500), duration: Math.min(86400, +t.duration || 0) }));
      break;
    }
    case 'setStart': { // planned event start, 'HH:MM' (24h) or empty to clear; optional 'YYYY-MM-DD' date
      if (a.date !== undefined) {
        if (!a.date) room.startDate = null;
        else { if (!/^\d{4}-\d{2}-\d{2}$/.test(a.date)) throw new Error('bad date'); room.startDate = a.date; }
      }
      if (a.time === undefined) break;
      if (!a.time) { room.startAt = null; break; }
      if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(a.time)) throw new Error('bad time');
      room.startAt = a.time.padStart(5, '0'); break;
    }
    case 'setSectionStart': { // a section's own start: 'HH:MM' plus an optional 'YYYY-MM-DD'; empty time clears it
      const t = room.timers.find(x => x.id === a.id);
      if (!t || !t.heading) throw new Error('no such section');
      snap(room, 'secStart', t.title);
      if (a.brk !== undefined) { // how long the break lasts, in seconds; 0 or empty means "just marks a time"
        const n = Math.round(+a.brk || 0);
        if (!(n >= 0 && n <= 86400)) throw new Error('bad break');
        if (n) t.brk = n; else delete t.brk;
      }
      if (!a.time) { delete t.startAt; delete t.date; break; }
      if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(a.time)) throw new Error('bad time');
      if (a.date && !/^\d{4}-\d{2}-\d{2}$/.test(a.date)) throw new Error('bad date');
      t.startAt = a.time.padStart(5, '0'); t.date = a.date || null; break;
    }
    case 'undo': { // put the rundown back the way it was before the last destructive edit
      const u = undoLast(room); if (!u) throw new Error('nothing to undo');
      room.undo.pop();
      room.timers = u.timers;
      if (run.timerId && !room.timers.some(t => t.id === run.timerId)) Object.assign(run, { timerId: null, running: false, startedAt: 0, elapsedBase: 0 });
      room.undoNote = { at: now, label: u.label, title: u.title };
      break;
    }
    case 'restore': { // put a downloaded event back: the rundown, the settings, and a fresh run to go with them
      const back = readBackup(a.data);
      snap(room, 'restore', back.name);
      room.name = back.name; room.timers = back.timers;
      room.startAt = back.startAt; room.startDate = back.startDate; room.startShiftMs = back.startShiftMs;
      room.style = back.style; room.chimes = back.chimes; room.preShow = back.preShow; room.tz = back.tz;
      room.schedule = null;
      Object.assign(run, { timerId: null, running: false, startedAt: 0, elapsedBase: 0 });
      break;
    }
    case 'setTz': { // the room's own time zone (IANA name), or empty for the device's
      if (a.tz) {
        if (typeof a.tz !== 'string' || !/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$/.test(a.tz)) throw new Error('bad time zone');
        try { new Intl.DateTimeFormat('en-US', { timeZone: a.tz }); } catch { throw new Error('bad time zone'); }
        room.tz = a.tz;
      } else room.tz = null;
      break;
    }
    case 'setRehearsal': { // run it through without touching the plan; leaving it puts the clock back to zero
      if (a.on === undefined) throw new Error('bad rehearsal');
      const on = !!a.on;
      if (on !== !!room.rehearsal?.on) {
        room.rehearsal = { on };
        // out of rehearsal the clock goes back to zero, so the real show never starts from a rehearsal's leftovers.
        // Nothing about the rundown or the plan is touched either way: the times are where they were.
        if (!on) Object.assign(run, { timerId: null, running: false, startedAt: 0, elapsedBase: 0 });
      }
      break;
    }
    case 'setPreShow': { // countdown to the event start on the stage screen, before anything is running
      if (a.on === undefined) throw new Error('bad preShow');
      room.preShow = { on: !!a.on }; break;
    }
    case 'setChimes': { // sounds the stage plays by itself: [{ at: seconds before the end, on }]
      if (!Array.isArray(a.chimes)) throw new Error('bad chimes');
      const seen = new Set(), out = [];
      for (const c of a.chimes.slice(0, 6)) {
        const at = Math.round(+c.at);
        if (!Number.isFinite(at) || at < 0 || at > 3600) throw new Error('bad chime time');
        if (seen.has(at)) continue;
        seen.add(at); out.push({ at, on: !!c.on });
      }
      out.sort((x, y) => y.at - x.at); room.chimes = out; break;
    }
    case 'hideMessage': room.message.visible = false; break;
    default: throw new Error('unknown action');
  }
  room.version++; room.updatedAt = Date.now();
}

// Public (no key) view of a room.
// Planned clock times for each talk. A section may pin its own start ('HH:MM', optionally on a 'YYYY-MM-DD'),
// so a lunch break or day two of a congress lands where it really lands instead of where the durations add up.
// Returns { total, end, endDate, days, rows:[{id, start, end, date, atMs, endMs}] } with 'HH:MM' strings;
// start/end/date are null when there is no planned start at all.
const DAY_MS = 86400000;
const pad2 = n => String(n).padStart(2, '0');
// A room can belong to a place: a congress in Mexico City shows Mexico's clock even when the panel is open in
// Buenos Aires. Every wall-clock reading in the app goes through these four helpers, so the stage clock, the
// operator screen, the agenda, the "next" line and the CSV all agree; with no zone set they are the device's own.
const zoneOf = room => (typeof room?.tz === 'string' && room.tz ? room.tz : null);
const tzParts = (ms, tz) => {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return Object.fromEntries(f.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
};
// how far the wall clock in `tz` is from UTC at that instant, in ms
const tzOffset = (ms, tz) => {
  const p = tzParts(ms, tz), base = Math.floor(ms / 1000) * 1000;
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - base;
};
const dayOf = (ms, tz) => { if (!tz) { const d = new Date(ms); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; } const p = tzParts(ms, tz); return `${p.year}-${p.month}-${p.day}`; };
const clockOf = (ms, tz) => { if (!tz) { const d = new Date(ms); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; } const p = tzParts(ms, tz); return `${p.hour === '24' ? '00' : p.hour}:${p.minute}`; };
// a wall clock in `tz` -> the instant it names (two passes settle it across a daylight-saving change)
const atClock = (day, hhmm, tz) => {
  const [y, mo, d] = day.split('-').map(Number), [h, mi] = hhmm.split(':').map(Number);
  if (!tz) return new Date(`${day}T00:00:00`).getTime() + (h * 3600 + mi * 60) * 1000;
  const want = Date.UTC(y, mo - 1, d, h, mi);
  let guess = want - tzOffset(want, tz);
  guess = want - tzOffset(guess, tz);
  return guess;
};
// the time of day a screen should show, and today's date where the room is
export const clockIn = (ms, tz) => clockOf(ms, tz || null);
export const dayIn = (ms, tz) => dayOf(ms, tz || null);
export function plan(room) {
  const has = room.startAt != null;
  const shift = room.startShiftMs || 0, tz = zoneOf(room);
  const firstDay = /^\d{4}-\d{2}-\d{2}$/.test(room.startDate || '') ? room.startDate : dayOf(Date.now(), tz);
  let at = has ? atClock(firstDay, room.startAt, tz) + shift : null;
  let prevId = null;
  let total = 0;
  const warns = [];
  const rows = room.timers.map(t => {
    if (t.heading) {
      if (t.startAt) { // pinned: this is where the clock jumps, and where a new day can begin
        const day = /^\d{4}-\d{2}-\d{2}$/.test(t.date || '') ? t.date : (at != null ? dayOf(at, tz) : firstDay);
        const pinned = atClock(day, t.startAt, tz) + shift;
        // pinning a section before the running plan reaches it would silently swallow whatever was there
        if (at != null && pinned < at) warns.push({ kind: 'overlap', id: t.id, otherId: prevId, ms: at - pinned });
        at = pinned;
      }
      const brk = t.brk ? t.brk * 1000 : 0;
      const row = { id: t.id, start: at != null ? clockOf(at, tz) : null, end: at != null ? clockOf(at + brk, tz) : null, date: at != null ? dayOf(at, tz) : null, atMs: at, endMs: at != null ? at + brk : null };
      if (at != null && brk) at += brk;
      prevId = t.id;
      return row;
    }
    const dur = t.duration * 1000;
    if (t.startAt) { // a talk can pin its own start too; that is how the afternoon picks up after a lunch
      const day = /^\d{4}-\d{2}-\d{2}$/.test(t.date || '') ? t.date : (at != null ? dayOf(at, tz) : firstDay);
      const pinned = atClock(day, t.startAt, tz) + shift;
      if (at != null && pinned < at) warns.push({ kind: 'overlap', id: t.id, otherId: prevId, ms: at - pinned });
      at = pinned;
    }
    const row = { id: t.id, start: at != null ? clockOf(at, tz) : null, end: at != null ? clockOf(at + dur, tz) : null, date: at != null ? dayOf(at, tz) : null, atMs: at, endMs: at != null ? at + dur : null };
    if (at != null) at += dur;
    total += t.duration;
    prevId = t.id;
    return row;
  });
  const dates = [...new Set(rows.map(r => r.date).filter(Boolean))];
  return { total, end: at != null ? clockOf(at, tz) : null, endDate: at != null ? dayOf(at, tz) : null, days: dates.length, rows, warns, start: rows.find(r => r.start)?.start || null };
}
// The wall clock the rundown is planned from: the planned start plus any delay the crew accepted,
// or, without a planned start, the moment the run began.
export function runAnchor(room, now = Date.now()) {
  if (room.startAt) {
    const tz = zoneOf(room), day = dayOf(now, tz); // the planned start, on the room's own clock, today where the room is
    return atClock(day, room.startAt, tz) + (room.startShiftMs || 0);
  }
  return room.run.anchorAt || 0;
}

// Where the run stands at `now`: over/under against the plan, how much of the room is done, what is left.
// over/under is negative when the run is ahead of the plan (under) and positive when it is behind (over).
export function runInfo(room, now = Date.now()) {
  const talks = room.timers.filter(t => !t.heading);
  const totalMs = talks.reduce((s, t) => s + t.duration * 1000, 0);
  const i = talks.findIndex(t => t.id === room.run.timerId);
  const d = display(room, now);
  const dur = i >= 0 ? talks[i].duration * 1000 : 0;
  const before = i > 0 ? talks.slice(0, i).reduce((s, t) => s + t.duration * 1000, 0) : 0;
  const timed = !!d.timer && d.timer.mode !== 'clock';
  const inTalk = !timed ? 0 : d.timer.mode === 'countup' ? Math.max(0, Math.min(dur, d.remainingMs)) : Math.max(0, Math.min(dur, dur - d.remainingMs));
  const doneMs = before + inTalk;
  const anchor = runAnchor(room, now);
  const p = plan(room);
  const row = i >= 0 ? p.rows.find(r => r.id === room.run.timerId) : null;
  const first = p.rows.find(r => r.atMs != null);
  // the plan knows about lunch breaks and day changes; the sum of durations does not. Its offsets are measured
  // from the event start, so over/under stays on the anchor's day even when the plan carries a real date.
  const plannedEnd = row && row.endMs != null && first ? anchor + (row.endMs - first.atMs) : (i >= 0 && anchor ? anchor + before + dur : 0);
  const left = !timed ? 0 : Math.max(0, d.timer.mode === 'countup' ? dur - d.remainingMs : d.remainingMs);
  // in a rehearsal there is no over/under: the clock runs, the plan does not care.
  // Before the event's own start there is nothing to be late for either: a room dated tomorrow, started
  // tonight to try it out, used to read "3 hours late" because the plan anchored on today.
  const startsAt = room.startAt ? atClock(room.startDate || dayOf(now, zoneOf(room)), room.startAt, zoneOf(room)) + (room.startShiftMs || 0) : null;
  const notYet = startsAt != null && now < startsAt;
  const overMs = room.rehearsal?.on || notYet ? null : plannedEnd ? now + left - plannedEnd : null;
  let estimated = p.end;
  if (p.end && overMs != null) { // planned finish plus how far behind the run is
    const [h, m] = p.end.split(':').map(Number);
    const mm = (((h * 60 + m + Math.round(overMs / 60000)) % 1440) + 1440) % 1440;
    estimated = `${String(Math.floor(mm / 60)).padStart(2, '0')}:${String(mm % 60).padStart(2, '0')}`;
  }
  return {
    totalMs, doneMs, leftMs: Math.max(0, totalMs - doneMs), progress: totalMs ? Math.min(1, Math.max(0, doneMs / totalMs)) : 0,
    talkIndex: i, anchorAt: anchor, overMs, endsAt: p.end, estimated,
    running: !!room.run.running, phase: d.phase, remainingMs: d.remainingMs,
  };
}

export const publicRoom = r => ({ style: r.style || {}, startAt: r.startAt || null, startDate: r.startDate || null, startShiftMs: r.startShiftMs || 0, schedule: r.schedule || null, blackout: r.blackout || { on: false, show: 'black' }, blackoutNote: r.blackoutNote || null, chimes: r.chimes || [], preShow: r.preShow || { on: true }, rehearsal: r.rehearsal || { on: false }, tz: r.tz || null, undo: undoLast(r) ? { label: undoLast(r).label, title: undoLast(r).title } : null, undoNote: r.undoNote || null, id: r.id, name: r.name, timers: r.timers, run: r.run, message: r.message, version: r.version });

// Linked timers: when a running countdown reaches zero and it is `linked`,
// start the next timer at the exact moment the previous one ended (no drift).
// Returns true if the room changed.
export function autoAdvance(room, now = Date.now()) {
  let changed = false;
  const s = room.schedule;
  if (s && now >= s.at) {
    room.schedule = null;
    if (room.timers.some(t => t.id === s.id)) Object.assign(room.run, { timerId: s.id, running: true, startedAt: s.at, elapsedBase: 0 });
    room.version++; changed = true;
  }
  for (let guard = 0; guard < 50; guard++) {
    const run = room.run; if (!run.running) break;
    const i = room.timers.findIndex(t => t.id === run.timerId); const t = room.timers[i];
    let n = i + 1; while (room.timers[n]?.heading) n++;
    if (!t || !t.linked || t.mode !== 'countdown' || !room.timers[n]) break;
    const endAt = run.startedAt + t.duration * 1000 - run.elapsedBase;
    if (now < endAt) break;
    Object.assign(run, { timerId: room.timers[n].id, startedAt: endAt, elapsedBase: 0 });
    room.version++; changed = true;
  }
  return changed;
}

// "5:00" -> 300, "1:30:00" -> 5400, "90" -> 90 minutes (plain number = minutes)
export function parseDuration(v) {
  v = String(v).trim(); if (!v) return null;
  if (/^\d+$/.test(v)) return +v * 60;
  const m = v.match(/^(?:(\d+):)?(\d{1,2}):(\d{2})$/); if (!m) return null;
  return (+m[1] || 0) * 3600 + +m[2] * 60 + +m[3];
}

// A rundown as it comes out of a spreadsheet. Google Sheets copies tabs, Excel exports commas or semicolons
// (Spanish Excel uses semicolons), and every sheet names its columns differently, so this reads the header row
// instead of trusting the column order. With no header it falls back to the order of `toCsv`.
const HEADER_WORDS = {
  title: ['title', 'talk', 'talks', 'session', 'segment', 'item', 'name', 'programme', 'program', 'charla', 'charlas', 'tema', 'titulo', 'bloque', 'contenido', 'actividad'],
  speaker: ['speaker', 'speakers', 'presenter', 'presenters', 'who', 'orador', 'oradora', 'oradores', 'expositor', 'expositora', 'disertante', 'ponente', 'quien'],
  duration: ['duration', 'length', 'time', 'minutes', 'mins', 'duracion', 'tiempo', 'min', 'dur'],
  start: ['start', 'starts', 'start time', 'starttime', 'hora', 'hora inicio', 'hora de inicio', 'inicio', 'comienza', 'begin', 'begins', 'time of day'],
  notes: ['notes', 'note', 'comment', 'comments', 'notas', 'nota', 'observaciones', 'obs', 'comentarios'],
};
const plain = v => String(v == null ? '' : v).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
// '10' is ten minutes, '10:00' ten minutes, '1:00:00' an hour, '10m' and '10 min' also ten minutes.
export function parseLength(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  if (!s) return null;
  const mm = s.match(/^(\d+(?:[.,]\d+)?)\s*(?:m|min|mins|minutos?)$/);
  if (mm) return Math.round(+mm[1].replace(',', '.') * 60);
  const hh = s.match(/^(\d+(?:[.,]\d+)?)\s*(?:h|hs|horas?)(?:\s*(\d+))?$/);
  if (hh) return Math.round(+hh[1].replace(',', '.') * 3600 + (+hh[2] || 0) * 60);
  return parseDuration(s);
}
export function parseClock(v) {
  const m = String(v == null ? '' : v).trim().toLowerCase().match(/^(\d{1,2})[:.](\d{2})\s*(am|pm)?$/);
  if (!m) return null;
  let h = +m[1] % 24; const min = +m[2];
  if (min > 59) return null;
  if (m[3] === 'pm' && h < 12) h += 12;
  if (m[3] === 'am' && h === 12) h = 0;
  return h * 60 + min;
}
const clockText = t => `${String(Math.floor(t / 60) % 24).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
const splitRow = (line, d) => {
  const out = []; let cur = '', inq = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inq) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else inq = false; } else cur += c; }
    else if (c === '"' && !cur.trim()) { inq = true; cur = ''; }
    else if (c === d) { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out.map(x => x.trim());
};
const isSeparator = v => /^(day|dia|end of day|fin del dia|break|pausa|almuerzo|lunch|coffee|cena|dinner)\b/i.test(plain(v));
// Returns { ok, delimiter, header, cols, rows, skipped, total }. `rows` go straight to the importTimers action;
// `skipped` carries a reason per dropped line so the panel can say what it ignored instead of failing.
export function parseRundown(text) {
  const clean = String(text == null ? '' : text).replace(/^\ufeff/, '');
  const lines = clean.split(/\r\n|\n|\r/).filter(l => l.trim() !== '');
  const skipped = [];
  if (!lines.length) return { ok: false, reason: 'empty', delimiter: ',', header: false, cols: null, rows: [], skipped, total: 0 };
  const tabs = lines.slice(0, 5).join('\n').includes('\t');
  const first = lines[0];
  const delimiter = tabs ? '\t' : (first.split(';').length > first.split(',').length ? ';' : ',');
  const grid = lines.map(l => splitRow(l, delimiter));
  // The header row is the first row in the top few that names at least two of the four fields.
  let headerAt = -1, cols = null;
  for (let i = 0; i < Math.min(grid.length, 8); i++) {
    const found = {};
    grid[i].forEach((cell, j) => {
      const w = plain(cell);
      if (!w || w.length > 24) return;
      for (const [field, words] of Object.entries(HEADER_WORDS)) if (found[field] === undefined && words.includes(w)) found[field] = j;
    });
    if (Object.keys(found).length >= 2) { headerAt = i; cols = found; break; }
  }
  const header = headerAt >= 0;
  let labels = null;
  if (header) { labels = {}; for (const [f, j] of Object.entries(cols)) labels[f] = (grid[headerAt][j] || '').trim(); }
  if (!header) cols = { title: 0, speaker: 1, duration: 2, notes: 3 };
  const cand = [];
  for (let i = header ? headerAt + 1 : 0; i < grid.length; i++) {
    const c = grid[i];
    const cell = f => (cols[f] === undefined ? '' : (c[cols[f]] || '')).trim();
    const title = cell('title'), speaker = cell('speaker'), notes = cell('notes');
    const rawLen = cell('duration'), rawStart = cell('start');
    const spare = c.filter(x => x.trim()).join(' \u00b7 ');
    if (!rawLen && isSeparator(spare)) { skipped.push({ line: i + 1, reason: 'separator', text: spare.slice(0, 80) }); continue; }
    if (!title && !rawLen && !speaker && !rawStart) {
      // A row can hold text in a column nobody mapped (a cue number, a stray note): say so instead of losing it.
      if (spare) skipped.push({ line: i + 1, reason: 'unmapped', text: spare.slice(0, 80) });
      continue;
    }
    if (!title) { skipped.push({ line: i + 1, reason: 'no-title', text: (rawLen || rawStart).slice(0, 40) }); continue; }
    if (cand.length >= 200) { skipped.push({ line: i + 1, reason: 'over-limit', text: title.slice(0, 80) }); continue; }
    // A sheet whose only time column holds clock times ("2:00 PM") has no durations: read those as starts.
    let start = parseClock(rawStart), len = rawLen;
    if (start == null && rawLen && parseLength(rawLen) == null && parseClock(rawLen) != null) { start = parseClock(rawLen); len = ''; }
    cand.push({ line: i + 1, title: title.slice(0, 120), speaker: speaker.slice(0, 120), notes: notes.slice(0, 500), rawLen: len, start, rawStart: rawStart || (len ? '' : rawLen) });
  }
  // A rundown written with clock times has no durations: each talk lasts until the next one starts.
  const rows = [];
  cand.forEach((r, i) => {
    let duration = parseLength(r.rawLen);
    if (duration == null && r.start != null) {
      const next = cand.slice(i + 1).find(x => x.start != null);
      if (next) duration = ((next.start - r.start + 1440) % 1440) * 60; // clock times are minutes, durations are seconds
    }
    if (duration == null || duration === 0) {
      skipped.push({ line: r.line, reason: r.rawStart && !r.rawLen ? 'last-no-duration' : 'no-time', text: `${r.title}${r.rawStart ? ' \u00b7 ' + r.rawStart : ''}`.slice(0, 80) });
      return;
    }
    rows.push({ title: r.title, speaker: r.speaker, notes: r.notes, duration, start: r.start == null ? null : clockText(r.start) });
  });
  const eventStart = (cand.find(x => x.start != null) || {}).start;
  skipped.sort((a, b) => a.line - b.line); // report dropped lines in the order they appear in the sheet
  return { ok: rows.length > 0, reason: rows.length ? null : 'no-rows', delimiter, header, labels, cols, rows, skipped, total: grid.length, eventStart: eventStart == null ? null : clockText(eventStart) };
}

// CSV for talks: columns title,speaker,time (min:sec). Quotes follow RFC 4180. A header row is optional.
const q = s => /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
const mmss = s => { const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60, p = n => String(n).padStart(2, '0'); return h ? `${h}:${p(m)}:${p(x)}` : `${m}:${p(x)}`; };
export const toCsv = timers => ['title,speaker,time,notes', ...timers.map(t => [q(t.title), q(t.speaker), mmss(t.duration), q(t.notes || '')].join(','))].join('\r\n') + '\r\n';

// The same rundown as a sheet a person can paste straight into Google Sheets (tab-separated, so a title with a
// comma stays in one cell), with the planned clock times, the day and the sections. Nothing here talks to Google:
// the file goes to the user's own Drive with their own hands, which is the only way this app could do it without
// asking anyone for a Google account.
export const toSheet = (room, sep = '\t') => {
  const pl = plan(room);
  const day = room.startDate ? null : false; // the day column is filled when the event has a date of its own
  const cell = v => String(v == null ? '' : v).replace(/\t/g, ' ').replace(/\r?\n/g, ' ');
  const line = cells => cells.map(cell).join(sep);
  const head = ['Día', 'Empieza', 'Termina', 'Duración', 'Charla', 'Orador', 'Notas'];
  const rows = [line(head)];
  for (const t of room.timers) {
    const r = pl.rows.find(x => x.id === t.id) || {};
    const d = day === null ? (r.date || '') : '';
    if (t.heading) { rows.push(line([d, r.start || '', '', '', t.title, '', ''])); continue; }
    rows.push(line([d, r.start || '', r.end || '', mmss(t.duration), t.title, t.speaker, t.notes || '']));
  }
  return rows.join('\r\n') + '\r\n';
};
export function parseCsv(text) {
  const rows = []; let row = [], cur = '', inq = false, any = false;
  const end = () => { row.push(cur); if (row.some(c => c.trim())) rows.push(row); row = []; cur = ''; any = false; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inq) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else inq = false; } else cur += c; }
    else if (c === '"' && !cur) { inq = true; any = true; }
    else if (c === ',' ) { row.push(cur); cur = ''; any = true; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; end(); }
    else cur += c;
  }
  if (cur || any) end();
  const out = [];
  for (const r of rows.slice(0, 501)) {
    const d = parseDuration((r[2] || '').trim());
    if (d == null) { if (!out.length && /^title$/i.test(r[0].trim())) continue; throw new Error('bad time: ' + (r[2] || '')); }
    out.push({ title: r[0].trim().slice(0, 120) || 'Talk', speaker: (r[1] || '').trim().slice(0, 120), duration: d, notes: (r[3] || '').trim().slice(0, 500) });
  }
  return out;
}
