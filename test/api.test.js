import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

test('bearer action API: 401 without token, 200 with, state updates', async () => {
  const port = 3150 + Math.floor(Math.random() * 500);
  const p = spawn('node', ['server.js'], { env: { ...process.env, PORT: port, DATA_FILE: `/tmp/api-test-${port}.json` } });
  await once(p.stdout, 'data');
  try {
    const base = `http://localhost:${port}`;
    const { id, key } = await (await fetch(`${base}/api/rooms`, { method: 'POST', body: '{}' })).json();
    const url = `${base}/api/v1/rooms/${id}/actions`;
    assert.equal((await fetch(url, { method: 'POST', body: '{"type":"start"}' })).status, 401);
    assert.equal((await fetch(url, { method: 'POST', headers: { authorization: 'Bearer wrong' }, body: '{"type":"start"}' })).status, 401);
    const ok = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: '{"type":"start"}' });
    assert.equal(ok.status, 200);
    const st = await (await fetch(`${base}/api/v1/rooms/${id}`)).json();
    assert.equal(st.room.run.running, true);
    assert.equal(JSON.stringify(st).includes(key), false, 'state must not leak key');
    assert.equal((await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: '{"type":"zzz"}' })).status, 400);
  } finally { p.kill(); }
});

test('notes survive every path a talk can be created by', async () => {
  const port = 3150 + Math.floor(Math.random() * 500);
  const p = spawn('node', ['server.js'], { env: { ...process.env, PORT: port, DATA_FILE: `/tmp/notes-${port}.json` } });
  await once(p.stdout, 'data');
  try {
    const base = `http://localhost:${port}`;
    const { id, key } = await (await fetch(`${base}/api/rooms`, { method: 'POST', body: JSON.stringify({ timers: [{ title: 'Apertura', duration: 300, notes: 'Esperar el video' }] }) })).json();
    const get = async (rid = id) => (await (await fetch(`${base}/api/v1/rooms/${rid}`, { headers: { authorization: `Bearer ${key}` } })).json()).room;
    assert.equal((await get()).timers[0].notes, 'Esperar el video', 'a talk seeded when the room is created keeps its notes');
    const seeded = await (await fetch(`${base}/api/rooms`, { method: 'POST', body: JSON.stringify({ timers: [{ title: 'Mañana', heading: true }, { title: 'Charla', duration: 1200, mode: 'clock', linked: true, wrapYellow: 90, notes: 'n1' }] }) })).json();
    const st2 = (await (await fetch(`${base}/api/v1/rooms/${seeded.id}`, { headers: { authorization: `Bearer ${seeded.key}` } })).json()).room.timers;
    assert.deepEqual(st2.map(t => [t.title, t.heading, t.mode, t.linked, t.wrapYellow, t.notes]),
      [['Mañana', true, 'countdown', false, 60, ''], ['Charla', false, 'clock', true, 90, 'n1']],
      'seeded talks go through the same sanitizer as every other talk');
    const post = a => fetch(`${base}/api/v1/rooms/${id}/actions`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(a) });
    const t = (await get()).timers[0].id;
    await post({ type: 'updateTimer', id: t, notes: 'Micrófono 2' });
    assert.equal((await get()).timers[0].notes, 'Micrófono 2', 'updateTimer writes notes');
    await post({ type: 'addTimer', timer: { title: 'Cierre', duration: 120, notes: 'Foto grupal' } });
    const after = await get();
    assert.equal(after.timers.at(-1).notes, 'Foto grupal', 'addTimer writes notes');
    await post({ type: 'importTimers', timers: [{ title: 'Bloque', duration: 600, notes: 'Traer café' }] });
    assert.equal((await get()).timers.at(-1).notes, 'Traer café', 'importTimers writes notes');
    await post({ type: 'updateTimer', id: t, notes: 'x'.repeat(900) });
    assert.equal((await get()).timers[0].notes.length, 500, 'notes are capped at 500 characters');
  } finally { p.kill(); }
});

test('healthz', async () => {
  const port = 3700 + Math.floor(Math.random() * 100);
  const p = spawn('node', ['server.js'], { env: { ...process.env, PORT: port, DATA_FILE: `/tmp/hz-${port}.json` } });
  await once(p.stdout, 'data');
  try { assert.equal((await (await fetch(`http://localhost:${port}/healthz`)).json()).ok, true); } finally { p.kill(); }
});

test('a room that is gone says so, and a wrong key on a live room says something else', async () => {
  const port = 3150 + Math.floor(Math.random() * 500);
  const p = spawn('node', ['server.js'], { env: { ...process.env, PORT: port, DATA_FILE: `/tmp/gone-${port}.json` } });
  await once(p.stdout, 'data');
  try {
    const base = `http://localhost:${port}`;
    const gone = await fetch(`${base}/api/v1/rooms/doesnotexist?view=control&key=abc123`);
    assert.equal(gone.status, 404);
    assert.equal((await gone.json()).code, 'room_gone', 'a room that is not there is not a bad key');
    const q = await fetch(`${base}/api/rooms/doesnotexist/questions?key=abc123`);
    assert.equal((await q.json()).code, 'room_gone', 'the moderator poll gets the same answer');
    const ev = await fetch(`${base}/api/rooms/doesnotexist/events?view=output&key=abc123`);
    assert.equal((await ev.json()).code, 'room_gone', 'and so does the screen feed');
    const { id } = await (await fetch(`${base}/api/rooms`, { method: 'POST', body: '{}' })).json();
    const wrong = await fetch(`${base}/api/v1/rooms/${id}?view=control&key=abc123`);
    assert.equal(wrong.status, 401);
    assert.equal((await wrong.json()).code, 'unauthorized', 'a live room with a key that is not its own keeps its own answer');
  } finally { p.kill(); }
});

test('a room keeps the clock of the country it was created in', async () => {
  const port = 3150 + Math.floor(Math.random() * 500);
  const p = spawn('node', ['server.js'], { env: { ...process.env, PORT: port, DATA_FILE: `/tmp/api-test-tz-${port}.json` } });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) { try { if ((await fetch(`${base}/healthz`)).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
  try {
    const mk = async tz => (await (await fetch(`${base}/api/rooms`, { method: 'POST', body: JSON.stringify({ tz }) })).json());
    const mx = await mk('America/Mexico_City');
    const state = async j => (await (await fetch(`${base}/api/v1/rooms/${j.id}`, { headers: { authorization: `Bearer ${j.key}` } })).json()).room;
    assert.equal((await state(mx)).tz, 'America/Mexico_City', 'the zone the event was created in sticks to the room');
    const bogus = await mk('Mars/Olympus_Mons');
    assert.equal((await state(bogus)).tz ?? null, null, 'a zone name that is not a real place is ignored, not stored');
    const none = await mk(undefined);
    assert.equal((await state(none)).tz ?? null, null, 'a room created without a zone keeps following the device, as before');
  } finally { p.kill(); }
});
