import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';

// "Is the stage screen open?" is a question the operator asks before the show starts, and the honest
// answer comes from the live connections, not from whether somebody has the link. This opens real
// streams and checks the count goes up and back down.
test('the control panel sees which screens are open, live', async () => {
  const port = 4700 + Math.floor(Math.random() * 90), B = `http://localhost:${port}`, file = `/tmp/screens-${port}.json`;
  for (const f of [file, file + '.secret']) fs.rmSync(f, { force: true });
  const p = spawn('node', ['server.js'], { env: { ...process.env, PORT: port, DATA_FILE: file } }); await once(p.stdout, 'data');
  const streams = [];
  const sse = async url => {
    const ctl = new AbortController(); const r = await fetch(url, { signal: ctl.signal });
    assert.equal(r.status, 200, 'stream opens: ' + url);
    const reader = r.body.getReader(); await reader.read(); // wait for the first frame, so the server has the client
    const s = { close: () => ctl.abort() }; streams.push(s); return s;
  };
  try {
    const { id, key: CTL } = await (await fetch(`${B}/api/rooms`, { method: 'POST', body: JSON.stringify({ timers: [{ title: 'Apertura', duration: 300 }] }) })).json();
    const { operatorKey: OP, readKey: READ } = (await (await fetch(`${B}/api/v1/rooms/${id}`, { headers: { authorization: `Bearer ${CTL}` } })).json()).room;
    const state = async (view = 'control', k = CTL) => (await (await fetch(`${B}/api/v1/rooms/${id}?view=${view}&key=${k}`)).json()).room;
    const zero = { control: 0, operator: 0, stage: 0, agenda: 0, questions: 0, moderator: 0 };
    assert.deepEqual((await state()).screens, zero, 'nothing connected yet');

    const ctl = await sse(`${B}/api/rooms/${id}/events?key=${CTL}&view=control`);
    assert.deepEqual((await state()).screens, { ...zero, control: 1 }, 'the panel counts itself');

    const stage = await sse(`${B}/api/rooms/${id}/events?key=${READ}&view=output`);
    const agenda = await sse(`${B}/api/rooms/${id}/events?key=${READ}&view=agenda`);
    const op = await sse(`${B}/api/rooms/${id}/events?key=${OP}`);
    const asked = await sse(`${B}/api/rooms/${id}/events?key=${READ}&view=ask`);
    assert.deepEqual((await state()).screens, { control: 1, operator: 1, stage: 1, agenda: 1, questions: 1, moderator: 0 },
      'each open screen is counted under its own name');
    assert.deepEqual((await state('operator', OP)).screens, (await state()).screens, 'the operator screen sees the same count');

    // the panel hears about it without asking: a frame arrives when a screen opens or closes
    const frames = [];
    const reader = (await fetch(`${B}/api/rooms/${id}/events?key=${CTL}&view=control`, { signal: AbortSignal.timeout(1500) })).body.getReader();
    const dec = new TextDecoder();
    stage.close();
    try { for (;;) { const { value, done } = await reader.read(); if (done) break; frames.push(dec.decode(value)); } } catch {}
    assert.ok(frames.some(f => f.includes('"stage":0')), 'a frame with the new count reaches the panel when a screen closes');

    agenda.close(); op.close(); asked.close();
    const gone = async () => { const s = (await state()).screens; return s.stage === 0 && s.agenda === 0 && s.questions === 0 && s.operator === 0 ? s : null; };
    for (let i = 0; i < 40 && !(await gone()); i++) await new Promise(r => setTimeout(r, 50));
    assert.deepEqual(await gone(), { ...zero, control: 1 }, 'a closed screen stops being counted');

    // every frame keeps the count, not only the first one: the operator screen is fed by the stream too
    const parse = chunk => { const line = new TextDecoder().decode(chunk).split('\n').find(l => l.startsWith('data: ')); return line ? JSON.parse(line.slice(6)) : null; };
    const frame = async url => { const c = new AbortController(); const r = await fetch(url, { signal: c.signal }); const { value } = await r.body.getReader().read(); c.abort(); return parse(value); };
    // the frame sent at connect goes out before the server counts the client, so take a later one
    const opCtl = new AbortController();
    const opReader = (await fetch(`${B}/api/rooms/${id}/events?key=${OP}&view=operator`, { signal: opCtl.signal })).body.getReader();
    await opReader.read(); // the frame sent at connect, before the server counts this client
    const actRes = await fetch(`${B}/api/v1/rooms/${id}/actions`, { method: 'POST', headers: { authorization: `Bearer ${CTL}` }, body: JSON.stringify({ type: 'start' }) });
    assert.equal(actRes.status, 200, 'the action that pushes a frame');
    const nextFrame = async (reader, ms = 4000) => {
      const deadline = Date.now() + ms;
      while (Date.now() < deadline) {
        const got = await Promise.race([reader.read(), new Promise(r => setTimeout(() => r({ timeout: true }), ms))]);
        if (got.timeout) break;
        const d = parse(got.value); if (d?.room) return d;
      }
      return null;
    };
    const opFrame = await nextFrame(opReader); opCtl.abort();
    assert.ok(opFrame, 'the operator stream sends a frame after an action');
    assert.ok(opFrame.room.screens, 'the operator frame carries the count, not only the first snapshot');
    assert.deepEqual(Object.keys(opFrame.room.screens).sort(), ['agenda', 'control', 'moderator', 'operator', 'questions', 'stage'], 'the operator screen keeps the count on every frame');
    assert.ok(opFrame.room.screens.operator >= 1, 'and it counts the connection reading it');
    assert.ok(!('screens' in (await frame(`${B}/api/rooms/${id}/events?key=${READ}&view=full`)).room), 'a raw reader is not told who else is watching');

    // and the audience screens never get told who else is watching
    for (const [v, k] of [['output', READ], ['agenda', READ], ['ask', READ], ['full', READ], ['moderator', CTL]]) {
      assert.ok(!('screens' in (await state(v, k))), `the ${v} state must not carry the count`);
    }
    ctl.close();
  } finally { for (const s of streams) s.close(); p.kill(); }
});

test('the agenda carries a printable sheet, and ?print=1 leaves only the sheet', async () => {
  const app = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  const i18n = fs.readFileSync(new URL('../public/i18n.js', import.meta.url), 'utf8');
  assert.match(app, /data-a="print"/, 'the agenda has a print button');
  assert.match(app, /qs\.get\('print'\) === '1'/, 'and ?print=1 is what prepares the sheet');
  assert.match(app, /document\.body\.classList\.remove\('print'\)/, 'leaving the agenda must not leave the print look behind');
  assert.match(css, /@media print/, 'there is a print stylesheet');
  for (const sel of ['.top', 'button', '.hint', 'details']) assert.ok(new RegExp(`@media print[\\s\\S]*${sel.replace('.', '\\.')}[^{]*\\{[^}]*display: none`).test(css), 'the print sheet hides ' + sel);
  assert.match(css, /\.agenda li \{[^}]*break-inside: avoid/, 'a talk is not split across two pages');
  assert.match(css, /\.agenda li\.day \{[^}]*break-before: page/, 'a new day starts a new page');
  assert.match(css, /body\.print/, 'and the same look is available on screen');
  assert.match(i18n, /printBtn: 'Print'/, 'the button is translated');
  assert.match(i18n, /printBtn: 'Imprimir'/);
});

test('the operator screen is usable from a phone, and the watched screens stay awake', () => {
  const css = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  const app = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const phone = css.slice(css.indexOf('@media (max-width:520px)'));
  assert.ok(phone.length > 200, 'there is a phone layout for the operator screen');
  // a target you can hit with a thumb, not a mouse
  for (const sel of ['.opbtns button', '.opbtns.small button', '.op .agenda li button', 'main.op .readout .ou']) {
    const rule = new RegExp(`${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^{]*\\{[^}]*min-height: (\\d+)px`).exec(phone);
    assert.ok(rule, 'the phone layout sizes ' + sel);
    assert.ok(Number(rule[1]) >= 44, `${sel} must be at least 44px tall on a phone, got ${rule[1]}`);
  }
  assert.match(phone, /flex-wrap: wrap/, 'the rows of buttons wrap instead of squeezing');
  assert.match(phone, /env\(safe-area-inset-bottom\)/, 'the bottom of the page keeps clear of the iPhone home bar');
  assert.match(phone, /touch-action: manipulation/, 'a tap does not wait for a double-tap that will never come');
  // and a phone that locks mid-show is a phone the operator has to wake with one hand
  assert.match(app, /navigator\.wakeLock\.request\('screen'\)/, 'the operator and stage screens ask to stay awake');
  assert.match(app, /visibilitychange[\s\S]{0,160}keepAwake/, 'and ask again when the page comes back to the front');
  assert.match(app, /keepAwake\(\)/, 'the request is made when those screens are drawn');
});

test('the operator is alerted about a message, can turn it off, and is never asked for permission on load', () => {
  const app = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const i18n = fs.readFileSync(new URL('../public/i18n.js', import.meta.url), 'utf8');
  assert.match(app, /id="opAlert"/, 'the operator screen has a place for the alert');
  assert.match(app, /navigator\.vibrate\?\.\(/, 'and it buzzes');
  // never for something this browser sent itself: the message carries the id, and the alert checks it
  assert.match(app, /visible: true, by: dev/, 'a message says which browser sent it');
  assert.match(app, /m\.by === dev\) return/, 'and the alert skips its own');
  // the bell, kept per device, and the permission asked on that tap and nowhere else
  assert.match(app, /localStorage\.getItem\('td\.alerts'\)/, 'the switch is remembered on this device');
  const asks = app.match(/Notification\.requestPermission/g) || [];
  assert.ok(asks.length >= 1, 'the permission is asked somewhere');
  const bellHandler = app.slice(app.indexOf("if (k === 'alerts')"), app.indexOf("if (k === 'alerts')") + 900);
  assert.equal((bellHandler.match(/Notification\.requestPermission/g) || []).length, asks.length, 'and it is only ever asked from the bell, nowhere else');
  // alerts start on, so on a device that never answered the question the first tap must ask instead of going dark
  assert.match(bellHandler, /neverAsked[\s\S]{0,200}requestPermission/, 'a bell tapped on an iPhone asks, it does not switch itself off');
  assert.ok(!/load\(\)[\s\S]{0,200}requestPermission/.test(app), 'never while the page loads');
  assert.match(app, /typeof Notification[\s\S]{0,500}alertsNoOs/, 'an iPhone without the home-screen install is told the truth');
  assert.match(i18n, /alertMsg: 'Message to the stage'/); assert.match(i18n, /alertMsg: 'Mensaje al escenario'/);
});
