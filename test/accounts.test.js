import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';

test('accounts: signup, login, dashboard rooms, isolation, delete, hashed storage', async () => {
  const port = 3900 + Math.floor(Math.random() * 90), file = `/tmp/acc-${port}.json`, B = `http://localhost:${port}`;
  for (const f of [file, file + '.users.json']) fs.rmSync(f, { force: true });
  const p = spawn('node', ['server.js'], { env: { ...process.env, PORT: port, DATA_FILE: file } }); await once(p.stdout, 'data');
  const call = async (path, o = {}, ck) => { const r = await fetch(B + path, { ...o, headers: { ...(ck ? { cookie: ck } : {}), ...(o.headers || {}) } }); return { r, j: await r.json().catch(() => ({})) }; };
  const post = (path, obj, ck) => call(path, { method: 'POST', body: JSON.stringify(obj) }, ck);
  try {
    assert.equal((await post('/api/signup', { email: 'bad', password: 'longenough' })).r.status, 400);
    assert.equal((await post('/api/signup', { email: 'a@x.com', password: 'short' })).r.status, 400);
    const a = await post('/api/signup', { email: 'Ana@Example.com', password: 'correct horse' });
    assert.equal(a.r.status, 200); assert.equal(a.j.user.email, 'ana@example.com');
    const setc = a.r.headers.get('set-cookie'); assert.match(setc, /HttpOnly/); const ckA = setc.split(';')[0];
    assert.equal((await post('/api/signup', { email: 'ana@example.com', password: 'another one' })).r.status, 400);
    assert.equal((await call('/api/me', {}, ckA)).j.user.email, 'ana@example.com');
    assert.equal((await call('/api/me')).j.user, null);
    // a room created while logged in shows in the dashboard; an anonymous one does not
    const mineR = (await post('/api/rooms', { name: 'Gala' }, ckA)).j; await post('/api/rooms', {});
    const list = (await call('/api/my/rooms', {}, ckA)).j.rooms; assert.deepEqual(list.map(r => r.name), ['Gala']); assert.equal(list[0].key, mineR.key);
    assert.equal((await call('/api/my/rooms')).r.status, 401);
    // second user cannot see or delete it
    const bob = await post('/api/signup', { email: 'bob@example.com', password: 'bobs password' }); const ckB = bob.r.headers.get('set-cookie').split(';')[0];
    assert.deepEqual((await call('/api/my/rooms', {}, ckB)).j.rooms, []);
    assert.equal((await call(`/api/my/rooms/${mineR.id}`, { method: 'DELETE' }, ckB)).r.status, 404);
    // public state never exposes owner or key
    const pub = JSON.stringify((await call(`/api/v1/rooms/${mineR.id}`)).j); assert.ok(!pub.includes(mineR.key) && !pub.includes('owner'));
    // duplicate then delete
    const dup = (await post(`/api/my/rooms/${mineR.id}/duplicate`, {}, ckA)).j; assert.notEqual(dup.id, mineR.id);
    assert.equal((await call('/api/my/rooms', {}, ckA)).j.rooms.length, 2);
    assert.equal((await call(`/api/my/rooms/${dup.id}`, { method: 'DELETE' }, ckA)).r.status, 200);
    assert.equal((await call('/api/my/rooms', {}, ckA)).j.rooms.length, 1);
    // login: wrong password, rate limit, right password; logout kills the session
    assert.equal((await post('/api/login', { email: 'ana@example.com', password: 'nope nope' })).j.code, 'bad');
    const ok = await post('/api/login', { email: 'ana@example.com', password: 'correct horse' }); assert.equal(ok.r.status, 200);
    const ck2 = ok.r.headers.get('set-cookie').split(';')[0];
    await post('/api/logout', {}, ck2); assert.equal((await call('/api/me', {}, ck2)).j.user, null);
    for (let i = 0; i < 5; i++) await post('/api/login', { email: 'bob@example.com', password: 'wrong wrong' });
    assert.equal((await post('/api/login', { email: 'bob@example.com', password: 'bobs password' })).r.status, 429);
    // storage: password is hashed, never plain
    p.kill('SIGTERM'); await once(p, 'exit');
    const raw = fs.readFileSync(file + '.users.json', 'utf8'); assert.ok(!raw.includes('correct horse') && raw.includes('scrypt') === false && raw.includes('"hash"'));
  } finally { p.kill(); }
});

test('account: who you are, the workspace, the plan, and the sessions a person can close', async () => {
  const port = 5000 + Math.floor(Math.random() * 90), file = `/tmp/acc2-${port}.json`, B = `http://localhost:${port}`;
  for (const f of [file, file + '.users.json']) fs.rmSync(f, { force: true });
  const p = spawn('node', ['server.js'], { env: { ...process.env, PORT: port, DATA_FILE: file } }); await once(p.stdout, 'data');
  const call = async (path, o = {}, ck) => { const r = await fetch(B + path, { ...o, headers: { ...(ck ? { cookie: ck } : {}), 'user-agent': o.ua || 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0 Safari/537.36', ...(o.headers || {}) } }); return { r, j: await r.json().catch(() => ({})) }; };
  const post = (path, obj, ck, ua) => call(path, { method: 'POST', body: JSON.stringify(obj), ua }, ck);
  try {
    const a = await post('/api/signup', { email: 'ana@example.com', password: 'correct horse' });
    const ckA = a.r.headers.get('set-cookie').split(';')[0];
    assert.ok(a.j.user.account?.id, 'a person gets a workspace of their own');
    assert.equal(a.j.user.account.plan, 'free');

    // events are filed under the workspace, and the count shows on the account
    const ev = (await post('/api/rooms', { name: 'Congreso' }, ckA)).j;
    const acc = (await call('/api/account', {}, ckA)).j;
    assert.equal(acc.events, 1);
    assert.equal(acc.sessions.length, 1);
    assert.equal(acc.sessions[0].current, true);
    assert.match(acc.sessions[0].device, /Chrome/, 'the session says what device it is');

    // names: the person and the workspace are two different things
    const ren = await call('/api/account', { method: 'PATCH', body: JSON.stringify({ name: 'Ana Ruiz', accountName: 'Ana Ruiz Producciones' }) }, ckA);
    assert.equal(ren.j.user.name, 'Ana Ruiz');
    assert.equal(ren.j.user.account.name, 'Ana Ruiz Producciones');
    assert.equal(ren.j.user.email, 'ana@example.com', 'the email is not changed from here');

    // a second browser is another session, and closing the others leaves this one open
    const b = await post('/api/login', { email: 'ana@example.com', password: 'correct horse' }, null, 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Safari/604.1');
    const ckB = b.r.headers.get('set-cookie').split(';')[0];
    const both = (await call('/api/account/sessions', {}, ckB)).j.sessions;
    assert.equal(both.length, 2); assert.ok(both.some(x => x.device === 'Safari · iPhone'));
    assert.equal((await call('/api/account/sessions', { method: 'DELETE' }, ckB)).j.closed, 1);
    assert.equal((await call('/api/me', {}, ckA)).j.user, null, 'the other browser is signed out');
    assert.equal((await call('/api/me', {}, ckB)).j.user.email, 'ana@example.com', 'and this one is not');

    // changing the password closes every other session and keeps the one that changed it
    const c = await post('/api/login', { email: 'ana@example.com', password: 'correct horse' });
    const ckC = c.r.headers.get('set-cookie').split(';')[0];
    const bad = await post('/api/account/password', { current: 'wrong one', next: 'a much better one' }, ckB);
    assert.equal(bad.r.status, 400); assert.equal(bad.j.code, 'badpw');
    const ok = await post('/api/account/password', { current: 'correct horse', next: 'a much better one' }, ckB);
    assert.equal(ok.r.status, 200);
    const ckNew = ok.r.headers.get('set-cookie').split(';')[0];
    assert.equal((await call('/api/me', {}, ckC)).j.user, null, 'the other browser lost its session');
    assert.equal((await call('/api/me', {}, ckNew)).j.user.email, 'ana@example.com', 'the browser that changed it stays');
    assert.equal((await post('/api/login', { email: 'ana@example.com', password: 'a much better one' })).r.status, 200, 'the new password works');
    assert.equal((await post('/api/login', { email: 'ana@example.com', password: 'correct horse' })).r.status, 400, 'the old one does not');

    // the event survived all of that, still filed under the same workspace
    assert.deepEqual((await call('/api/my/rooms', {}, ckNew)).j.rooms.map(r => r.name), ['Congreso']);
    assert.equal((await call('/api/account', {}, ckNew)).j.user.account.name, 'Ana Ruiz Producciones');
  } finally { p.kill(); }
});

test('a person who signed up before accounts existed gets a workspace on load', async () => {
  const { createAccounts, hashPw } = await import('../accounts.js');
  const file = `/tmp/acc-legacy-${Math.floor(Math.random() * 1e6)}.json`;
  fs.writeFileSync(file, JSON.stringify({ users: [{ id: 'u1', email: 'old@example.com', hash: hashPw('long password'), created: 1700000000000 }], sessions: {} }));
  const acc = createAccounts(file);
  const r = acc.login('old@example.com', 'long password');
  assert.ok(r.user.account?.id, 'the old user now belongs to a workspace');
  assert.equal(r.user.account.created, 1700000000000, 'the workspace keeps the age of the account');
  acc.save(); fs.rmSync(file, { force: true });
});
