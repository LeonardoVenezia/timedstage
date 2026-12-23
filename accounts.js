// Accounts: email + password (scrypt hash), cookie sessions. Stored in a JSON file next to the rooms file.
// A user belongs to one account (the workspace: the person's own, for now), and events belong to the account,
// so a second person can later be added to the same events without moving anything.
import crypto from 'node:crypto';
import fs from 'node:fs';

export const hashPw = (pw, salt = crypto.randomBytes(16).toString('hex')) => `${salt}:${crypto.scryptSync(pw, salt, 64).toString('hex')}`;
export const checkPw = (pw, stored) => {
  const [salt, h] = stored.split(':'); const a = Buffer.from(h, 'hex'), b = crypto.scryptSync(pw, salt, 64);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
export const validEmail = e => typeof e === 'string' && e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
// What a browser says about itself, cut down to something a person can read in a list of sessions.
export const deviceOf = ua => {
  const s = String(ua || '');
  const os = /iPhone/.test(s) ? 'iPhone' : /iPad/.test(s) ? 'iPad' : /Android/.test(s) ? 'Android'
    : /Mac OS X/.test(s) ? 'Mac' : /Windows/.test(s) ? 'Windows' : /Linux/.test(s) ? 'Linux' : '';
  const br = /Edg\//.test(s) ? 'Edge' : /Chrome\//.test(s) ? 'Chrome' : /Firefox\//.test(s) ? 'Firefox' : /Safari\//.test(s) ? 'Safari' : '';
  return [br, os].filter(Boolean).join(' · ') || '—';
};
const clean = s => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 120);

export function createAccounts(file) {
  let db = { users: [], accounts: [], sessions: {} }, dirty = false;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    db = { users: raw.users || [], accounts: raw.accounts || [], sessions: raw.sessions || {} };
  } catch (e) { if (e.code !== 'ENOENT') console.error('could not load', file, e.message); }
  const save = () => { if (!dirty) return; fs.writeFileSync(file + '.tmp', JSON.stringify(db), { mode: 0o600 }); fs.renameSync(file + '.tmp', file); dirty = false; };
  setInterval(save, 2000).unref();
  const fails = new Map(); // email -> {n, until}
  const SESSION_MS = 30 * 864e5;
  const key = tok => crypto.createHash('sha256').update(tok).digest('hex');

  // Every user owns an account, including the ones created before accounts existed: they get one on load.
  const accountFor = u => {
    let a = db.accounts.find(x => x.id === u.accountId);
    if (!a) {
      a = { id: crypto.randomBytes(6).toString('hex'), name: '', plan: 'free', created: u.created || Date.now(), ownerId: u.id };
      db.accounts.push(a); u.accountId = a.id; dirty = true;
    }
    return a;
  };
  for (const u of db.users) accountFor(u);

  const newSession = (uid, ua) => {
    const tok = crypto.randomBytes(32).toString('hex'), now = Date.now();
    db.sessions[key(tok)] = { uid, exp: now + SESSION_MS, created: now, seen: now, ua: String(ua || '').slice(0, 200) };
    dirty = true; return tok;
  };
  const publicUser = u => { const a = accountFor(u); return { id: u.id, email: u.email, name: u.name || '', account: { id: a.id, name: a.name || '', plan: a.plan || 'free', created: a.created } }; };

  return {
    save,
    signup(email, password, ua) {
      if (!validEmail(email)) throw Object.assign(new Error('Enter a valid email'), { code: 'email' });
      if (typeof password !== 'string' || password.length < 8 || password.length > 200) throw Object.assign(new Error('Password must have at least 8 characters'), { code: 'password' });
      email = email.trim().toLowerCase();
      if (db.users.some(u => u.email === email)) throw Object.assign(new Error('That email already has an account'), { code: 'exists' });
      const u = { id: crypto.randomBytes(6).toString('hex'), email, hash: hashPw(password), name: '', created: Date.now() };
      db.users.push(u); accountFor(u); dirty = true;
      return { user: publicUser(u), token: newSession(u.id, ua) };
    },
    login(email, password, ua) {
      email = String(email || '').trim().toLowerCase();
      const f = fails.get(email); if (f && f.n >= 5 && Date.now() < f.until) throw Object.assign(new Error('Too many attempts. Try again in a few minutes.'), { code: 'rate' });
      const u = db.users.find(x => x.email === email);
      const ok = u ? checkPw(String(password || ''), u.hash) : (hashPw('x'), false); // same work either way
      if (!ok) { const n = (f && Date.now() < f.until ? f.n : 0) + 1; fails.set(email, { n, until: Date.now() + 10 * 60e3 }); throw Object.assign(new Error('Wrong email or password'), { code: 'bad' }); }
      fails.delete(email); return { user: publicUser(u), token: newSession(u.id, ua) };
    },
    user(token) {
      if (!token) return null;
      const h = key(token), s = db.sessions[h];
      if (!s || s.exp < Date.now()) { if (s) { delete db.sessions[h]; dirty = true; } return null; }
      const u = db.users.find(x => x.id === s.uid);
      if (!u) return null;
      if (Date.now() - (s.seen || 0) > 60e3) { s.seen = Date.now(); dirty = true; } // "last seen", to the minute
      return publicUser(u);
    },
    // The account a user works in; every event is filed under it.
    accountOf(user) { const u = db.users.find(x => x.id === user?.id); return u ? accountFor(u) : null; },
    renameAccount(user, name) {
      const a = this.accountOf(user); if (!a) throw Object.assign(new Error('no account'), { code: 'bad' });
      a.name = clean(name); dirty = true; return { id: a.id, name: a.name, plan: a.plan || 'free' };
    },
    renameUser(user, name) {
      const u = db.users.find(x => x.id === user?.id); if (!u) throw Object.assign(new Error('no user'), { code: 'bad' });
      u.name = clean(name); dirty = true; return publicUser(u);
    },
    // Changing the password signs out every other browser and keeps this one, which is what a person expects
    // after "I think someone else has my password".
    changePassword(user, current, next, ua) {
      const u = db.users.find(x => x.id === user?.id); if (!u) throw Object.assign(new Error('no user'), { code: 'bad' });
      if (!checkPw(String(current || ''), u.hash)) throw Object.assign(new Error('Wrong password'), { code: 'badpw' });
      if (typeof next !== 'string' || next.length < 8 || next.length > 200) throw Object.assign(new Error('Password must have at least 8 characters'), { code: 'password' });
      u.hash = hashPw(next); dirty = true;
      for (const [h, s] of Object.entries(db.sessions)) if (s.uid === u.id) delete db.sessions[h];
      return { token: newSession(u.id, ua) };
    },
    sessions(user, currentToken) {
      const cur = currentToken ? key(currentToken) : '';
      return Object.entries(db.sessions)
        .filter(([, s]) => s.uid === user?.id && s.exp >= Date.now())
        .map(([h, s]) => ({ id: h.slice(0, 12), current: h === cur, device: deviceOf(s.ua), created: s.created || null, seen: s.seen || null }))
        .sort((a, b) => (b.seen || 0) - (a.seen || 0));
    },
    endSession(user, id) {
      const hit = Object.keys(db.sessions).find(h => h.startsWith(String(id || '')) && db.sessions[h].uid === user?.id);
      if (hit) { delete db.sessions[hit]; dirty = true; }
      return !!hit;
    },
    endOtherSessions(user, currentToken) {
      const cur = currentToken ? key(currentToken) : ''; let n = 0;
      for (const [h, s] of Object.entries(db.sessions)) if (s.uid === user?.id && h !== cur) { delete db.sessions[h]; n++; dirty = true; }
      return n;
    },
    logout(token) { if (token) { delete db.sessions[key(token)]; dirty = true; } },
  };
}
