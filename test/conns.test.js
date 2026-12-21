// Screens that are open: the panel sees them one by one, can name a screen, and can close one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';

test('the panel lists the open screens, names them, and closes one', async () => {
  const port = 5200 + Math.floor(Math.random() * 90), B = `http://localhost:${port}`;
  fs.rmSync(`/tmp/conns-${port}.json`, { force: true });
  const srv = spawn('node', ['server.js'], { env: { ...process.env, PORT: String(port), DATA_FILE: `/tmp/conns-${port}.json` } });
  await once(srv.stdout, 'data');
  const ctl = new AbortController();
  try {
    const { id, key } = await (await fetch(`${B}/api/rooms`, { method: 'POST', body: '{}' })).json();
    const act = a => fetch(`${B}/api/v1/rooms/${id}/actions`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(a) });
    const state = async () => (await (await fetch(`${B}/api/v1/rooms/${id}`, { headers: { authorization: `Bearer ${key}` } })).json()).room;

    // one stage screen, the way a tablet on stage would open it
    const res = await fetch(`${B}/api/rooms/${id}/events?view=output&did=device-one`, { signal: ctl.signal });
    assert.equal(res.status, 200);
    const reader = res.body.getReader();
    await reader.read(); // the first frame
    await new Promise(r => setTimeout(r, 300));

    let conns = (await state()).conns;
    assert.equal(conns.length, 1, 'the panel sees the one screen that is open');
    assert.equal(conns[0].screen, 'stage', 'and knows what it is showing');
    assert.equal(conns[0].name, '', 'with no name until somebody gives it one');
    assert.equal(conns[0].did, 'device-one', 'and which device it belongs to');

    // name it: the name belongs to the device
    assert.equal((await act({ type: 'nameConn', did: 'device-one', name: 'Stage left' })).status, 200);
    conns = (await state()).conns;
    assert.equal(conns[0].name, 'Stage left', 'the name shows in the panel');

    // the screen reconnects (a network blip): same device, so it keeps its name
    ctl.abort();
    await new Promise(r => setTimeout(r, 300));
    const ctl2 = new AbortController();
    const res2 = await fetch(`${B}/api/rooms/${id}/events?view=output&did=device-one`, { signal: ctl2.signal });
    const reader2 = res2.body.getReader();
    await reader2.read();
    await new Promise(r => setTimeout(r, 300));
    conns = (await state()).conns;
    assert.equal(conns.length, 1, 'one screen again, not two');
    assert.equal(conns[0].name, 'Stage left', 'and the name came back with the device');

    // close it: the screen is told why, and the panel stops listing it
    assert.equal((await act({ type: 'closeConn', id: conns[0].id })).status, 200);
    let text = '';
    for (let i = 0; i < 20 && !/kicked/.test(text); i++) {
      const { value, done } = await reader2.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    assert.match(text, /event: kicked/, 'the screen is told it was closed, so it can stop instead of reconnecting');
    await new Promise(r => setTimeout(r, 300));
    assert.equal((await state()).conns.length, 0, 'and the panel stops listing it');
    ctl2.abort();
  } finally { srv.kill(); }
});

test('only the control key may name or close a screen', async () => {
  const port = 5250 + Math.floor(Math.random() * 40), B = `http://localhost:${port}`;
  fs.rmSync(`/tmp/conns2-${port}.json`, { force: true });
  const srv = spawn('node', ['server.js'], { env: { ...process.env, PORT: String(port), DATA_FILE: `/tmp/conns2-${port}.json` } });
  await once(srv.stdout, 'data');
  try {
    const { id, key } = await (await fetch(`${B}/api/rooms`, { method: 'POST', body: '{}' })).json();
    const asOperator = (a, k) => fetch(`${B}/api/v1/rooms/${id}/actions`, { method: 'POST', headers: { authorization: `Bearer ${k}` }, body: JSON.stringify(a) });
    const full = (await (await fetch(`${B}/api/v1/rooms/${id}`, { headers: { authorization: `Bearer ${key}` } })).json()).room;
    assert.equal((await asOperator({ type: 'nameConn', did: 'x', name: 'n' }, full.operatorKey)).status, 403, 'the operator screen cannot rename');
    assert.equal((await asOperator({ type: 'closeConn', id: 'nope' }, full.operatorKey)).status, 403, 'nor close a screen');
  } finally { srv.kill(); }
});
