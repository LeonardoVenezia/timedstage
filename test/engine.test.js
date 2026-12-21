import test from 'node:test';
import assert from 'node:assert/strict';
import { newRoom, newTimer, apply, display, fmt, runInfo, plan, publicRoom, sheetId, sheetCsvUrl, fetchSheet, toSheet, toCsv, parseRundown, exportRoom, readBackup, clockIn, dayIn } from '../engine.js';
import { can } from '../roles.js';

const mk = () => { const r = newRoom('t'); apply(r, { type: 'addTimer', timer: { title: 'A', duration: 100 } }, 0); apply(r, { type: 'addTimer', timer: { title: 'B', duration: 50 } }, 0); return r; };

test('countdown runs and pauses', () => {
  const r = mk(); apply(r, { type: 'start' }, 1000);
  assert.equal(display(r, 11000).remainingMs, 90000);
  apply(r, { type: 'pause' }, 11000);
  assert.equal(display(r, 99999).remainingMs, 90000);
  apply(r, { type: 'start' }, 20000);
  assert.equal(display(r, 25000).remainingMs, 85000);
});
test('wrap-up phases and overtime', () => {
  const r = mk(); apply(r, { type: 'start' }, 0);
  assert.equal(display(r, 30000).phase, 'normal');
  assert.equal(display(r, 45000).phase, 'yellow');
  assert.equal(display(r, 90000).phase, 'red');
  const d = display(r, 101000); assert.equal(d.phase, 'overtime'); assert.equal(fmt(d.remainingMs), '-00:01');
});
test('next/prev and adjust', () => {
  const r = mk(); apply(r, { type: 'start' }, 0);
  apply(r, { type: 'next' }, 5000);
  assert.equal(display(r, 5000).timer.title, 'B');
  apply(r, { type: 'adjust', seconds: 60 }, 5000);
  assert.equal(display(r, 5000).remainingMs, 110000);
  apply(r, { type: 'prev' }, 6000);
  assert.equal(display(r, 6000).timer.title, 'A');
});
test('delete running timer resets run; bad action throws', () => {
  const r = mk(); apply(r, { type: 'start' }, 0);
  apply(r, { type: 'deleteTimer', id: r.run.timerId }, 1);
  assert.equal(r.run.timerId, null);
  assert.throws(() => apply(r, { type: 'nope' }));
});
test('message validation', () => {
  const r = mk(); apply(r, { type: 'message', text: 'hi', color: 'bogus', visible: true });
  assert.equal(r.message.color, 'white'); assert.equal(r.message.visible, true);
});

import { autoAdvance } from '../engine.js';
test('linked timer advances at exact end time, chaining', () => {
  const r = newRoom('t');
  apply(r, { type: 'addTimer', timer: { title: 'A', duration: 10, linked: true } }, 0);
  apply(r, { type: 'addTimer', timer: { title: 'B', duration: 5, linked: true } }, 0);
  apply(r, { type: 'addTimer', timer: { title: 'C', duration: 5 } }, 0);
  apply(r, { type: 'start' }, 1000);
  assert.equal(autoAdvance(r, 10999), false);
  assert.equal(autoAdvance(r, 17000), true); // A ended at 11000, B at 16000 -> C running
  assert.equal(display(r, 17000).timer.title, 'C');
  assert.equal(display(r, 17000).remainingMs, 4000);
  assert.equal(autoAdvance(r, 99000), false); // C not linked, stays
});

test('scheduled start fires at its time, once', () => {
  const r = newRoom('t');
  apply(r, { type: 'addTimer', timer: { title: 'A', duration: 10 } }, 0);
  apply(r, { type: 'schedule', id: r.timers[0].id, at: 5000 }, 0);
  assert.equal(autoAdvance(r, 4999), false);
  assert.equal(autoAdvance(r, 6000), true);
  assert.equal(display(r, 6000).remainingMs, 9000);
  assert.equal(r.schedule, null);
  assert.throws(() => apply(r, { type: 'schedule', id: 'zz', at: 1 }));
});

import { parseDuration } from '../engine.js';
test('parseDuration: mm:ss, h:mm:ss, plain minutes, invalid', () => {
  assert.equal(parseDuration('5:00'), 300);
  assert.equal(parseDuration('10:30'), 630);
  assert.equal(parseDuration('1:30:00'), 5400);
  assert.equal(parseDuration('15'), 900);
  assert.equal(parseDuration(' 0:45 '), 45);
  for (const bad of ['', 'abc', '5:7', '1:2:3:4', '-3']) assert.equal(parseDuration(bad), null, bad);
});

test('plan: clock times from the event start', () => {
  const r = newRoom(); r.timers.push(newTimer({ duration: 600 }), newTimer({ duration: 1800 }));
  assert.equal(plan(r).rows[0].start, null);
  apply(r, { type: 'setStart', time: '9:00' });
  const p = plan(r); assert.equal(r.startAt, '09:00');
  assert.deepEqual([p.rows[0].start, p.rows[0].end, p.rows[1].end, p.end, p.total], ['09:00', '09:10', '09:40', '09:40', 2400]);
  apply(r, { type: 'setStart', time: '23:50' }); assert.equal(plan(r).end, '00:30');
  assert.throws(() => apply(r, { type: 'setStart', time: '25:00' }));
  apply(r, { type: 'setStart', time: '' }); assert.equal(r.startAt, null);
});

import { parseCsv, parseLength } from '../engine.js';
test('csv: round trip with quotes, commas and header; bad time rejected', () => {
  const ts = [newTimer({ title: 'Say "hi", all', speaker: 'Ana, B', duration: 330, notes: 'wait for the video, then\ncall Ana' }), newTimer({ title: 'Long', duration: 3725 })];
  const back = parseCsv(toCsv(ts));
  assert.deepEqual(back, [{ title: 'Say "hi", all', speaker: 'Ana, B', duration: 330, notes: 'wait for the video, then\ncall Ana' }, { title: 'Long', speaker: '', duration: 3725, notes: '' }]);
  assert.deepEqual(parseCsv('Intro,,5\nQ&A,Bob,10:00\n'), [{ title: 'Intro', speaker: '', duration: 300, notes: '' }, { title: 'Q&A', speaker: 'Bob', duration: 600, notes: '' }]);
  assert.throws(() => parseCsv('a,b,nope'));
  const r = newRoom(); apply(r, { type: 'importTimers', timers: back }); assert.equal(r.timers.length, 2);
  assert.equal(r.timers[0].notes, 'wait for the video, then\ncall Ana', 'the notes come back with the talks');
  apply(r, { type: 'updateTimer', id: r.timers[1].id, notes: 'x'.repeat(600) });
  assert.equal(r.timers[1].notes.length, 500, 'notes are capped at 500 characters');
  assert.equal(newTimer({ title: 'H', heading: true, notes: 'nope' }).notes, '', 'a section heading has no notes');
});

test('headings are skipped by start/next/prev, linked advance and have zero duration', () => {
  const r = newRoom(); apply(r, { type: 'addHeading', title: 'Morning' });
  r.timers.push(newTimer({ title: 'A', duration: 60, linked: true }));
  apply(r, { type: 'addHeading', title: 'Afternoon' });
  r.timers.push(newTimer({ title: 'B', duration: 60 }));
  apply(r, { type: 'start' }, 1000); assert.equal(r.timers.find(t => t.id === r.run.timerId).title, 'A');
  apply(r, { type: 'next' }, 2000); assert.equal(r.timers.find(t => t.id === r.run.timerId).title, 'B');
  apply(r, { type: 'prev' }, 3000); assert.equal(r.timers.find(t => t.id === r.run.timerId).title, 'A');
  apply(r, { type: 'start', id: r.timers[0].id }, 3500); assert.equal(r.timers.find(t => t.id === r.run.timerId).title, 'A');
  Object.assign(r.run, { startedAt: 3000, elapsedBase: 0, running: true });
  assert.equal(autoAdvance(r, 3000 + 61000), true); assert.equal(r.timers.find(t => t.id === r.run.timerId).title, 'B');
  assert.equal(plan(Object.assign(r, { startAt: '10:00' })).total, 120);
});

test('blackout: the stage goes dark and the run is untouched', () => {
  const r = mk(); apply(r, { type: 'start' }, 0);
  const before = display(r, 20000);
  assert.deepEqual(r.blackout, { on: false, show: 'black' }, 'a new room is not in blackout');
  apply(r, { type: 'blackout' }, 20000);
  assert.equal(r.blackout.on, true, 'no `on` field toggles it');
  const after = display(r, 20000);
  assert.equal(after.remainingMs, before.remainingMs, 'the timer keeps running through a blackout');
  assert.equal(after.running, true);
  apply(r, { type: 'blackout', show: 'clock' }, 21000);
  assert.deepEqual(r.blackout, { on: true, show: 'clock' }, 'the stage can show the time of day instead of black');
  apply(r, { type: 'blackout', show: 'nonsense' }, 21000);
  assert.equal(r.blackout.show, 'clock', 'an unknown mode is ignored, not stored');
  apply(r, { type: 'blackout', on: false }, 22000);
  assert.deepEqual(r.blackout, { on: false, show: 'clock' }, 'explicit false always takes it out, and keeps the mode');
  assert.equal(display(r, 22000).remainingMs, 78000, 'and the clock is where it should be');
  assert.deepEqual(publicRoom(newRoom('x')).blackout, { on: false, show: 'black' }, 'a room saved before blackout existed still reports one');
});

test('a message for the room ends the blackout; hiding one does not touch it', () => {
  const r = mk(); apply(r, { type: 'start' }, 0);
  const bo = (on, show) => { apply(r, { type: 'blackout', on, show }); return r.blackout; };
  assert.equal(bo(true, 'clock').on, true);
  apply(r, { type: 'hideMessage' }, 1000);
  assert.equal(r.blackout.on, true, 'hiding a message leaves the blackout alone');
  apply(r, { type: 'message', text: '', visible: true }, 1000);
  assert.equal(r.blackout.on, true, 'an empty message is not something the room has to read');
  apply(r, { type: 'message', text: 'Volvemos en 5', visible: false }, 1000);
  assert.equal(r.blackout.on, true, 'a message nobody is showing does not end the blackout');
  apply(r, { type: 'message', text: 'Volvemos en 5', visible: true }, 1000);
  assert.deepEqual(r.blackout, { on: false, show: 'clock' }, 'a visible message ends the blackout and keeps what the stage shows');
  assert.equal(r.message.visible, true, 'and the message is up');
  apply(r, { type: 'blackout', on: true }, 2000);
  apply(r, { type: 'ask', text: 'Habra slides?', name: 'Ana' }, 2000);
  const q = r.questions.at(-1);
  apply(r, { type: 'questionStatus', id: q.id, status: 'shown' }, 2000);
  assert.equal(r.blackout.on, false, 'showing an audience question ends the blackout too');
  assert.equal(r.message.text, 'Habra slides?');
  apply(r, { type: 'blackout', on: true }, 3000);
  apply(r, { type: 'questionStatus', id: q.id, status: 'dismissed' }, 3000);
  assert.equal(r.blackout.on, true, 'dismissing a question does not touch the blackout');
});

test('whoever ends the blackout leaves a note saying what ended it', () => {
  const r = mk(); apply(r, { type: 'start' }, 0);
  assert.equal(r.blackoutNote, undefined, 'nothing to say before the first blackout');
  apply(r, { type: 'blackout', on: true }, 1000);
  apply(r, { type: 'blackout', on: false }, 2000);
  assert.deepEqual(r.blackoutNote, { at: 2000, by: 'button', text: '' }, 'the button says so');
  apply(r, { type: 'blackout', on: true }, 3000);
  assert.equal(r.blackoutNote, null, 'a fresh blackout clears the old note');
  apply(r, { type: 'message', text: 'Volvemos en 5', visible: true }, 4000);
  assert.deepEqual(r.blackoutNote, { at: 4000, by: 'message', text: 'Volvemos en 5' }, 'a message says so, with its text');
  apply(r, { type: 'blackout', on: true }, 5000);
  apply(r, { type: 'ask', text: 'Habra slides?', name: 'Ana' }, 5000);
  apply(r, { type: 'questionStatus', id: r.questions.at(-1).id, status: 'shown' }, 6000);
  assert.deepEqual(r.blackoutNote, { at: 6000, by: 'question', text: 'Habra slides?' }, 'a moderator question says so, with the question');
  apply(r, { type: 'message', text: 'Otra cosa', visible: true }, 7000);
  assert.deepEqual(r.blackoutNote, { at: 6000, by: 'question', text: 'Habra slides?' }, 'a message with no blackout running does not rewrite the note');
});

test('setStyle validates and is part of the public room', () => {
  const r = newRoom(); apply(r, { type: 'setStyle', theme: 'green', size: 30, font: 'mono', title: false });
  assert.deepEqual(r.style, { theme: 'green', size: 30, font: 'mono', title: false });
  for (const bad of [{ theme: 'pink' }, { size: 5 }, { size: 99 }, { font: 'comic' }]) assert.throws(() => apply(r, { type: 'setStyle', ...bad }));
});

test('runInfo: over/under, progress, time left and the delay fix', () => {
  const t0 = Date.UTC(2026, 11, 10, 12, 0, 0);
  const room = newRoom('Gala');
  room.timers.push(newTimer({ title: 'A', duration: 300 }), newTimer({ title: 'B', duration: 600 }));
  // nothing started yet: no over/under, nothing done, everything left
  let i = runInfo(room, t0);
  assert.equal(i.overMs, null); assert.equal(i.progress, 0); assert.equal(i.leftMs, 900000); assert.equal(i.endsAt, null); assert.equal(i.estimated, null);
  // started on time: the projection lands exactly on the planned end of the talk
  apply(room, { type: 'start' }, t0);
  i = runInfo(room, t0 + 60000);
  assert.ok(Math.abs(i.overMs) < 1000, 'on time, over/under is zero: ' + i.overMs);
  assert.ok(Math.abs(i.progress - 60000 / 900000) < 1e-9, 'a minute of fifteen is one fifteenth');
  assert.equal(i.leftMs, 840000);
  // without a planned start it tracks real deviations: a minute paused is a minute over
  const dev = newRoom('Dev'); dev.timers.push(newTimer({ title: 'A', duration: 300 }));
  apply(dev, { type: 'start' }, t0); apply(dev, { type: 'pause' }, t0 + 60000);
  const di = runInfo(dev, t0 + 120000);
  assert.ok(Math.abs(di.overMs - 60000) < 1000, 'a minute paused is a minute over: ' + di.overMs);
  // accepting the delay puts the over/under back to zero
  apply(dev, { type: 'fixDelay' }, t0 + 120000);
  assert.ok(Math.abs(runInfo(dev, t0 + 120000).overMs) < 1000, 'fixed');
  // with a planned start, the delay moves the plan and the estimated finish follows it
  const planned = newRoom('Planned'); planned.startAt = '09:00';
  planned.timers.push(newTimer({ title: 'A', duration: 300 }), newTimer({ title: 'B', duration: 600 }));
  const at = new Date(2026, 11, 10, 9, 10, 0).getTime(); // the talk starts ten minutes late
  apply(planned, { type: 'start' }, at);
  const pi = runInfo(planned, at);
  assert.equal(pi.endsAt, '09:15'); assert.equal(pi.estimated, '09:25');
  assert.ok(pi.overMs > 599000 && pi.overMs < 601000);
  apply(planned, { type: 'fixDelay' }, at);
  const after = runInfo(planned, at);
  assert.ok(Math.abs(after.overMs) < 1000);
  assert.equal(after.endsAt, '09:25', 'the plan moved with the accepted delay');
  assert.equal(after.estimated, '09:25');
  assert.equal(plan(planned).rows[0].start, '09:10', 'the agenda shows the accepted times too');
  // the operator can fix a delay; the read key cannot
  assert.equal(runInfo(newRoom(), t0).progress, 0);
});

test('a rundown from a spreadsheet is read by its header, whatever the column order', () => {
  const r = parseRundown('Start,Duration,Title,Speaker\n9:30,10:00,Apertura,Ana\n9:40,0:30,Cambio,,\n9:45,25:00,Charla,Luis');
  assert.equal(r.header, true);
  assert.deepEqual(r.rows, [
    { title: 'Apertura', speaker: 'Ana', notes: '', duration: 600, start: '09:30' },
    { title: 'Cambio', speaker: '', notes: '', duration: 30, start: '09:40' },
    { title: 'Charla', speaker: 'Luis', notes: '', duration: 1500, start: '09:45' },
  ]);
  assert.equal(r.eventStart, '09:30', 'and the first clock time is when the event starts');
  assert.deepEqual(r.labels, { start: 'Start', duration: 'Duration', title: 'Title', speaker: 'Speaker' });
});

test('a rundown pasted from a Spanish sheet is read by its header and keeps the notes', () => {
  const tsv = ['Título\tOrador\tDuración\tNotas', 'Apertura\tAna\t10 min\tMic 1', 'Day 2\t\t\t', 'Panel\tLuis\t1:00:00\t'].join('\n');
  const r = parseRundown(tsv);
  assert.equal(r.delimiter, '\t');
  assert.deepEqual(r.rows, [
    { title: 'Apertura', speaker: 'Ana', notes: 'Mic 1', duration: 600, start: null },
    { title: 'Panel', speaker: 'Luis', notes: '', duration: 3600, start: null },
  ]);
  assert.deepEqual(r.skipped.map(x => x.reason), ['separator'], 'a day separator is dropped, and said so');
});

test('a rundown with no header still reads the column order the export writes', () => {
  const r = parseRundown('Intro,,5\nQ&A,Bob,10:00');
  assert.equal(r.header, false);
  assert.deepEqual(r.rows.map(x => [x.title, x.speaker, x.duration]), [['Intro', '', 300], ['Q&A', 'Bob', 600]]);
  assert.equal(r.eventStart, null);
});

test('a rundown says why it dropped a line instead of failing', () => {
  const r = parseRundown('title,time\nSin tiempo,\n,5:00\nAlgo,10:00');
  assert.deepEqual(r.skipped.map(x => x.reason), ['no-time', 'no-title']);
  assert.deepEqual(r.rows, [{ title: 'Algo', speaker: '', notes: '', duration: 600, start: null }]);
  const cue = parseRundown('Cue\tCharla\tDuración\n1\tApertura\t10:00');
  assert.deepEqual(cue.rows, [{ title: 'Apertura', speaker: '', notes: '', duration: 600, start: null }], 'a cue column nobody mapped does not stop the import');
  assert.deepEqual(cue.skipped, [], 'and it is not reported as a lost line');
  const empty = parseRundown('   ');
  assert.equal(empty.ok, false);
  assert.equal(empty.reason, 'empty');
});

test('parseLength reads the ways a sheet writes ten minutes', () => {
  assert.equal(parseLength('10'), 600);
  assert.equal(parseLength('10:00'), 600);
  assert.equal(parseLength('10 min'), 600);
  assert.equal(parseLength('10m'), 600);
  assert.equal(parseLength('1:00:00'), 3600);
  assert.equal(parseLength('1h'), 3600);
  assert.equal(parseLength('0:30'), 30);
  assert.equal(parseLength(''), null);
  assert.equal(parseLength('hola'), null);
});

test('a rundown written with clock times gets its durations from the next start', () => {
  const r = parseRundown('Start\tTitle\tSpeaker\n09:30\tApertura\tAna\n09:40\tCharla\tLuis\n10:10\tCierre\tVarios');
  assert.deepEqual(r.rows.map(x => [x.start, x.duration]), [['09:30', 600], ['09:40', 1800]]);
  assert.equal(r.eventStart, '09:30', 'the first clock time is when the event starts');
  assert.deepEqual(r.skipped.map(x => x.reason), ['last-no-duration'], 'the last row has no next start, so it says so instead of guessing');
  // A sheet whose only time column holds clock times has no durations either.
  const pm = parseRundown('Time\tTalk\n2:00 PM\tLunch\n2:45 PM\tPanel');
  assert.deepEqual(pm.rows.map(x => [x.start, x.duration]), [['14:00', 2700]]);
  // A sheet with both a start and a duration keeps the durations it was given.
  const both = parseRundown('Hora,Duración,Charla\n09:30,25 min,Apertura\n09:55,5 min,Cierre');
  assert.deepEqual(both.rows.map(x => [x.start, x.duration]), [['09:30', 1500], ['09:55', 300]]);
});

test('a section can pin its own start: a lunch break, and day two of a congress', () => {
  const r = newRoom('Congreso'); r.startAt = '09:00'; r.startDate = '2026-12-22';
  const a = newTimer({ title: 'Apertura', duration: 3600 });
  const lunch = newTimer({ title: 'Almuerzo', heading: true, startAt: '13:00' });
  const b = newTimer({ title: 'Tarde', duration: 1800 });
  const d2 = newTimer({ title: 'Dia 2', heading: true, startAt: '09:00', date: '2026-12-23' });
  const c = newTimer({ title: 'Cierre', duration: 600 });
  r.timers = [a, lunch, b, d2, c];
  const p = plan(r);
  assert.equal(p.rows[0].start, '09:00', 'the first talk starts with the event');
  assert.equal(p.rows[1].start, '13:00', 'the section jumps the clock to lunch');
  assert.equal(p.rows[2].start, '13:00', 'and the afternoon is planned from there, not from the sum of durations');
  assert.equal(p.rows[2].end, '13:30');
  assert.equal(p.rows[3].date, '2026-12-23', 'day two carries its own date');
  assert.equal(p.rows[4].start, '09:00'); assert.equal(p.rows[4].date, '2026-12-23');
  assert.equal(p.end, '09:10'); assert.equal(p.endDate, '2026-12-23', 'and the event is seen to end on day two');
  assert.equal(p.days, 2, 'two days, not one long blur');
  assert.equal(p.total, 6000, 'a pinned section adds no time of its own');
  // a section without a start carries on from the talk before it
  const q = newRoom('Plain'); q.startAt = '10:00';
  q.timers = [newTimer({ title: 'A', duration: 600 }), newTimer({ title: 'Pausa', heading: true }), newTimer({ title: 'B', duration: 600 })];
  assert.equal(plan(q).rows[2].start, '10:10');
  // the action sets it, and clears it
  apply(r, { type: 'setSectionStart', id: lunch.id, time: '' });
  assert.equal(plan(r).rows[2].start, '10:00', 'cleared: the plan carries on from the first talk again');
  assert.throws(() => apply(r, { type: 'setSectionStart', id: a.id, time: '13:00' }), /no such section/);
  assert.throws(() => apply(r, { type: 'setSectionStart', id: lunch.id, time: '25:00' }), /bad time/);
  // the event date is part of the public room, and can be set and cleared
  assert.equal(publicRoom(r).startDate, '2026-12-22');
  apply(r, { type: 'setStart', date: '' }); assert.equal(publicRoom(r).startDate, null);
  assert.throws(() => apply(r, { type: 'setStart', date: '22/12/2026' }), /bad date/);
});

test('over/under follows the plan through a lunch break, not the sum of durations', () => {
  const r = newRoom('Gap'); r.startAt = '09:00';
  const a = newTimer({ title: 'A', duration: 3600 });
  const s = newTimer({ title: 'Almuerzo', heading: true, startAt: '13:00' });
  const b = newTimer({ title: 'B', duration: 1800 });
  r.timers = [a, s, b];
  const nine = new Date(2026, 11, 21, 9, 0, 0).getTime(), one = new Date(2026, 11, 21, 13, 0, 0).getTime();
  apply(r, { type: 'start' }, nine);
  apply(r, { type: 'next' }, one); // the crew comes back at one and starts B
  const i = runInfo(r, one);
  assert.ok(Math.abs(i.overMs) < 1000, 'B is on time at 13:00; adding the durations alone would call it two and a half hours early: ' + i.overMs);
});

test('chimes: the stage plays them by itself, and they are off until someone turns them on', () => {
  const r = newRoom('Chimes');
  assert.deepEqual(publicRoom(r).chimes, [], 'nothing is set up on a new room');
  apply(r, { type: 'setChimes', chimes: [{ at: 300, on: true }, { at: 60, on: false }, { at: 0, on: true }] });
  assert.deepEqual(publicRoom(r).chimes, [{ at: 300, on: true }, { at: 60, on: false }, { at: 0, on: true }], 'kept in order, and a chime can be there but off');
  // the same threshold twice is one chime, and they come back sorted from the latest
  apply(r, { type: 'setChimes', chimes: [{ at: 60, on: true }, { at: 300, on: true }, { at: 60, on: false }] });
  assert.deepEqual(publicRoom(r).chimes.map(c => c.at), [300, 60]);
  // turning them all off
  apply(r, { type: 'setChimes', chimes: [] }); assert.deepEqual(publicRoom(r).chimes, []);
  // and it will not take nonsense
  assert.throws(() => apply(r, { type: 'setChimes', chimes: [{ at: -1, on: true }] }), /bad chime time/);
  assert.throws(() => apply(r, { type: 'setChimes', chimes: [{ at: 4000, on: true }] }), /bad chime time/);
  assert.throws(() => apply(r, { type: 'setChimes', chimes: 'yes' }), /bad chimes/);
  // the operator key may run the show but not set them
  assert.equal(can('control', 'setChimes'), true); assert.equal(can('operator', 'setChimes'), false);
});

test('undo puts the rundown back after the edits that throw work away', () => {
  const r = newRoom('Undo'); r.startAt = '09:00';
  const a = newTimer({ title: 'Apertura', duration: 600 }), b = newTimer({ title: 'Charla', duration: 900 }), c = newTimer({ title: 'Cierre', duration: 300 });
  r.timers = [a, b, c];
  // deleting a talk
  apply(r, { type: 'deleteTimer', id: b.id });
  assert.equal(r.timers.length, 2);
  assert.deepEqual(publicRoom(r).undo, { label: 'del', title: 'Charla' }, 'the panel is told what it can put back');
  apply(r, { type: 'undo' });
  assert.deepEqual(r.timers.map(t => t.title), ['Apertura', 'Charla', 'Cierre'], 'back in its own place, not appended');
  assert.equal(r.timers[1].id, b.id, 'with the same id, so links to it still work');
  assert.equal(publicRoom(r).undo, null, 'and there is nothing left to undo');
  // moving a talk, and changing its duration
  apply(r, { type: 'move', id: c.id, dir: -1 });
  assert.deepEqual(r.timers.map(t => t.title), ['Apertura', 'Cierre', 'Charla']);
  apply(r, { type: 'undo' });
  assert.deepEqual(r.timers.map(t => t.title), ['Apertura', 'Charla', 'Cierre'], 'the order comes back');
  apply(r, { type: 'updateTimer', id: b.id, duration: 1200 });
  assert.equal(r.timers[1].duration, 1200);
  apply(r, { type: 'undo' });
  assert.equal(r.timers[1].duration, 900, 'and so does the duration');
  // a section that had a pinned start, cleared by mistake
  const s = newTimer({ title: 'Almuerzo', heading: true, startAt: '13:00' });
  r.timers.push(s);
  apply(r, { type: 'setSectionStart', id: s.id, time: '' });
  assert.equal(r.timers.find(t => t.id === s.id).startAt, undefined);
  apply(r, { type: 'undo' });
  assert.equal(r.timers.find(t => t.id === s.id).startAt, '13:00', 'the pinned start comes back');
  // undo is a stack: two deletes, two undos, newest first
  apply(r, { type: 'deleteTimer', id: a.id }); apply(r, { type: 'deleteTimer', id: c.id });
  assert.equal(r.timers.length, 2);
  apply(r, { type: 'undo' }); assert.deepEqual(r.timers.map(t => t.title), ['Charla', 'Cierre', 'Almuerzo'], 'the last delete came back first, and the one before it is still gone');
  apply(r, { type: 'undo' }); assert.deepEqual(r.timers.map(t => t.title), ['Apertura', 'Charla', 'Cierre', 'Almuerzo'], 'one step further back brings the other one too');
  // and it stops cleanly
  for (let i = 0; i < 20; i++) apply(r, { type: 'deleteTimer', id: r.timers[0]?.id || 'x' });
  assert.ok(r.undo.length <= 20, 'the stack is capped');
  // nothing to undo is an error, not a silent no-op
  while (r.undo.length) apply(r, { type: 'undo' });
  assert.throws(() => apply(r, { type: 'undo' }), /nothing to undo/);
  // the operator key runs the show but does not edit the rundown
  assert.equal(can('control', 'undo'), true); assert.equal(can('operator', 'undo'), false);
});

test('a rundown that lives in a Google Sheet: the link is read, and nothing else is ever fetched', async () => {
  const link = 'https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit#gid=123';
  assert.deepEqual(sheetId(link), { id: '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms', gid: '123' });
  assert.equal(sheetCsvUrl(link), 'https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/export?format=csv&gid=123');
  // a link with no gid, and the /u/0/ form Google puts in the address bar
  assert.equal(sheetCsvUrl('https://docs.google.com/spreadsheets/u/0/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit'),
    'https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/export?format=csv');
  // and the things that must never be fetched, because the server would be fetching them from inside
  for (const bad of ['http://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit',
    'https://localhost:3000/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms',
    'https://docs.google.com.evil.example/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms',
    'https://169.254.169.254/latest/meta-data', 'file:///etc/passwd', '', null, 'docs.google.com/spreadsheets/d/short']) {
    assert.equal(sheetCsvUrl(bad), null, 'refused: ' + bad);
    await assert.rejects(() => fetchSheet(bad, { fetchImpl: async () => { throw new Error('must not fetch'); } }), /bad sheet link/);
  }
  // a real fetch: the URL it asks for, the CSV it returns, and what a login wall looks like
  let asked = null;
  const ok = await fetchSheet(link, { fetchImpl: async (u) => { asked = u; return { ok: true, status: 200, text: async () => 'Hora,Charla\n09:00,Apertura' }; } });
  assert.equal(asked, sheetCsvUrl(link)); assert.match(ok, /Apertura/);
  // Google answers with a redirect to a signed googleusercontent address: that one is followed
  const hops = [];
  const follow = await fetchSheet(link, { fetchImpl: async (u) => { hops.push(new URL(u).hostname);
    return hops.length === 1
      ? { status: 307, ok: false, headers: { get: () => 'https://doc-08-4o-sheets.googleusercontent.com/export/x/1Bxi?format=csv' }, text: async () => '' }
      : { status: 200, ok: true, headers: { get: () => null }, text: async () => 'Hora,Charla\n09:00,Apertura' }; } });
  assert.match(follow, /Apertura/); assert.deepEqual(hops, ['docs.google.com', 'doc-08-4o-sheets.googleusercontent.com']);
  // but a redirect that leaves Google is refused, which is what keeps this from being a way to reach anything
  for (const off of ['http://127.0.0.1:3000/x', 'https://169.254.169.254/latest/meta-data', 'https://evil.example/x.csv', 'https://google.com.evil.example/x']) {
    await assert.rejects(() => fetchSheet(link, { fetchImpl: async () => ({ status: 302, ok: false, headers: { get: () => off }, text: async () => '' }) }), /shared as a link/, 'refused a redirect to ' + off);
  }
  const wall = { ok: false, status: 302, text: async () => '', headers: { get: () => null } };
  await assert.rejects(() => fetchSheet(link, { fetchImpl: async () => wall }), /shared as a link/, 'a redirect with no address is a login wall, not a rundown');
  const html = { ok: true, status: 200, text: async () => '<!doctype html><html>Sign in</html>' };
  await assert.rejects(() => fetchSheet(link, { fetchImpl: async () => html }), /shared as a link/, 'an HTML page is not a rundown');
  const big = { ok: true, status: 200, text: async () => 'x'.repeat(1000001) };
  await assert.rejects(() => fetchSheet(link, { fetchImpl: async () => big }), /too large/);
  const gone = { ok: false, status: 404, text: async () => '' };
  await assert.rejects(() => fetchSheet(link, { fetchImpl: async () => gone }), /no such sheet/);
});

test('the stage counts down to the event start, on by default, and only before it starts', () => {
  const r = newRoom('Congreso');
  assert.deepEqual(publicRoom(r).preShow, { on: true }, 'a new room counts down before the show');
  apply(r, { type: 'setPreShow', on: false }); assert.deepEqual(publicRoom(r).preShow, { on: false });
  apply(r, { type: 'setPreShow', on: true }); assert.deepEqual(publicRoom(r).preShow, { on: true });
  assert.throws(() => apply(r, { type: 'setPreShow' }), /bad preShow/);
  // what the countdown counts to: the first planned start, date included
  r.startAt = '09:00'; r.startDate = '2026-12-22'; r.timers = [newTimer({ title: 'Apertura', duration: 600 })];
  const first = plan(r).rows[0];
  assert.equal(first.date, '2026-12-22'); assert.equal(first.start, '09:00');
  assert.equal(first.atMs, new Date(2026, 11, 22, 9, 0, 0).getTime(), 'the countdown has an exact moment to reach');
  // a section that starts the day later moves it
  const d2 = newTimer({ title: 'Dia 2', heading: true, startAt: '09:00', date: '2026-12-23' });
  r.timers.unshift(d2);
  assert.equal(plan(r).rows[0].date, '2026-12-23', 'the countdown follows the first thing on the rundown');
  // the operator key runs the show but does not change this
  assert.equal(can('control', 'setPreShow'), true); assert.equal(can('operator', 'setPreShow'), false);
});

test('undo also takes back a talk that was just added, and a whole imported rundown', () => {
  const r = newRoom('Agregar');
  assert.equal(publicRoom(r).undo, null, 'nothing to undo on a fresh room');
  apply(r, { type: 'addTimer', timer: { title: 'Apertura', duration: 600 } });
  assert.deepEqual(publicRoom(r).undo, { label: 'add', title: 'Apertura' }, 'adding a talk can be taken back');
  apply(r, { type: 'undo' });
  assert.equal(r.timers.length, 0, 'and it goes away again');
  apply(r, { type: 'addHeading', title: 'Día 2' });
  assert.deepEqual(publicRoom(r).undo, { label: 'addSec', title: 'Día 2' });
  apply(r, { type: 'undo' });
  assert.equal(r.timers.length, 0);
  // a whole import is one undo, not one per talk
  apply(r, { type: 'addTimer', timer: { title: 'Queda', duration: 300 } });
  apply(r, { type: 'importTimers', timers: [{ title: 'A', duration: 600 }, { title: 'B', duration: 900 }, { title: 'C', duration: 1200 }] });
  assert.equal(r.timers.length, 4);
  assert.deepEqual(publicRoom(r).undo, { label: 'import', title: '3' }, 'the panel says how many came in');
  apply(r, { type: 'undo' });
  assert.deepEqual(r.timers.map(t => t.title), ['Queda'], 'one undo takes the whole batch out, and leaves what was there before');
  // an import of nothing is not a step of its own: the undo still points at the talk added before it
  apply(r, { type: 'importTimers', timers: [] });
  assert.deepEqual(publicRoom(r).undo, { label: 'add', title: 'Queda' });
});

test('rehearsal: the clock runs, nothing counts against the plan, and the rundown comes out untouched', () => {
  const r = newRoom('Ensayo'); r.startAt = '09:00';
  const a = newTimer({ title: 'Apertura', duration: 600 }), b = newTimer({ title: 'Charla', duration: 900 });
  r.timers = [a, b];
  assert.deepEqual(publicRoom(r).rehearsal, { on: false }, 'off by default');
  const planBefore = plan(r);
  // ten minutes late, in a rehearsal: no over/under, and accepting the delay must not move anything
  const at = new Date(2026, 11, 21, 9, 10, 0).getTime();
  apply(r, { type: 'setRehearsal', on: true }, at);
  apply(r, { type: 'start' }, at);
  const i = runInfo(r, at);
  assert.equal(i.overMs, null, 'a rehearsal has no over/under');
  apply(r, { type: 'fixDelay' }, at);
  assert.equal(r.startShiftMs || 0, 0, 'and accepting a delay does nothing at all');
  assert.deepEqual(plan(r), planBefore, 'the plan is exactly where it was');
  assert.equal(runInfo(r, at).estimated, i.estimated, 'the estimated finish does not move either');
  // walking the rundown in a rehearsal works
  apply(r, { type: 'next' }, at + 600000);
  assert.equal(r.run.timerId, b.id, 'the rundown can be walked through');
  // out of rehearsal: the clock goes back to zero, the rundown is untouched
  apply(r, { type: 'setRehearsal', on: false }, at + 700000);
  assert.deepEqual(publicRoom(r).rehearsal, { on: false });
  assert.equal(r.run.running, false); assert.equal(r.run.timerId, null); assert.equal(r.run.elapsedBase, 0);
  assert.deepEqual(r.timers.map(t => [t.id, t.duration]), planBefore.rows.map(x => [x.id, r.timers.find(t => t.id === x.id).duration]), 'same talks, same ids');
  assert.deepEqual(plan(r), planBefore, 'and the same clock times as before the rehearsal');
  assert.equal(runInfo(r, at + 700000).overMs, null, 'with nothing running there is nothing to compare');
  apply(r, { type: 'start' }, at + 700000);
  assert.ok(runInfo(r, at + 700000).overMs != null, 'and once the real show starts, over/under is back');
  assert.throws(() => apply(r, { type: 'setRehearsal' }), /bad rehearsal/);
  assert.equal(can('control', 'setRehearsal'), true); assert.equal(can('operator', 'setRehearsal'), false);
});

test('the rundown copies out as a sheet with its clock times, its days and its sections', () => {
  const r = newRoom('Congreso'); r.startAt = '09:00'; r.startDate = '2026-12-22';
  r.timers = [
    newTimer({ title: 'Apertura', speaker: 'Ana', duration: 1800, notes: 'Mic 1' }),
    newTimer({ title: 'Almuerzo', heading: true, startAt: '13:00' }),
    newTimer({ title: 'Mesa, redonda', speaker: 'Luis', duration: 2700, notes: 'Con\t tabulador' }),
    newTimer({ title: 'Dia 2', heading: true, startAt: '09:00', date: '2026-12-23' }),
    newTimer({ title: 'Taller', duration: 600 }),
  ];
  const rows = toSheet(r).split('\r\n').filter(Boolean).map(l => l.split('\t'));
  assert.deepEqual(rows[0], ['Día', 'Empieza', 'Termina', 'Duración', 'Charla', 'Orador', 'Notas'], 'the columns a person reads');
  assert.deepEqual(rows[1], ['2026-12-22', '09:00', '09:30', '30:00', 'Apertura', 'Ana', 'Mic 1']);
  assert.deepEqual(rows[2], ['2026-12-22', '13:00', '', '', 'Almuerzo', '', ''], 'a section keeps its own start and no duration');
  assert.deepEqual(rows[3], ['2026-12-22', '13:00', '13:45', '45:00', 'Mesa, redonda', 'Luis', 'Con  tabulador'], 'a comma stays in its cell, and a tab cannot break the columns');
  assert.equal(rows[4][0], '2026-12-23', 'day two carries its date');
  assert.equal(rows[5][4], 'Taller');
  // without a date of its own the day column stays empty, so a one-day event is not noise
  const plain = newRoom('Simple'); plain.startAt = '10:00'; plain.timers = [newTimer({ title: 'A', duration: 600 })];
  assert.deepEqual(toSheet(plain).split('\r\n')[1].split('\t'), ['', '10:00', '10:10', '10:00', 'A', '', '']);
  // and the CSV the importer already knows is untouched by any of this
  assert.equal(toCsv(plain.timers).split('\r\n')[0], 'title,speaker,time,notes');
  assert.deepEqual(parseRundown(toCsv(plain.timers)).rows.map(x => [x.title, x.duration]), [['A', 600]], 'export and import still round trip');
});

test('the stage screen can show what comes next, and the room decides', () => {
  const r = newRoom('Congreso');
  assert.equal(publicRoom(r).style.next, undefined, 'on unless someone turns it off');
  apply(r, { type: 'setStyle', next: false });
  assert.equal(publicRoom(r).style.next, false);
  apply(r, { type: 'setStyle', next: true });
  assert.equal(publicRoom(r).style.next, true);
});

test('an event goes out as a file and comes back identical, in the same room or a new one', () => {
  const r = newRoom('Congreso Anual'); r.startAt = '09:00'; r.startDate = '2026-12-22'; r.style = { theme: 'light', size: 30 };
  r.timers = [
    newTimer({ title: 'Apertura', speaker: 'Ana Ruiz', duration: 1800, notes: 'Micrófono 1' }),
    newTimer({ title: 'Almuerzo', heading: true, startAt: '13:00' }),
    newTimer({ title: 'Mesa redonda', speaker: 'Sofía Gil', duration: 2700, notes: 'Tres micrófonos' }),
  ];
  apply(r, { type: 'setChimes', chimes: [{ at: 300, on: true }] });
  const file = JSON.stringify(exportRoom(r));
  // into the same room
  const before = JSON.stringify(r.timers);
  apply(r, { type: 'restore', data: file });
  assert.equal(JSON.stringify(r.timers.map(t => ({ title: t.title, speaker: t.speaker, notes: t.notes, duration: t.duration }))),
    JSON.stringify(JSON.parse(before).map(t => ({ title: t.title, speaker: t.speaker, notes: t.notes, duration: t.duration }))), 'same talks, same speakers, same notes');
  assert.equal(r.startAt, '09:00'); assert.equal(r.startDate, '2026-12-22'); assert.equal(r.style.theme, 'light');
  assert.deepEqual(r.chimes, [{ at: 300, on: true }]);
  assert.equal(r.timers[1].startAt, '13:00', 'a section keeps its own start');
  // into a new room
  const fresh = newRoom('Otra'); fresh.timers = [newTimer({ title: 'Vieja', duration: 60 })];
  apply(fresh, { type: 'restore', data: file });
  assert.equal(fresh.name, 'Congreso Anual'); assert.equal(fresh.timers.length, 3);
  const times = p => ({ total: p.total, end: p.end, endDate: p.endDate, rows: p.rows.map(x => [x.start, x.end, x.date]) });
  assert.deepEqual(times(plan(fresh)), times(plan(r)), 'and the clock times are the same in both');
  assert.equal(fresh.run.timerId, null, 'a restored event starts with nothing running');
  // the restore itself can be undone, which is what makes it safe to try
  apply(fresh, { type: 'undo' });
  assert.deepEqual(fresh.timers.map(t => t.title), ['Vieja'], 'undo puts back what the restore replaced');
});

test('a broken, other-version or other-product file is refused and nothing is touched', () => {
  const r = newRoom('Intacta'); r.startAt = '10:00';
  r.timers = [newTimer({ title: 'A', duration: 600 }), newTimer({ title: 'B', duration: 900 })];
  const before = JSON.stringify({ timers: r.timers, name: r.name, startAt: r.startAt, undo: r.undo || null });
  const bad = [
    ['not json at all', /Unexpected|JSON/],
    [JSON.stringify({ app: 'otro-producto', timers: [] }), /not a Timedstage event file/],
    [JSON.stringify({ app: 'timedstage-event', version: 99 }), /no rundown|not a Timedstage/],
    [JSON.stringify({ app: 'timedstage-event' }), /no rundown/],
    [JSON.stringify({ app: 'timedstage-event', timers: [{ speaker: 'sin titulo' }] }), /no title/],
    [JSON.stringify({ app: 'timedstage-event', timers: Array.from({ length: 201 }, (_, i) => ({ title: 'T' + i })) }), /too many talks/],
    [JSON.stringify({ app: 'timedstage-event', timers: ['no soy una charla'] }), /bad talk/],
  ];
  for (const [data, why] of bad) {
    assert.throws(() => apply(r, { type: 'restore', data }), why);
    assert.equal(JSON.stringify({ timers: r.timers, name: r.name, startAt: r.startAt, undo: r.undo || null }), before, 'the room is exactly as it was after: ' + String(why));
  }
  assert.equal(plan(r).rows.length, 2, 'and the plan still works');
});

test('a room can live on its own clock, and every reading follows it', () => {
  // this machine runs on Buenos Aires time, so a Mexico City room is a real test of the conversion
  const r = newRoom('CDMX'); r.tz = 'America/Mexico_City'; r.startAt = '09:00'; r.startDate = '2026-12-22';
  r.timers = [newTimer({ title: 'A', duration: 1800 }), newTimer({ title: 'B', duration: 2700 })];
  const p = plan(r);
  assert.equal(p.rows[0].start, '09:00', 'the room shows the hour it was planned for, not the hour where the panel is');
  assert.equal(p.rows[0].atMs, Date.UTC(2026, 11, 22, 15, 0), 'which is 15:00 UTC: Mexico is six hours behind in December');
  assert.equal(p.end, '10:15');
  assert.equal(clockIn(Date.UTC(2026, 11, 22, 15, 30), 'America/Mexico_City'), '09:30', 'the room clock reads the room\'s hour');
  assert.equal(clockIn(Date.UTC(2026, 11, 22, 15, 30), null), '12:30', 'while this machine reads its own (Buenos Aires, three hours ahead)');
  assert.equal(dayIn(Date.UTC(2026, 11, 23, 2, 0), 'America/Mexico_City'), '2026-12-22', 'and a late night in the room is still the same day there');
  // daylight saving is where a naive conversion breaks: 09:00 in New York on the day the clocks change is 13:00Z
  const ny = newRoom('NY'); ny.tz = 'America/New_York'; ny.startAt = '09:00'; ny.startDate = '2026-03-08';
  ny.timers = [newTimer({ title: 'A', duration: 3600 })];
  assert.equal(plan(ny).rows[0].atMs, Date.UTC(2026, 2, 8, 13, 0), 'the clock changed that morning and the plan follows it');
  // over/under is measured against the room's own clock, so a show on time reads on time
  const at = p.rows[0].atMs;
  Object.assign(r.run, { timerId: r.timers[0].id, running: true, startedAt: at, elapsedBase: 0 });
  assert.equal(runInfo(r, at).overMs, 0);
  Object.assign(r.run, { timerId: r.timers[0].id, running: true, startedAt: at + 120000, elapsedBase: 0 }); // started two minutes late
  assert.equal(runInfo(r, at + 120000).overMs, 120000, 'two minutes late is two minutes late in any zone');
  // and the action sets and clears it
  apply(r, { type: 'setTz', tz: 'Europe/Madrid' }); assert.equal(publicRoom(r).tz, 'Europe/Madrid');
  apply(r, { type: 'setTz', tz: '' }); assert.equal(publicRoom(r).tz, null);
  assert.throws(() => apply(r, { type: 'setTz', tz: 'Marte/Olympus' }), /bad time zone/);
  assert.equal(can('control', 'setTz'), true); assert.equal(can('operator', 'setTz'), false);
  // the zone travels in the backup, so a restored event keeps its clock
  apply(r, { type: 'setTz', tz: 'America/Mexico_City' });
  const file = JSON.stringify(exportRoom(r));
  const other = newRoom('Otra'); apply(other, { type: 'restore', data: file });
  assert.equal(other.tz, 'America/Mexico_City', 'the file carries the zone');
});

test('nothing is late before the event starts', () => {
  // an organizer who builds tomorrow's event tonight and presses Start to try it out must not see a red
  // "3 hours late": the plan is anchored on the event's own day, and until that moment there is no drift
  const room = () => {
    const r = newRoom('Congreso');
    apply(r, { type: 'addTimer', timer: { title: 'Apertura', duration: 900 } }, 0);
    apply(r, { type: 'setStart', time: '09:00', date: '2026-12-22' }, 0);
    apply(r, { type: 'start' }, 0);
    return r;
  };
  const tonight = Date.parse('2026-12-21T12:08:00-03:00');
  assert.equal(runInfo(room(), tonight).overMs, null, 'the night before, the run is neither late nor ahead');
  // the same room on its own day, started three hours after its plan: that one really is late
  const late = Date.parse('2026-12-22T12:08:00-03:00');
  const over = runInfo(room(), late).overMs;
  assert.ok(over > 2.5 * 3600 * 1000, 'on the day, hours behind the plan read as hours behind');
  // and once the event's start has passed, the estimate carries the drift instead of hiding it
  assert.notEqual(runInfo(room(), late).estimated, runInfo(room(), late).endsAt);
});

test('a section can last a while, and the plan picks up after it', () => {
  const r = newRoom('Congreso');
  apply(r, { type: 'addTimer', timer: { title: 'Mañana', duration: 3600 } }, 0);
  apply(r, { type: 'addTimer', timer: { title: 'Almuerzo', heading: true } }, 0);
  const sec = r.timers[1].id;
  apply(r, { type: 'addTimer', timer: { title: 'Tarde', duration: 1800 } }, 0);
  apply(r, { type: 'setStart', time: '11:00', date: '2026-12-22' }, 0);
  apply(r, { type: 'setSectionStart', id: sec, time: '13:00', brk: 3600 }, 0);
  let p = plan(r);
  assert.deepEqual([p.rows[1].start, p.rows[1].end], ['13:00', '14:00'], 'the break has a length of its own');
  assert.equal(p.rows[2].start, '14:00', 'the afternoon starts when the lunch ends, not when it begins');
  assert.equal(p.end, '14:30');
  assert.equal(p.warns.length, 0);
  // a section pinned on top of a talk that is still running is reported, not silently swallowed
  apply(r, { type: 'setSectionStart', id: sec, time: '11:30', brk: 3600 }, 0);
  p = plan(r);
  assert.equal(p.warns.length, 1);
  assert.equal(p.warns[0].kind, 'overlap');
  assert.equal(p.warns[0].id, sec);
  // without a length a section only marks a time, exactly as before
  apply(r, { type: 'setSectionStart', id: sec, time: '13:00', brk: 0 }, 0);
  p = plan(r);
  assert.equal(p.rows[1].end, '13:00');
  assert.equal(p.rows[2].start, '13:00');
});
