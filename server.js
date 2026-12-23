import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { createAccounts, hashPw, checkPw } from './accounts.js';
import { newRoom, apply, publicRoom, newTimer, autoAdvance, display, fetchSheet } from './engine.js';
import { can, canOpen, ROLE_HOME, ROLES } from './roles.js';

const dir = path.dirname(fileURLToPath(import.meta.url));
const DATA = process.env.DATA_FILE || path.join(dir, 'data.json');
const PORT = +process.env.PORT || 3000;
const rooms = new Map();
try { for (const r of JSON.parse(fs.readFileSync(DATA, 'utf8'))) rooms.set(r.id, r); }
catch (e) { if (e.code !== 'ENOENT') console.error('could not load', DATA, e.message); }
const accounts = createAccounts(DATA + '.users.json');
let dirty = false;
// Rooms created before role keys existed get theirs on the first load.
for (const r of rooms.values()) if (!r.operatorKey || !r.moderatorKey) {
  r.operatorKey ||= crypto.randomBytes(8).toString('hex'); r.moderatorKey ||= crypto.randomBytes(8).toString('hex'); dirty = true;
}
// Atomic save (write temp file, then rename) so a crash mid-write cannot corrupt data.json.
function save() {
  if (!dirty) return;
  const tmp = DATA + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify([...rooms.values()])); fs.renameSync(tmp, DATA); dirty = false;
}
setInterval(save, 2000).unref();
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { save(); accounts.save(); process.exit(0); });

const clients = new Map();
setInterval(() => { for (const r of rooms.values()) if (autoAdvance(r)) { dirty = true; broadcast(r); } }, 250).unref(); // roomId -> Set(res)
const broadcast = room => {
  const cache = new Map();
  for (const c of clients.get(room.id) || []) {
    const k = (c.view || c.kind) + '|' + c.role; if (!cache.has(k)) cache.set(k, `data: ${JSON.stringify({ room: stateFor(room, c.view || c.kind, c.role), now: Date.now() })}\n\n`);
    c.res.write(cache.get(k));
  }
};
// --- Keys and roles. A room has four keys: control (everything), operator (run the show),
// moderator (audience questions) and read (read only). Screen passwords are separate.
const VIEWS = ['output', 'agenda', 'ask'];
const SECRET = (() => { const f = DATA + '.secret'; try { return fs.readFileSync(f, 'utf8'); } catch { const s = crypto.randomBytes(32).toString('hex'); try { fs.writeFileSync(f, s, { mode: 0o600 }); } catch {} return s; } })();
const viewToken = (room, view) => crypto.createHmac('sha256', SECRET).update(`${room.id}|${view}|${room.viewEpoch || 0}`).digest('hex').slice(0, 32);
const cookieOpts = req => `; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}${req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}`;
const addCookie = (res, c) => { const p = res.getHeader('set-cookie'); res.setHeader('set-cookie', p ? [].concat(p, c) : c); };
const keyOf = (req, url) => url.searchParams.get('key') || (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || '';
// Which role a key belongs to, or null when it is not a key of this room.
const roleForKey = (room, k) => !k ? null
  : k === room.key ? 'control'
  : room.operatorKey && k === room.operatorKey ? 'operator'
  : room.moderatorKey && k === room.moderatorKey ? 'moderator'
  : room.readKey && k === room.readKey ? 'read' : null;
// How many screens are open right now, counted by the live connections: the control panel needs to know
// whether the stage screen is actually up before the show starts. Only the control and operator states carry it.
const SCREEN_OF_VIEW = { control: 'control', operator: 'operator', output: 'stage', agenda: 'agenda', ask: 'questions', moderator: 'moderator' };
// The screen a connection is showing: what it asked for, and when it asked for nothing, what its key opens.
const screenOf = (view, kind, role) => SCREEN_OF_VIEW[view] || SCREEN_OF_VIEW[kind] || (kind === 'full' && role === 'operator' ? 'operator' : null);
const screensOf = room => {
  const n = { control: 0, operator: 0, stage: 0, agenda: 0, questions: 0, moderator: 0 };
  for (const c of clients.get(room.id) || []) if (c.screen in n) n[c.screen]++;
  return n;
};
// The screens that are open, one line each, so the panel can say "Stage left" instead of "2 stage screens".
// A name belongs to the device (a random id it keeps in its browser), so it survives a reconnect.
const connName = (room, c) => (c.did && room.deviceNames?.[c.did]) || c.name || '';
const connsOf = room => [...(clients.get(room.id) || [])]
  .filter(c => c.screen)
  .map(c => ({ id: c.id, screen: c.screen, name: connName(room, c), did: c.did || null, since: c.since }))
  .sort((a, b) => a.since - b.since);
// Reduced state per view. The agenda never gets the countdown timing, the ask page only the name,
// the moderator only the event name, and the control state is the only one that carries the keys.
function stateFor(room, view, role = 'control') {
  const full = publicRoom(room);
  if (view === 'control' || view === 'operator') full.screens = screensOf(room); // the two screens that show the count
  if (view === 'control') full.conns = connsOf(room); // who is open, to name and to close
  if (view === 'control') return { ...full, role, locked: Object.keys(room.passwords || {}), readKey: room.readKey, operatorKey: room.operatorKey, moderatorKey: room.moderatorKey };
  if (view === 'full' || view === 'operator') return { ...full, role, locked: Object.keys(room.passwords || {}) }; // the operator screen needs the talks and the run
  if (view === 'moderator') return { id: full.id, name: full.name, role };
  if (view === 'output') return { ...full, role };
  if (view === 'agenda') return { ...full, role, run: { ...full.run, startedAt: 0, elapsedBase: 0 }, schedule: null };
  return { id: full.id, name: full.name, role, timers: [], run: full.run && { timerId: null, running: false, startedAt: 0, elapsedBase: 0 }, message: { text: '', color: 'white', flash: false, visible: false }, style: {}, version: 0 };
}
// -> { ok, role, view? } ; ok=false with needsPassword when a cookie/password is missing
function access(req, url, room, viewParam) {
  const k = keyOf(req, url);
  const role = roleForKey(room, k);
  if (!role && k) return { ok: false, badKey: true }; // a key was given and it is not one of this room's
  if (role === 'control') { if (!room.readKey) { room.readKey = crypto.randomBytes(12).toString('hex'); dirty = true; } return { ok: true, role, full: true, control: true }; }
  if (role === 'operator' || role === 'read') return { ok: true, role, full: true };
  if (role === 'moderator') return { ok: true, role, full: false };
  const view = viewParam ?? url.searchParams.get('view');
  const protectedAny = Object.keys(room.passwords || {}).length > 0;
  if (!VIEWS.includes(view)) return protectedAny ? { ok: false } : { ok: true, role: 'view', full: false, view: 'output', legacy: true };
  if (!room.passwords?.[view]) return { ok: true, role: 'view', full: false, view };
  const ck = Object.fromEntries((req.headers.cookie || '').split(/;\s*/).filter(Boolean).map(c => { const i = c.indexOf('='); return [c.slice(0, i), c.slice(i + 1)]; }))[`va_${room.id}_${view}`];
  const want = viewToken(room, view);
  if (ck && ck.length === want.length && crypto.timingSafeEqual(Buffer.from(ck), Buffer.from(want))) return { ok: true, role: 'view', full: false, view };
  return { ok: false, needsPassword: true, view };
}
// The state a request may see: role keys open their own screens, password access keeps its view.
const kindFor = ac => ac.role === 'control' ? 'control' : ac.role === 'moderator' ? 'moderator' : ac.role === 'view' ? (ac.legacy ? 'output' : ac.view) : 'full';
function stateForAccess(room, ac, want) {
  if (ac.role === 'view') return stateFor(room, kindFor(ac), 'view');
  const v = want || ROLE_HOME[ac.role]; // roles.js owns which key opens which screen
  return canOpen(ac.role, v) ? stateFor(room, v, ac.role) : null;
}
const unlockAt = new Map();
// Actions that need the server (hashing). Returns true when handled.
function serverAction(room, a) {
  if (a.type === 'setViewPassword') {
    if (!VIEWS.includes(a.view)) throw new Error('bad view');
    room.passwords ||= {};
    if (!a.password) delete room.passwords[a.view];
    else { if (typeof a.password !== 'string' || a.password.length < 4 || a.password.length > 100) throw new Error('Password must have 4 to 100 characters'); room.passwords[a.view] = hashPw(a.password); }
    if (!Object.keys(room.passwords).length) delete room.passwords;
    room.version++; return true;
  }
  if (a.type === 'rotateReadKey') { room.readKey = crypto.randomBytes(12).toString('hex'); room.version++; return true; }
  if (a.type === 'rotateRoleKey') { // new key for one role; whoever holds the old one loses access
    if (!ROLES.includes(a.role) || a.role === 'control') throw new Error('bad role');
    if (a.role === 'read') room.readKey = crypto.randomBytes(12).toString('hex');
    else room[a.role + 'Key'] = crypto.randomBytes(8).toString('hex');
    room.version++; return true;
  }
  if (a.type === 'resetViewers') { room.viewEpoch = (room.viewEpoch || 0) + 1; room.version++; return true; }
  if (a.type === 'nameConn') { // the name belongs to the device, so a reconnect keeps it
    const name = String(a.name || '').trim().slice(0, 40);
    const key = String(a.did || '');
    if (!key) throw new Error('no device');
    room.deviceNames ||= {};
    if (!name) delete room.deviceNames[key]; else room.deviceNames[key] = name;
    if (!Object.keys(room.deviceNames).length) delete room.deviceNames;
    room.version++; return true;
  }
  if (a.type === 'closeConn') {
    const c = [...(clients.get(room.id) || [])].find(x => x.id === a.id);
    if (!c) throw new Error('no such screen');
    clients.get(room.id).delete(c); // out of the list first, so the panel does not see it again
    c.close?.();
    room.version++; return true;
  }
  return false;
}
// Enforce the role, then run the action. Returns {code, body} when refused or invalid, null when done.
function runAction(room, role, a) {
  if (role === 'read') return { code: 401, body: { error: 'this token is read-only', code: 'unauthorized' } };
  if (!can(role, a.type)) return { code: 403, body: { error: 'this key cannot do that (needs the control key)', code: 'forbidden' } };
  try { serverAction(room, a) || apply(room, a); } catch (e) { return { code: 400, body: { error: e.message } }; }
  dirty = true; broadcast(room); return null;
}
const json = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
// A room that is not in memory. The link may be right: the room is gone (server restarted, demo slept, or it was deleted).
const gone = res => json(res, 404, { error: 'room not found', code: 'room_gone' });
const deny = (res, ac) => json(res, 401, ac.badKey ? { error: 'invalid token', code: 'unauthorized' } : { error: 'password required', needsPassword: !!ac.needsPassword, view: ac.view });
const body = req => new Promise((ok, no) => {
  let s = ''; req.on('data', c => { s += c; if (s.length > 1e5) { no(new Error('too large')); req.destroy(); } });
  req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch (e) { no(e); } });
});
const cookie = req => Object.fromEntries((req.headers.cookie || '').split(/;\s*/).filter(Boolean).map(c => { const i = c.indexOf('='); return [c.slice(0, i), c.slice(i + 1)]; })).ts;
const me = req => accounts.user(cookie(req));
const setCookie = (req, res, tok, maxAge = 30 * 86400) => res.setHeader('set-cookie', `ts=${tok}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}`);
// An event belongs to an account. Older events only carry the owner, so the owner's account still matches them.
const accountId = user => accounts.accountOf(user)?.id || null;
const mine = (user, id) => { const r = rooms.get(id); return r && (r.accountId ? r.accountId === accountId(user) : r.owner === user.id) ? r : null; };
const askAt = new Map();
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'); const p = url.pathname; let m;
  try {
    if ((m = p.match(/^\/api\/v1\/rooms\/(\w+)$/)) && req.method === 'GET') { // read-only public state
      const room = rooms.get(m[1]); if (!room) return gone(res);
      const ac = access(req, url, room); if (!ac.ok) return deny(res, ac);
      const st = stateForAccess(room, ac, url.searchParams.get('view'));
      if (!st) return json(res, 403, { error: 'this key cannot open that screen', code: 'forbidden' });
      const out = { room: st, now: Date.now() };
      const timing = ac.legacy || (ac.role === 'view' && ac.view === 'output') || ['control', 'operator', 'read'].includes(ac.role);
      if (timing && st.run) { const d = display(room, out.now); out.current = d.timer ? { timerId: d.timer.id, title: d.timer.title, speaker: d.timer.speaker, running: room.run.running, phase: d.phase, remainingMs: d.remainingMs } : null; }
      return json(res, 200, out);
    }
    if ((m = p.match(/^\/api\/rooms\/(\w+)\/unlock$/)) && req.method === 'POST') {
      const room = rooms.get(m[1]); if (!room) return gone(res);
      const b = await body(req); const view = b.view, ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0].trim(), k = `${ip}|${room.id}`;
      const f = unlockAt.get(k); if (f && f.n >= 10 && Date.now() < f.until) return json(res, 429, { error: 'Too many attempts. Try again in a few minutes.', code: 'rate' });
      const h = VIEWS.includes(view) && room.passwords?.[view];
      if (!h) return json(res, 400, { error: 'not protected' });
      if (!checkPw(String(b.password || ''), h)) { unlockAt.set(k, { n: (f && Date.now() < f.until ? f.n : 0) + 1, until: Date.now() + 10 * 60e3 }); return json(res, 403, { error: 'Wrong password', code: 'bad' }); }
      unlockAt.delete(k); addCookie(res, `va_${room.id}_${view}=${viewToken(room, view)}${cookieOpts(req)}`); return json(res, 200, { ok: true });
    }
    if ((m = p.match(/^\/api\/v1\/rooms\/(\w+)\/actions$/)) && req.method === 'POST') { // Bearer-token action API
      const room = rooms.get(m[1]); if (!room) return gone(res);
      const role = roleForKey(room, (req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
      if (!role) return json(res, 401, { error: 'invalid token', code: 'unauthorized' });
      const b = await body(req);
      const bad = runAction(room, role, b); if (bad) return json(res, bad.code, bad.body);
      return json(res, 200, { ok: true, room: publicRoom(room) });
    }
    if (p === '/api/signup' && req.method === 'POST' || p === '/api/login' && req.method === 'POST') {
      const b = await body(req);
      const ua = req.headers['user-agent'];
      try { const r = p === '/api/signup' ? accounts.signup(b.email, b.password, ua) : accounts.login(b.email, b.password, ua); setCookie(req, res, r.token); return json(res, 200, { user: r.user }); }
      catch (e) { return json(res, e.code === 'rate' ? 429 : 400, { error: e.message, code: e.code }); }
    }
    if (p === '/api/logout' && req.method === 'POST') { accounts.logout(cookie(req)); setCookie(req, res, '', 0); return json(res, 200, { ok: true }); }
    if (p === '/api/me') { const u = me(req); return json(res, 200, { user: u }); }
    if (p === '/api/account' && (req.method === 'GET' || req.method === 'PATCH')) {
      const u = me(req); if (!u) return json(res, 401, { error: 'login required' });
      if (req.method === 'PATCH') {
        const b = await body(req);
        try {
          if (b.accountName !== undefined) accounts.renameAccount(u, b.accountName);
          if (b.name !== undefined) accounts.renameUser(u, b.name);
        } catch (e) { return json(res, 400, { error: e.message, code: e.code }); }
        return json(res, 200, { user: accounts.user(cookie(req)) });
      }
      const events = [...rooms.values()].filter(r => (r.accountId ? r.accountId === u.account.id : r.owner === u.id)).length;
      return json(res, 200, { user: u, events, sessions: accounts.sessions(u, cookie(req)) });
    }
    if (p === '/api/account/password' && req.method === 'POST') {
      const u = me(req); if (!u) return json(res, 401, { error: 'login required' });
      const b = await body(req);
      try { const r = accounts.changePassword(u, b.current, b.next, req.headers['user-agent']); setCookie(req, res, r.token); return json(res, 200, { ok: true }); }
      catch (e) { return json(res, 400, { error: e.message, code: e.code }); }
    }
    if (p === '/api/account/sessions' && req.method === 'GET') {
      const u = me(req); if (!u) return json(res, 401, { error: 'login required' });
      return json(res, 200, { sessions: accounts.sessions(u, cookie(req)) });
    }
    if (p === '/api/account/sessions' && req.method === 'DELETE') { // every other browser
      const u = me(req); if (!u) return json(res, 401, { error: 'login required' });
      return json(res, 200, { closed: accounts.endOtherSessions(u, cookie(req)) });
    }
    if ((m = p.match(/^\/api\/account\/sessions\/([a-f0-9]{1,12})$/)) && req.method === 'DELETE') {
      const u = me(req); if (!u) return json(res, 401, { error: 'login required' });
      return json(res, 200, { ok: accounts.endSession(u, m[1]) });
    }
    if (p === '/api/my/rooms' && req.method === 'GET') {
      const u = me(req); if (!u) return json(res, 401, { error: 'login required' });
      const acc = accountId(u);
      return json(res, 200, { rooms: [...rooms.values()]
        .filter(r => (r.accountId ? r.accountId === acc : r.owner === u.id))
        .map(r => ({ id: r.id, key: r.key, name: r.name, talks: r.timers.filter(t => !t.heading).length, startAt: r.startAt || null, startDate: r.startDate || null, updated: r.updatedAt || r.createdAt || null, running: !!r.run?.running }))
        .sort((a, b) => (b.updated || 0) - (a.updated || 0)) });
    }
    if ((m = p.match(/^\/api\/my\/rooms\/(\w+)(\/duplicate)?$/))) {
      const u = me(req); if (!u) return json(res, 401, { error: 'login required' });
      const r = mine(u, m[1]); if (!r) return json(res, 404, { error: 'not found' });
      if (m[2] && req.method === 'POST') {
        const c = newRoom(`${r.name} (copy)`.slice(0, 120)); c.owner = u.id; c.accountId = accountId(u); c.startAt = r.startAt || null;
        c.timers = r.timers.map(t => newTimer({ ...t })); rooms.set(c.id, c); dirty = true; return json(res, 201, { id: c.id, key: c.key });
      }
      if (req.method === 'DELETE') { rooms.delete(r.id); for (const c of clients.get(r.id) || []) c.res.end(); clients.delete(r.id); dirty = true; return json(res, 200, { ok: true }); }
    }
    if ((m = p.match(/^\/api\/rooms\/(\w+)\/ask$/)) && req.method === 'POST') { // audience question, no key
      const room = rooms.get(m[1]); if (!room) return gone(res);
      if (!access(req, url, room, 'ask').ok) return json(res, 401, { error: 'password required', needsPassword: true, view: 'ask' });
      const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0].trim(), last = askAt.get(ip) || 0;
      if (Date.now() - last < 5000) return json(res, 429, { error: 'Wait a few seconds', code: 'rate' });
      const b = await body(req);
      try { apply(room, { type: 'ask', text: b.text, name: b.name, by: String(b.by || '').slice(0, 20) }); } catch (e) { return json(res, 400, { error: e.message }); }
      askAt.set(ip, Date.now()); if (askAt.size > 5000) askAt.clear(); dirty = true; return json(res, 200, { ok: true });
    }
    if ((m = p.match(/^\/api\/rooms\/(\w+)\/questions$/)) && req.method === 'GET') {
      const room = rooms.get(m[1]); if (!room) return gone(res);
      const role = roleForKey(room, keyOf(req, url)); // the moderator key is the point of this endpoint
      if (role !== 'control' && role !== 'moderator') return json(res, 403, { error: 'bad key', code: 'forbidden' });
      return json(res, 200, { name: room.name, questions: room.questions || [] });
    }
    if (p === '/docs/api') { res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8' }); return res.end(fs.readFileSync(path.join(dir, 'docs/API.md'))); }
    if (p === '/healthz') return json(res, 200, { ok: true, rooms: rooms.size });
    if (p === '/api/time') return json(res, 200, { now: Date.now() });
    if (p === '/api/rooms' && req.method === 'POST') {
      const b = await body(req); const r = newRoom(String(b.name || '').slice(0, 120) || undefined); const u = me(req); if (u) { r.owner = u.id; r.accountId = accountId(u); }
      // the zone the event is created in becomes the room's clock: opening it from another country must not
      // change what time the show starts
      if (typeof b.tz === 'string' && b.tz) { try { new Intl.DateTimeFormat('en-US', { timeZone: b.tz }); r.tz = b.tz; } catch {} }
      const seed = Array.isArray(b.timers) && b.timers.length ? b.timers.slice(0, 10)
        : [{ title: 'Opening', duration: 300 }, { title: 'Keynote', speaker: 'Speaker', duration: 1200 }];
      for (const t of seed) r.timers.push(newTimer(t));
      rooms.set(r.id, r); dirty = true;
      return json(res, 201, { id: r.id, key: r.key });
    }
    if ((m = p.match(/^\/api\/rooms\/(\w+)\/events$/))) {
      const room = rooms.get(m[1]); if (!room) return gone(res);
      const ac = access(req, url, room); if (!ac.ok) return deny(res, ac);
      const st = stateForAccess(room, ac, url.searchParams.get('view'));
      if (!st) return json(res, 403, { error: 'this key cannot open that screen', code: 'forbidden' });
      // The screen this connection keeps receiving: what it asked for when its key may open it, else what its key opens.
      const want = url.searchParams.get('view');
      const view = ac.role === 'view' ? kindFor(ac) : want && canOpen(ac.role, want) ? want : ROLE_HOME[ac.role];
      const client = {
        res, id: crypto.randomBytes(4).toString('hex'), did: (url.searchParams.get('did') || '').slice(0, 40),
        since: Date.now(), kind: kindFor(ac), role: ac.role || 'view', view, screen: screenOf(view, kindFor(ac), ac.role),
      };
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      res.write(`data: ${JSON.stringify({ room: st, now: Date.now() })}\n\n`);
      if (!clients.has(room.id)) clients.set(room.id, new Set());
      clients.get(room.id).add(client);
      broadcast(room); // a screen opened: the control panel's count changes now, not on the next action
      const ka = setInterval(() => res.write(': ka\n\n'), 20000);
      client.close = () => { try { res.write('event: kicked\ndata: {}\n\n'); } catch {} try { res.end(); } catch {} };
      req.on('close', () => { clearInterval(ka); clients.get(room.id)?.delete(client); broadcast(room); }); // and a screen closed
      return;
    }
    if ((m = p.match(/^\/api\/rooms\/(\w+)\/sheet$/)) && req.method === 'POST') { // a rundown that lives in a Google Sheet
      const room = rooms.get(m[1]); if (!room) return gone(res);
      const b = await body(req);
      const role = roleForKey(room, b.key); if (!role || !can(role, 'importTimers')) return json(res, 403, { error: 'bad key' });
      try { return json(res, 200, { ok: true, text: await fetchSheet(b.link) }); }
      catch (e) { return json(res, 400, { error: e.name === 'AbortError' ? 'sheet timed out' : e.message }); }
    }
    if ((m = p.match(/^\/api\/rooms\/(\w+)\/action$/)) && req.method === 'POST') {
      const room = rooms.get(m[1]); if (!room) return gone(res);
      const b = await body(req);
      const role = roleForKey(room, b.key); if (!role) return json(res, 403, { error: 'bad key' });
      const bad = runAction(room, role, b.action || {}); if (bad) return json(res, bad.code, bad.body);
      return json(res, 200, { ok: true });
    }
    if ((m = p.match(/^\/r\/(\w+)\/(output|agenda|ask)$/)) && rooms.has(m[1])) { const rm = rooms.get(m[1]); if (!rm.passwords?.[m[2]]) addCookie(res, `va_${rm.id}_${m[2]}=${viewToken(rm, m[2])}${cookieOpts(req)}`); }
    if (p === '/' || p === '/login' || p === '/dashboard' || p === '/account' || /^\/r\/\w+\/(control|output|agenda|ask|moderate|operator)$/.test(p)) { res.writeHead(200, { 'content-type': MIME['.html'] }); return res.end(fs.readFileSync(path.join(dir, 'public/index.html'))); }
    const f = path.join(dir, 'public', path.basename(p));
    if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' }); return res.end(fs.readFileSync(f)); }
    json(res, 404, { error: 'not found' });
  } catch (e) { json(res, 500, { error: e.message }); }
}).listen(PORT, () => console.log(`timedstage on http://localhost:${PORT}`));
