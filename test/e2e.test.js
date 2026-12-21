// Real-browser end-to-end test over the Chrome DevTools Protocol (no deps).
// Skipped when no Chrome/Chromium binary or no global WebSocket (Node >= 22).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';

const chrome = ['google-chrome', 'chromium', 'chromium-browser'].find(b => { try { execSync(`which ${b}`, { stdio: 'ignore' }); return true; } catch { return false; } });
const skip = !chrome || typeof WebSocket === 'undefined' ? 'needs Chrome and Node >= 22' : false;
const sleep = ms => new Promise(r => setTimeout(r, ms));

const attach = ws => {
  let n = 0; const pend = new Map();
  ws.onmessage = m => { const d = JSON.parse(m.data); pend.get(d.id)?.(d); };
  const ev = expr => new Promise(res => { const id = ++n; pend.set(id, res); ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true } })); }).then(d => d.result?.result?.value);
  return { ev, close: () => ws.close() };
};
async function page(port, url) {
  const t = await (await fetch(`http://localhost:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl); await once(ws, 'open');
  return attach(ws);
}
// A browser-level session, to make isolated contexts: two of them are two machines as far as a site can tell.
async function browser(port) {
  const v = await (await fetch(`http://localhost:${port}/json/version`)).json();
  const ws = new WebSocket(v.webSocketDebuggerUrl); await once(ws, 'open');
  let n = 0; const pend = new Map();
  ws.onmessage = m => { const d = JSON.parse(m.data); pend.get(d.id)?.(d); };
  const send = (method, params = {}) => new Promise(res => { const id = ++n; pend.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
  return { send, close: () => ws.close() };
}
async function pageIn(port, browserContextId, url) {
  const b = await browser(port);
  const { result: { targetId } } = await b.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { result: { sessionId } } = await b.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params = {}) => b.send(method, { ...params, sessionId });
  await send('Page.navigate', { url });
  b.close();
  const list = await (await fetch(`http://localhost:${port}/json/list`)).json();
  const t = list.find(x => x.id === targetId);
  const ws = new WebSocket(t.webSocketDebuggerUrl); await once(ws, 'open');
  return attach(ws);
}

test('a blackout ended by someone else leaves a trace on the operator screen', { skip, timeout: 90000 }, async () => {
  const sp = 3900 + Math.floor(Math.random() * 90), cp = sp + 400;
  const srv = spawn('node', ['server.js'], { env: { ...process.env, PORT: sp, DATA_FILE: `/tmp/e2e-trace-${sp}.json` } });
  await once(srv.stdout, 'data');
  const br = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${cp}`, `--user-data-dir=/tmp/e2e-trace-${cp}`, 'about:blank'], { stdio: 'ignore' });
  try {
    for (let i = 0; i < 50; i++) { try { await fetch(`http://localhost:${cp}/json/version`); break; } catch { await sleep(200); } }
    const { id, key } = await (await fetch(`http://localhost:${sp}/api/rooms`, { method: 'POST', body: '{}' })).json();
    const st = (await (await fetch(`http://localhost:${sp}/api/v1/rooms/${id}`, { headers: { authorization: `Bearer ${key}` } })).json()).room;
    const act = a => fetch(`http://localhost:${sp}/api/v1/rooms/${id}/actions`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(a) });
    await act({ type: 'start' });
    await fetch(`http://localhost:${sp}/api/rooms/${id}/ask`, { method: 'POST', body: JSON.stringify({ text: 'Habra slides?', name: 'Ana' }) });
    const ctl = await page(cp, `http://localhost:${sp}/r/${id}/control?key=${key}`);
    const op = await page(cp, `http://localhost:${sp}/r/${id}/operator?key=${st.operatorKey}`);
    const mod = await page(cp, `http://localhost:${sp}/r/${id}/moderate?key=${st.moderatorKey}`);
    await sleep(2000);
    assert.equal(await op.ev(`getComputedStyle(document.querySelector('#boEnd')).display`), 'none', 'no trace to show at the start');
    await ctl.ev(`document.querySelector('button[data-a=blackout]').click()`);
    await sleep(1200);
    assert.equal(await ctl.ev(`document.querySelector('button[data-a=blackout]').textContent`), 'Blackout on');
    assert.equal(await op.ev(`getComputedStyle(document.querySelector('#boEnd')).display`), 'none', 'putting the stage in blackout is not an end');
    await mod.ev(`document.querySelector('[data-s=shown]').click()`);
    await sleep(1500);
    const trace = await op.ev(`document.querySelector('#boEnd').textContent`);
    assert.match(trace, /Blackout ended by a moderator question: Habra slides\?/, `the operator screen says what ended it, got "${trace}"`);
    assert.equal(await ctl.ev(`document.querySelector('button[data-a=blackout]').textContent`), 'Blackout', 'and the panel shows the blackout is over');
    await sleep(21000);
    assert.equal(await op.ev(`getComputedStyle(document.querySelector('#boEnd')).display`), 'none', 'the trace goes away by itself after a few seconds');
    mod.close(); op.close(); ctl.close();
  } finally { br.kill(); srv.kill(); }
});

test('blackout turns the stage screen black and the show keeps running', { skip, timeout: 60000 }, async () => {
  const sp = 3800 + Math.floor(Math.random() * 100), cp = sp + 400;
  const srv = spawn('node', ['server.js'], { env: { ...process.env, PORT: sp, DATA_FILE: `/tmp/e2e-bo-${sp}.json` } });
  await once(srv.stdout, 'data');
  const br = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${cp}`, `--user-data-dir=/tmp/e2e-bo-${cp}`, 'about:blank'], { stdio: 'ignore' });
  try {
    for (let i = 0; i < 50; i++) { try { await fetch(`http://localhost:${cp}/json/version`); break; } catch { await sleep(200); } }
    const { id, key } = await (await fetch(`http://localhost:${sp}/api/rooms`, { method: 'POST', body: '{}' })).json();
    const ctl = await page(cp, `http://localhost:${sp}/r/${id}/control?key=${key}`);
    const out = await page(cp, `http://localhost:${sp}/r/${id}/output`);
    await sleep(1500);
    await ctl.ev(`document.querySelector('button[data-a=start]').click()`);
    await sleep(1200);
    const before = await out.ev(`document.querySelector('#big').textContent`);
    assert.match(before, /^0[45]:\d\d$/, 'the stage shows the countdown before the blackout');
    await ctl.ev(`document.querySelector('button[data-a=blackout]').click()`);
    await sleep(1200);
    assert.equal(await out.ev(`!!document.querySelector('.out.blackout')`), true, 'the stage goes black');
    assert.equal(await out.ev(`!!document.querySelector('#big')`), false, 'and the countdown is gone from the screen, not just hidden');
    assert.equal(await out.ev(`document.body.innerText.trim()`), '', 'nothing of the talk is left on the screen');
    assert.match(await ctl.ev(`document.querySelector('button[data-a=blackout]').textContent`), /on/i, 'the button says the blackout is on');
    await sleep(2000);
    await ctl.ev(`document.querySelector('button[data-a=blackout]').click()`);
    await sleep(1200);
    const after = await out.ev(`document.querySelector('#big')?.textContent || ''`);
    assert.match(after, /^0[45]:\d\d$/, `the countdown is back, got ${after}`);
    assert.notEqual(after, before, 'and it kept running while the screen was black');
    out.close(); ctl.close();
  } finally { br.kill(); srv.kill(); }
});

test('the screens line lists the other screens, never the one you are looking at', { skip, timeout: 60000 }, async () => {
  const sp = 3600 + Math.floor(Math.random() * 200), cp = sp + 400;
  const srv = spawn('node', ['server.js'], { env: { ...process.env, PORT: sp, DATA_FILE: `/tmp/e2e-scr-${sp}.json` } });
  await once(srv.stdout, 'data');
  const br = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${cp}`, `--user-data-dir=/tmp/e2e-scr-${cp}`, 'about:blank'], { stdio: 'ignore' });
  try {
    for (let i = 0; i < 50; i++) { try { await fetch(`http://localhost:${cp}/json/version`); break; } catch { await sleep(200); } }
    const { id, key } = await (await fetch(`http://localhost:${sp}/api/rooms`, { method: 'POST', body: '{}' })).json();
    const { operatorKey } = (await (await fetch(`http://localhost:${sp}/api/v1/rooms/${id}`, { headers: { authorization: `Bearer ${key}` } })).json()).room;
    const txt = p => p.ev(`document.querySelector('.screens')?.textContent || ''`);
    // The control panel lists the open screens one by one, so it can name them and close them.
    const conns = p => p.ev(`[...document.querySelectorAll('.conn .cname')].map(x => x.textContent.trim())`);
    const ctl = await page(cp, `http://localhost:${sp}/r/${id}/control?key=${key}`);
    const op = await page(cp, `http://localhost:${sp}/r/${id}/operator?key=${operatorKey}`);
    await sleep(1800);
    assert.ok(!(await conns(ctl)).some(c => /control/i.test(c)), 'the control panel does not list itself');
    assert.equal((await conns(ctl)).length, 1, 'the control panel sees the operator screen');
    assert.match((await conns(ctl))[0], /operator/i, 'and says what it is');
    assert.doesNotMatch(await txt(op), /operator/, 'the operator screen does not list itself');
    assert.equal(await txt(op), 'No other screen is open right now', 'and it can say that nothing else is open');
    const out = await page(cp, `http://localhost:${sp}/r/${id}/output`);
    await sleep(1800);
    assert.match(await txt(op), /^Screens connected: stage$/, `the operator sees the stage and nothing else, got ${await txt(op)}`);
    assert.equal((await conns(ctl)).length, 2, 'the control panel sees the stage too');
    assert.ok((await conns(ctl)).some(c => /stage/i.test(c)), `including the stage screen, got ${JSON.stringify(await conns(ctl))}`);
    out.close(); op.close(); ctl.close();
  } finally { br.kill(); srv.kill(); }
});

test('control page drives output page in a real browser', { skip, timeout: 60000 }, async () => {
  const sp = 3300 + Math.floor(Math.random() * 300), cp = sp + 400;
  const srv = spawn('node', ['server.js'], { env: { ...process.env, PORT: sp, DATA_FILE: `/tmp/e2e-${sp}.json` } });
  await once(srv.stdout, 'data');
  const br = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${cp}`, `--user-data-dir=/tmp/e2e-chrome-${cp}`, 'about:blank'], { stdio: 'ignore' });
  try {
    for (let i = 0; i < 50; i++) { try { await fetch(`http://localhost:${cp}/json/version`); break; } catch { await sleep(200); } }
    const { id, key } = await (await fetch(`http://localhost:${sp}/api/rooms`, { method: 'POST', body: '{}' })).json();
    const ctl = await page(cp, `http://localhost:${sp}/r/${id}/control?key=${key}`);
    const out = await page(cp, `http://localhost:${sp}/r/${id}/output`);
    await sleep(1500);
    assert.equal(await out.ev(`document.querySelector('#big')?.textContent`), '--:--', 'idle output before start');
    await ctl.ev(`document.querySelector('button[data-a=start]').click()`);
    await sleep(1500);
    const running = await out.ev(`document.querySelector('#big').textContent`);
    assert.match(running, /^0[45]:\d\d$/, `output counts down after Start, got ${running}`);
    await ctl.ev(`document.querySelector('#mt').value='Wrap up'; document.querySelector('button[data-a=show]').click()`);
    await sleep(1000);
    assert.equal(await out.ev(`document.querySelector('.msg')?.textContent`), 'Wrap up');
    await ctl.ev(`document.querySelector('button[data-a=hide]').click()`);
    await sleep(1000);
    assert.equal(await out.ev(`document.querySelector('.msg') === null`), true);
    await ctl.ev(`document.querySelector('button[data-a=next]').click()`);
    await sleep(1000);
    assert.equal(await out.ev(`document.querySelector('#ttl').textContent`), 'Keynote · Speaker');
    // keyboard shortcuts: Space pauses, then resumes
    const press = k => ctl.ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(k)},bubbles:true}))`);
    await press(' '); await sleep(800);
    const p1 = await out.ev(`document.querySelector('#big').textContent`); await sleep(1500);
    assert.equal(await out.ev(`document.querySelector('#big').textContent`), p1, 'paused via Space');
    await press('ArrowUp'); await sleep(800);
    assert.notEqual(await out.ev(`document.querySelector('#big').textContent`), p1, '+1 min via ArrowUp');
    ctl.close(); out.close();
  } finally { br.kill(); srv.kill(); }
});

test('a room that is gone tells the truth instead of blaming the link', { skip, timeout: 60000 }, async () => {
  const sp = 3700 + Math.floor(Math.random() * 100), cp = sp + 400;
  const srv = spawn('node', ['server.js'], { env: { ...process.env, PORT: sp, DATA_FILE: `/tmp/e2e-gone-${sp}.json` } });
  await once(srv.stdout, 'data');
  const br = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${cp}`, `--user-data-dir=/tmp/e2e-gone-${cp}`, 'about:blank'], { stdio: 'ignore' });
  try {
    for (let i = 0; i < 50; i++) { try { await fetch(`http://localhost:${cp}/json/version`); break; } catch { await sleep(200); } }
    const { id, key } = await (await fetch(`http://localhost:${sp}/api/rooms`, { method: 'POST', body: '{}' })).json();
    const stage = await page(cp, `http://localhost:${sp}/r/lostroom1/output?key=abc123`);
    const mod = await page(cp, `http://localhost:${sp}/r/lostroom1/moderate?key=abc123`);
    const nokey = await page(cp, `http://localhost:${sp}/r/lostroom1/control`);
    const badkey = await page(cp, `http://localhost:${sp}/r/${id}/control?key=notakey`);
    const alive = await page(cp, `http://localhost:${sp}/r/${id}/control?key=${key}`);
    await sleep(2500);
    const stageText = await stage.ev(`document.body.innerText`);
    assert.match(stageText, /This room no longer exists/, `the stage screen says the room is gone, got: ${stageText}`);
    assert.doesNotMatch(stageText, /not a control link/, 'and does not blame the link');
    assert.match(stageText, /Create a new room/, 'and offers the way out');
    const modText = await mod.ev(`document.body.innerText`);
    assert.match(modText, /The room you were moderating is gone/, `the moderator gets their own version, got: ${modText}`);
    assert.match(modText, /Ask the organizer for a new moderator link/, 'with the way to recover');
    const nokeyText = await nokey.ev(`document.body.innerText`);
    assert.match(nokeyText, /not a control link/, 'a link with no key keeps the old message');
    const badText = await badkey.ev(`document.body.innerText`);
    assert.match(badText, /This key is not one of this room's keys/, `a wrong key on a live room says that, got: ${badText}`);
    assert.match(await alive.ev(`document.body.innerText`), /Event name|Share|control/i, 'a live room with its own key still opens');
    stage.close(); mod.close(); nokey.close(); badkey.close(); alive.close();
  } finally { br.kill(); srv.kill(); }
});

test('the stage screen says when the feed is gone, freezes the clock, and comes back by itself', { skip, timeout: 120000 }, async () => {
  const sp = 3500 + Math.floor(Math.random() * 90), cp = sp + 400, file = `/tmp/e2e-link-${sp}.json`;
  const env = { ...process.env, PORT: String(sp), DATA_FILE: file };
  let srv = spawn('node', ['server.js'], { env });
  await once(srv.stdout, 'data');
  const br = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${cp}`, `--user-data-dir=/tmp/e2e-link-${cp}`, 'about:blank'], { stdio: 'ignore' });
  try {
    for (let i = 0; i < 50; i++) { try { await fetch(`http://localhost:${cp}/json/version`); break; } catch { await sleep(200); } }
    const { id, key } = await (await fetch(`http://localhost:${sp}/api/rooms`, { method: 'POST', body: JSON.stringify({ timers: [{ title: 'Charla', duration: 1200 }] }) })).json();
    const st = (await (await fetch(`http://localhost:${sp}/api/v1/rooms/${id}`, { headers: { authorization: `Bearer ${key}` } })).json()).room;
    await fetch(`http://localhost:${sp}/api/v1/rooms/${id}/actions`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: '{"type":"start"}' });
    const out = await page(cp, `http://localhost:${sp}/r/${id}/output`);
    const op = await page(cp, `http://localhost:${sp}/r/${id}/operator?key=${st.operatorKey}`);
    const mod = await page(cp, `http://localhost:${sp}/r/${id}/moderate?key=${st.moderatorKey}`);
    await sleep(2000);
    // connected
    assert.equal(await out.ev(`document.body.dataset.link`), 'live', 'the screen knows it is connected');
    assert.equal(await out.ev(`document.querySelector('#linkbar') === null`), true, 'and says nothing about the link');
    const a = await out.ev(`document.querySelector('#big').textContent`); await sleep(1600);
    const b = await out.ev(`document.querySelector('#big').textContent`);
    assert.notEqual(a, b, 'the clock runs while connected');
    // the server goes away: the three screens must say so
    srv.kill('SIGTERM');
    await sleep(6000);
    const outState = await out.ev(`document.body.dataset.link`);
    assert.ok(['lost', 'closed'].includes(outState), `after the drop the screen is not live, got ${outState}`);
    const bar = await out.ev(`document.querySelector('#linkbar')?.textContent || ''`);
    assert.match(bar, /No connection/, `the stage screen says the connection is gone, got "${bar}"`);
    // and it says it at a size that reads from the back of the room, not only in the thin bar
    const bigLine = await out.ev(`document.querySelector('#linkbig')?.textContent || ''`);
    assert.match(bigLine, /No connection/, `the stage screen says it in stage-size text, got "${bigLine}"`);
    const sizes = await out.ev(`(() => { const a = getComputedStyle(document.querySelector('#linkbig')).fontSize;
      const t = document.querySelector('#ttl'); return [parseFloat(a), t ? parseFloat(getComputedStyle(t).fontSize) : 0]; })()`);
    assert.ok(sizes[0] > sizes[1], `the stage-size state is larger than the talk title, got ${JSON.stringify(sizes)}`);
    assert.equal(await out.ev(`!!document.querySelector('#linkbar')`), true, 'the operator screen says it too');
    assert.equal(await op.ev(`!!document.querySelector('#linkbar')`), true, 'operator screen');
    assert.equal(await mod.ev(`!!document.querySelector('#linkbar')`), true, 'moderator screen');
    // the clock is frozen, not counting down on the browser's own clock
    const c1 = await out.ev(`document.querySelector('#big').textContent`); await sleep(2000);
    const c2 = await out.ev(`document.querySelector('#big').textContent`);
    assert.equal(c1, c2, `the clock stops when the feed is gone, got ${c1} then ${c2}`);
    // the server comes back with the same data: the screen recovers and resyncs
    srv = spawn('node', ['server.js'], { env });
    await once(srv.stdout, 'data');
    let back = null;
    for (let i = 0; i < 30; i++) { await sleep(500); if (await out.ev(`document.body.dataset.link`) === 'live') { back = i; break; } }
    assert.ok(back !== null, 'the screen reconnects on its own');
    assert.equal(await out.ev(`document.querySelector('#linkbar') === null`), true, 'and the warning goes away');
    assert.equal(await out.ev(`document.querySelector('#linkbig')?.textContent || ''`), '', 'including the stage-size line');
    const d = await out.ev(`document.querySelector('#big').textContent`);
    assert.notEqual(d, c2, `the clock resyncs with the server instead of staying where it froze, got ${d}`);
    await sleep(1600);
    assert.notEqual(await out.ev(`document.querySelector('#big').textContent`), d, 'and it runs again');
    out.close(); op.close(); mod.close();
  } finally { br.kill(); srv.kill(); }
});

test('a screen left open when the room is lost ends up saying the room is gone', { skip, timeout: 120000 }, async () => {
  const sp = 3600 + Math.floor(Math.random() * 90), cp = sp + 400, file = `/tmp/e2e-gone2-${sp}.json`;
  const env = { ...process.env, PORT: String(sp), DATA_FILE: file };
  let srv = spawn('node', ['server.js'], { env });
  await once(srv.stdout, 'data');
  const br = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${cp}`, `--user-data-dir=/tmp/e2e-gone2-${cp}`, 'about:blank'], { stdio: 'ignore' });
  try {
    for (let i = 0; i < 50; i++) { try { await fetch(`http://localhost:${cp}/json/version`); break; } catch { await sleep(200); } }
    const { id, key } = await (await fetch(`http://localhost:${sp}/api/rooms`, { method: 'POST', body: '{}' })).json();
    await fetch(`http://localhost:${sp}/api/v1/rooms/${id}/actions`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: '{"type":"start"}' });
    const out = await page(cp, `http://localhost:${sp}/r/${id}/output`);
    await sleep(2000);
    assert.equal(await out.ev(`document.body.dataset.link`), 'live');
    // the demo sleeps: the process dies and comes back with nothing in memory
    srv.kill('SIGTERM');
    await sleep(4000);
    fs.rmSync(file, { force: true });
    srv = spawn('node', ['server.js'], { env });
    await once(srv.stdout, 'data');
    let text = '';
    for (let i = 0; i < 40; i++) { await sleep(500); text = await out.ev(`document.body.innerText`); if (/no longer exists/i.test(text)) break; }
    assert.match(text, /This room no longer exists/, `the screen left open ends up saying the room is gone, got: ${text.slice(0, 160)}`);
    out.close();
  } finally { br.kill(); srv.kill(); }
});

test('a rundown pasted from a spreadsheet becomes the talk list', { skip, timeout: 60000 }, async () => {
  const sp = 4800 + Math.floor(Math.random() * 90), cp = sp + 400;
  const srv = spawn('node', ['server.js'], { env: { ...process.env, PORT: sp, DATA_FILE: `/tmp/e2e-imp-${sp}.json` } });
  await once(srv.stdout, 'data');
  const br = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${cp}`, `--user-data-dir=/tmp/e2e-imp-${cp}`, 'about:blank'], { stdio: 'ignore' });
  try {
    for (let i = 0; i < 50; i++) { try { await fetch(`http://localhost:${cp}/json/version`); break; } catch { await sleep(200); } }
    const { id, key } = await (await fetch(`http://localhost:${sp}/api/rooms`, { method: 'POST', body: '{}' })).json();
    const ctl = await page(cp, `http://localhost:${sp}/r/${id}/control?key=${key}`);
    await sleep(1500);
    const sheet = ['Hora\tDuración\tCharla\tOrador', '09:30\t10 min\tApertura\tAna Gómez', 'Day 2\t\t\t', '10:00\t45 min\tPanel\tVarios'].join('\n');
    await ctl.ev(`document.querySelector('details[data-k=imp]').open = true;
      const t = document.querySelector('#impText'); t.value = ${JSON.stringify(sheet)}; t.dispatchEvent(new Event('input'));
      document.querySelector('[data-a=impread]').click();`);
    await sleep(700);
    assert.equal(await ctl.ev(`document.querySelectorAll('.impt tbody tr').length`), 2, 'the preview lists the two talks it read');
    assert.match(await ctl.ev(`document.querySelector('#impPrev .hint').textContent`), /Charla/, 'and says which column it read as the title');
    assert.match(await ctl.ev(`document.querySelector('[data-a=impadd]').textContent`), /2 talks/, 'and how many it will add');
    await ctl.ev(`document.querySelector('[data-a=impadd]').click()`);
    await sleep(900);
    assert.equal(await ctl.ev(`[...document.querySelectorAll('.trow:not(.hrow) input[data-f=title]')].map(i => i.value).join('|')`),
      'Opening|Keynote|Apertura|Panel', 'the talks land at the end of the rundown');
    assert.equal(await ctl.ev(`[...document.querySelectorAll('.trow:not(.hrow) input[data-f=duration]')].map(i => i.value).join('|')`),
      '5:00|20:00|10:00|45:00', 'with the times the sheet gave');
    ctl.close();
  } finally { br.kill(); srv.kill(); }
});

test('every output link can be opened on a phone with a QR code', { skip, timeout: 60000 }, async () => {
  const sp = 5100 + Math.floor(Math.random() * 90), cp = sp + 400;
  const srv = spawn('node', ['server.js'], { env: { ...process.env, PORT: sp, DATA_FILE: `/tmp/e2e-qr-${sp}.json` } });
  await once(srv.stdout, 'data');
  const br = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${cp}`, `--user-data-dir=/tmp/e2e-qr-${cp}`, 'about:blank'], { stdio: 'ignore' });
  try {
    for (let i = 0; i < 50; i++) { try { await fetch(`http://localhost:${cp}/json/version`); break; } catch { await sleep(200); } }
    const { id, key } = await (await fetch(`http://localhost:${sp}/api/rooms`, { method: 'POST', body: '{}' })).json();
    const ctl = await page(cp, `http://localhost:${sp}/r/${id}/control?key=${key}`);
    await sleep(1500);
    const buttons = await ctl.ev(`document.querySelectorAll('[data-qr]').length`);
    assert.ok(buttons >= 5, `every output link has a QR button, got ${buttons}`);
    await ctl.ev(`document.querySelector('[data-qr]').click()`);
    await sleep(2500);
    assert.equal(await ctl.ev(`!!document.querySelector('.qrp svg')`), true, 'the panel draws the code');
    const encoded = await ctl.ev(`document.querySelector('[data-qr]').dataset.qr`);
    assert.match(encoded, new RegExp(`/r/${id}/output$`), `the code holds that row's link, got ${encoded}`);
    assert.ok(await ctl.ev(`document.querySelector('.qrp svg').getBoundingClientRect().width > 100`), 'and it is big enough to scan');
    await ctl.ev(`document.querySelector('[data-qr]').click()`);
    await sleep(400);
    assert.equal(await ctl.ev(`document.querySelector('.qrp').hidden`), true, 'pressing it again puts it away');
    ctl.close();
  } finally { br.kill(); srv.kill(); }
});

// Main asked for this one measured, not asserted, and in the shape that actually breaks: two tabs of the SAME
// browser, same profile, same storage. That is where a device id kept in localStorage is shared and two screens
// become one. The test first proves the two tabs really do share storage, then that they are still two screens,
// and that a name stays with the screen it was given to.
test('two tabs of the same browser are two screens, and a name stays with its own screen', { skip, timeout: 90000 }, async () => {
  const sp = 5300 + Math.floor(Math.random() * 90), cp = sp + 400;
  const srv = spawn('node', ['server.js'], { env: { ...process.env, PORT: sp, DATA_FILE: `/tmp/e2e-ident-${sp}.json` } });
  await once(srv.stdout, 'data');
  const br = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${cp}`, `--user-data-dir=/tmp/e2e-ident-${cp}`, 'about:blank'], { stdio: 'ignore' });
  try {
    for (let i = 0; i < 50; i++) { try { await fetch(`http://localhost:${cp}/json/version`); break; } catch { await sleep(200); } }
    const { id, key } = await (await fetch(`http://localhost:${sp}/api/rooms`, { method: 'POST', body: '{}' })).json();
    // one browser, two tabs: /json/new opens a tab in the same profile and the same browser context
    const a = await page(cp, `http://localhost:${sp}/r/${id}/output`);
    const c = await page(cp, `http://localhost:${sp}/r/${id}/output`);
    const ctl = await page(cp, `http://localhost:${sp}/r/${id}/control?key=${key}`);
    await sleep(3000);

    // the premise of the test: the two screens share one profile, so localStorage written in one is read by the other
    await a.ev(`localStorage.setItem('td.shared', 'yes')`);
    assert.equal(await c.ev(`localStorage.getItem('td.shared')`), 'yes', 'the two tabs share storage, so a device id kept there would be shared too');
    assert.equal(await c.ev(`JSON.stringify(Object.keys(localStorage))`), await a.ev(`JSON.stringify(Object.keys(localStorage))`), 'same storage keys on both tabs');

    assert.equal(await a.ev(`document.body.dataset.link`), 'live', 'the first screen is connected');
    assert.equal(await c.ev(`document.body.dataset.link`), 'live', 'the second screen is connected');
    const conns = () => ctl.ev(`[...document.querySelectorAll('.conn')].map(r => ({ name: r.querySelector('.cname b')?.textContent || '', did: r.querySelector('[data-cname]')?.dataset.cname || '', id: r.querySelector('[data-cclose]')?.dataset.cclose || '' }))`);
    let list = await conns();
    assert.equal(list.length, 2, `two screens open, got ${JSON.stringify(list)}`);
    assert.notEqual(list[0].did, list[1].did, 'each tab has its own device id: sharing one would make them the same screen');
    assert.notEqual(list[0].id, list[1].id, 'and its own connection');

    // name one: the other must stay unnamed, or the two tabs are the same identity
    await ctl.ev(`window.prompt = () => 'Stage left'; document.querySelectorAll('[data-cname]')[0].click()`);
    await sleep(1500);
    list = await conns();
    assert.equal(list.filter(x => x.name === 'Stage left').length, 1, `the name went to one screen only, got ${JSON.stringify(list)}`);
    assert.ok(list.some(x => x.name !== 'Stage left' && /stage/i.test(x.name)), `the other screen kept its own name, got ${JSON.stringify(list)}`);

    // the named tab reloads: same screen, same name, and still two screens
    await a.ev(`location.reload()`);
    await sleep(4000);
    list = await conns();
    assert.equal(list.length, 2, `still two screens after the reload, got ${JSON.stringify(list)}`);
    assert.equal(list.filter(x => x.name === 'Stage left').length, 1, 'the name survived the reload, on the same screen');
    a.close(); c.close(); ctl.close();
  } finally { br.kill(); srv.kill(); }
});
