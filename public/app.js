import { display, fmt, parseDuration, plan, toCsv, toSheet, parseRundown, runInfo, exportRoom, readBackup, clockIn } from '/engine.js';
import { LANGS, lang, initLang, setLang, t } from '/i18n.js';
import { ROLES, KEY_FIELD } from '/roles.js';
const $ = s => document.querySelector(s), app = $('#app');
const parts = location.pathname.split('/').filter(Boolean); // r, id, view
const qs = new URLSearchParams(location.search);
const key = qs.get('key');
initLang(qs);
const langSel = () => `<select class="lang" aria-label="${t('language')}">${Object.entries(LANGS).map(([k, v]) => `<option value="${k}" ${k === lang ? 'selected' : ''}>${v}</option>`).join('')}</select>`;
const bindLang = () => { const s = app.querySelector('.lang'); if (s) s.onchange = () => setLang(s.value); };
// Output view options: ?theme=dark|light|green  &title=0 (hide title)  &size=10..100 (vw)
const opt = () => { const st = room?.style || {}, th = qs.get('theme') || st.theme;
  return { theme: ['light', 'green'].includes(th) ? th : 'dark', title: qs.has('title') ? qs.get('title') !== '0' : st.title !== false,
    next: qs.has('next') ? qs.get('next') !== '0' : st.next !== false,
    size: Math.min(100, Math.max(10, +qs.get('size') || st.size || 22)), font: st.font || 'sans' }; };
let room = null, offset = 0, pending = false;
// What the feed from the server is doing right now: live, retrying (the browser is reconnecting), lost (it has
// been down long enough that the screen is not the truth anymore) or closed (the browser gave up).
let link = 'live', frozenAt = 0, graceTimer = null, probing = false;
const now = () => (link === 'lost' || link === 'closed') && frozenAt ? frozenAt : Date.now() + offset;
// A screen that keeps counting while the server is gone is lying to whoever is on stage. When the feed drops,
// the number stops where it was, the screen says so, and it goes back on its own when the feed returns.
const LINK_TEXT = { retrying: 'linkRetry', lost: 'linkLost', closed: 'linkClosed' };
const LINK_BIG = { lost: 'stageLost', closed: 'stageClosed' };
function setLink(s) {
  if (s === link) return;
  link = s; clearTimeout(graceTimer); graceTimer = null;
  if (s === 'retrying') graceTimer = setTimeout(() => { if (link === 'retrying') setLink('lost'); }, 2500);
  if (s === 'lost' || s === 'closed') frozenAt = frozenAt || Date.now() + offset;
  if (s === 'live') frozenAt = 0;
  drawLink(); if (room) render();
}
function drawLink() {
  document.body.dataset.link = link;
  document.body.classList.toggle('nolink', link === 'lost' || link === 'closed');
  let b = document.getElementById('linkbar');
  // The stage screen is read from metres away, so the state also gets a line at title size there. The bar stays
  // for the screens somebody is sitting at.
  const lb = document.getElementById('linkbig');
  // A blip inside the grace window stays a crew notice: the stage only speaks up once the timer has actually
  // stopped, so a one-second reconnect never flashes a word in front of the room.
  if (lb) lb.textContent = LINK_BIG[link] ? t(LINK_BIG[link]) : '';
  if (link === 'live') { if (b) b.remove(); return; }
  if (!b) { b = document.createElement('div'); b.id = 'linkbar'; b.setAttribute('role', 'status'); document.body.appendChild(b); }
  b.dataset.state = link;
  b.textContent = t(LINK_TEXT[link] || 'linkLost');
}
const act = action => fetch(`/api/rooms/${parts[1]}/action`, { method: 'POST', body: JSON.stringify({ key, action }) });
// Panel text for the key of each role (roles.js decides which roles there are).
// A random id this tab keeps: the panel names the screen, not the connection, so the name survives a reconnect
// and two screens open on the same laptop stay two screens.
const did = (() => {
  try {
    const k = 'td.did'; let v = sessionStorage.getItem(k);
    if (!v) { v = Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4); sessionStorage.setItem(k, v); }
    return v;
  } catch { return ''; }
})();
// A second id, kept in localStorage: the same value in every tab of the same browser. It is not used to tell
// screens apart (that is `did`, which must be per tab); it is used to recognise "I did this myself", so the
// operator is not alerted about a message he sent from another tab of the same phone.
const dev = (() => {
  try { const k = 'td.dev'; let v = localStorage.getItem(k); if (!v) { v = Math.random().toString(36).slice(2, 10); localStorage.setItem(k, v); } return v; }
  catch { return ''; }
})();
const KEY_TEXT = { operator: ['opKey', 'opKeyD'], moderator: ['modKey', 'modKeyD'], read: ['readKey', 'readKeyD'] };
// The steps an operator actually reaches for: ten minutes down to one second. The sign is the button, so the
// menu stays six lines long instead of twelve.
let seeking = false; // true while the playhead is being dragged
const STEPS = [{ s: 600, label: '10 min' }, { s: 300, label: '5 min' }, { s: 60, label: '1 min' }, { s: 30, label: '30 s' }, { s: 10, label: '10 s' }, { s: 1, label: '1 s' }];
// A screen closed from the control panel: it stops and says why, instead of reconnecting all night.
let kicked = false;
const closedView = () => {
  kicked = true;
  app.innerHTML = `<main class="auth"><h1>${t('kickedT')}</h1><p class="hint">${t('kickedD')}</p><p><a class="btn" href="${esc(location.pathname)}">${t('kickedOpen')}</a></p></main>`;
};
// A QR code for an output link, so the stage screen can be opened by pointing a phone at the panel.
// The encoder (qrcode-generator, MIT) is 56 KB and almost nobody needs it, so it is fetched on the first QR.
const loadQr = () => window.qrcode ? Promise.resolve() : new Promise((res, rej) => {
  const s = document.createElement('script'); s.src = '/qrcode.js'; s.onload = res; s.onerror = rej; document.head.append(s);
});
const drawQr = async (btn, box) => {
  if (box.dataset.on === '1') { box.hidden = true; box.dataset.on = ''; btn.textContent = t('qr'); return; }
  box.hidden = false; box.dataset.on = '1'; btn.textContent = t('qrHide');
  if (box.innerHTML) return;
  try {
    await loadQr();
    const qr = window.qrcode(0, 'M'); qr.addData(btn.dataset.qr); qr.make();
    box.innerHTML = `${qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true })}<p class="hint">${t('qrHelp')}</p>`;
  } catch { box.innerHTML = `<p class="hint bad">${t('qrFail')}</p>`; }
};
// The import preview lives outside the room state: it is what you are about to add, not part of the show.
let imp = { text: '', prev: null, ticks: [] };
const impPrevHtml = () => {
  const p = imp.prev;
  if (!p) return '';
  if (!p.ok) return `<p class="hint bad">${t(p.reason === 'empty' ? 'impEmpty' : 'impNone')}</p>`;
  const cols = p.labels ? Object.entries({ title: 'impColTitle', speaker: 'impColSpeaker', duration: 'impColDur', notes: 'impColNotes' })
    .filter(([k]) => p.labels[k]).map(([k, key]) => `${t(key)} ← <b>${esc(p.labels[k])}</b>`).join(' · ') : '';
  const count = k => p.skipped.filter(x => x.reason === k).length;
  const why = [['no-time', 'impNoTime'], ['last-no-duration', 'impLastDur'], ['no-title', 'impNoTitle'], ['separator', 'impSep'], ['unmapped', 'impUnmapped'], ['over-limit', 'impOver']]
    .filter(([k]) => count(k)).map(([k, key]) => `${t(key)}: ${count(k)}`).join(' · ');
  const ticked = p.rows.filter((r, i) => imp.ticks[i]).length;
  const hasStart = p.rows.some(r => r.start);
  return `${cols ? `<p class="hint">${t('impCols')}: ${cols}</p>` : ''}
    <table class="impt"><thead><tr><th></th>${hasStart ? `<th>${t('impColStart')}</th>` : ''}<th>${t('talkTitle')}</th><th>${t('speaker')}</th><th>${t('timeLbl')}</th></tr></thead><tbody>
    ${p.rows.map((r, i) => `<tr><td><input type="checkbox" data-imp="${i}" ${imp.ticks[i] ? 'checked' : ''} aria-label="${esc(r.title)}"></td>${hasStart ? `<td class="num">${esc(r.start || '')}</td>` : ''}<td>${esc(r.title)}</td><td>${esc(r.speaker)}</td><td class="num">${durText(r.duration)}</td></tr>`).join('')}
    </tbody></table>
    <p class="hint">${t('impReady')}: ${p.rows.length}${why ? ` · ${t('impSkip')} (${why})` : ''}</p>
    ${hasStart ? `<p class="hint">${t('impTimes')}${p.eventStart && !room.startAt ? ` ${t('impStartSet')} <b>${esc(p.eventStart)}</b>` : ''}</p>` : ''}
    ${room.timers.length ? `<p class="hint">${t('impAfter')}</p>` : ''}
    <div class="row"><button data-a="impadd" class="primary" ${ticked ? '' : 'disabled'}>${t('impAdd')} ${ticked} ${t('impTalks')}</button><button data-a="impclear">${t('impCancel')}</button></div>`;
};
// Timing readout (time of day, over/under, planned and estimated finish) and the room progress bar.
const readoutHtml = () => `<div class="readout"><span class="tod" id="tod">--:--</span><button id="ou" class="ou" title="${t('fixDelayH')}">—</button><span>${t('endsAt')} <b id="ends">—</b></span><span>${t('estT')} <b id="est">—</b></span></div>`;
const progHtml = () => `<div class="prog" id="prog" role="slider" tabindex="0" aria-label="${t('seekAria')}"><div id="pg" class="bar" style="width:0%"></div></div><div class="left" id="left"></div>`;
// Who is actually watching: the server counts the live connections, so this says "the stage screen is open",
// not "somebody has the link". Only the control panel and the operator screen get this.
// A rundown that runs over more than one day says so: the agenda gets a line per day, and the plan column
// carries the date, so a congress of three days reads as three days instead of one long blur.
const shortDay = d => { const [, m, dd] = String(d).split('-'); return `${dd}/${m}`; };
const planText = (pl, r, withDay = true) => !r || !r.start ? '' : `${withDay && pl.days > 1 && r.date ? shortDay(r.date) + ' ' : ''}${r.start === r.end ? r.start : r.start + '–' + r.end}`;
// How long ago something changed, in words short enough for a list row.
const agoText = ms => { const d = Math.max(0, Date.now() - ms), m = Math.round(d / 60000);
  if (m < 1) return t('agoNow'); if (m < 60) return `${m} ${t('agoMin')}`;
  const h = Math.round(m / 60); if (h < 24) return `${h} ${t('agoHour')}`;
  const dd = Math.round(h / 24); return `${dd} ${t('agoDay')}`; };
const agendaHtml = pl => {
  const notes = qs.get('notes') === '1';
  let day = null;
  const items = room.timers.map(x => {
    const r = pl.rows.find(y => y.id === x.id);
    let head = '';
    if (r && r.date && pl.days > 1 && r.date !== day) { day = r.date; head = `<li class="day"><b>${shortDay(r.date)}</b></li>`; }
    if (x.heading) return head + `<li class="hd"><b>${esc(x.title)}</b>${r && r.start ? ` <span class="hdtime">${esc(planText(pl, r, false))}</span>` : ''}</li>`;
    return head + `<li class="${x.id === room.run.timerId ? 'cur' : ''}"><div><b>${esc(x.title)}</b>${x.speaker ? ` <span class="sp">${esc(x.speaker)}</span>` : ''}${notes && x.notes ? `<div class="note">${esc(x.notes)}</div>` : ''}${x.id === room.run.timerId ? ` <em class="now">${t('now')}</em>` : ''}</div><span class="dur">${planText(pl, r, false) ? planText(pl, r, false) + ' · ' : ''}${durText(x.duration)}</span></li>`;
  }).join('');
  return `<ol class="agenda">${items}</ol>`;
};
// What an undo would put back, said in words a person running a show understands.
// The zones a show is likely to happen in, plus whatever this device says and whatever the room already has, so the
// menu is short but never hides the truth.
const TZ_LIST = ['America/Argentina/Buenos_Aires', 'America/Mexico_City', 'America/Bogota', 'America/Santiago', 'America/Sao_Paulo', 'America/Lima', 'America/New_York', 'America/Chicago', 'America/Los_Angeles', 'Europe/Madrid', 'Europe/London', 'UTC'];
const deviceZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch { return null; } };
const tzOptions = () => {
  const mine = deviceZone();
  const list = [...new Set([...TZ_LIST, ...(mine ? [mine] : []), ...(room?.tz ? [room.tz] : [])])];
  const label = z => z === 'UTC' ? 'UTC' : z.split('/').map(p => p.replace(/_/g, ' ')).join(' / ');
  return `<option value=""${room?.tz ? '' : ' selected'}>${t('tzDevice')}${mine ? ` (${label(mine)})` : ''}</option>` + list.map(z => `<option value="${z}"${room?.tz === z ? ' selected' : ''}>${label(z)}</option>`).join('');
};
// The reasons a backup can be refused, said in the language of the screen instead of the server's English.
const BACKUP_WHY = {
  'not a Timedstage event file': 'backupWhyNotOurs',
  'the file has no rundown': 'backupWhyNoRundown',
  'too many talks in that file': 'backupWhyTooMany',
  'bad talk in the file': 'backupWhyBadTalk',
  'a talk in the file has no title': 'backupWhyNoTitle',
};
const backupWhy = msg => /JSON|Unexpected|token|position/i.test(msg) ? t('backupWhyJson') : t(BACKUP_WHY[msg] || 'backupWhyOther');
const UNDO_LABEL = { del: 'undoDel', delSec: 'undoDelSec', move: 'undoMove', edit: 'undoEdit', secStart: 'undoSecStart', add: 'undoAdd', addSec: 'undoAddSec', import: 'undoImport' };
const SCREEN_NAMES = { control: 'control', operator: 'operator', output: 'stage', agenda: 'agenda', ask: 'questions', moderate: 'moderator' };
const SCREEN_LABEL = { stage: 'sStage', agenda: 'sAgenda', questions: 'sQuestions', operator: 'sOperator', control: 'sControl', moderator: 'sModerator' };
const sinceText = ms => { const d = Math.max(0, Math.round((now() - ms) / 60000)); return d < 1 ? t('connJustNow') : `${d} ${t('connMin')}`; };
const connsHtml = () => {
  const list = (room.conns || []).filter(c => !c.did || c.did !== did); // this tab is not news to itself
  if (!list.length) return `<div class="screens">${t('screensNone')}</div>`;
  return `<div class="conns"><div class="hint">${t('connTitle')}</div>${list.map((c, i) => `<div class="conn">
    <div class="cname"><b>${esc(c.name || `${t(SCREEN_LABEL[c.screen] || 'sStage')} ${i + 1}`)}</b> <span class="hint">${t(SCREEN_LABEL[c.screen] || 'sStage')} · ${sinceText(c.since)}</span></div>
    <div class="sbtns">${c.did ? `<button data-cname="${esc(c.did)}" data-cid="${esc(c.id)}">${t('connName')}</button>` : ''}<button data-cclose="${esc(c.id)}" class="danger">${t('connClose')}</button></div>
  </div>`).join('')}</div>`;
};
const screensHtml = () => {
  const s = room.screens; if (!s) return '';
  if (parts[2] === 'control') return connsHtml(); // the panel lists them one by one, with names
  // The list is of OTHER screens: the one you are looking at is not news to you, and counting it would mean
  // this line can never say "nothing else is open" on the operator screen, which is where that matters most.
  const n = { ...s }, mine = SCREEN_NAMES[parts[2]];
  if (mine && n[mine] > 0) n[mine]--;
  const items = [['stage', t('sStage')], ['agenda', t('sAgenda')], ['questions', t('sQuestions')], ['operator', t('sOperator')]];
  const on = items.filter(([k]) => n[k] > 0);
  return on.length ? `<div class="screens on">${t('screensOn')}: ${on.map(([k, l]) => `${l}${n[k] > 1 ? ' ×' + n[k] : ''}`).join(' · ')}</div>`
    : `<div class="screens">${t('screensNone')}</div>`;
};
const bindOU = () => { const b = $('#ou'); if (b) b.onclick = () => { if (confirm(t('fixDelayAsk'))) act({ type: 'fixDelay' }); }; };
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const types = () => ({ countdown: t('tCountdown'), countup: t('tCountup'), clock: t('tClock') });

const durText = s => { const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60, p = n => String(n).padStart(2, '0'); return h ? `${h}:${p(m)}:${p(x)}` : `${m}:${p(x)}`; };

const acctNav = async () => { try { const u = (await (await fetch('/api/me')).json()).user; const n = app.querySelector('.top'); if (n) n.insertAdjacentHTML('beforeend', u ? `<a class="navlink" href="/dashboard">${t('myEvents')}</a>` : `<a class="navlink" href="/login">${t('logIn')}</a>`); const s = n?.querySelector('.lang'); if (s) n.appendChild(s); } catch {} };
if (parts[0] === 'login') {
  document.title = t('logIn') + ' · Timedstage'; let mode = 'login';
  const draw = (err = '') => { app.innerHTML = `<header class="top"><b><a href="/" class="brand">Timedstage</a></b>${langSel()}</header><main class="auth">
    <h1>${mode === 'login' ? t('logIn') : t('signUp')}</h1>
    <form id="af"><label>${t('email')}<input type="email" name="email" autocomplete="email" required></label>
    <label>${t('password')}<input type="password" name="password" autocomplete="${mode === 'login' ? 'current-password' : 'new-password'}" required minlength="${mode === 'login' ? 1 : 8}"></label>
    ${mode === 'signup' ? `<p class="hint">${t('pwHint')}</p>` : ''}<p class="err" role="alert">${esc(err)}</p>
    <button class="cta" type="submit">${mode === 'login' ? t('logIn') : t('signUp')}</button></form>
    <p class="hint">${mode === 'login' ? t('noAccount') : t('haveAccount')} <a href="#" id="sw">${mode === 'login' ? t('signUp') : t('logIn')}</a></p></main>`;
    bindLang(); $('#sw').onclick = e => { e.preventDefault(); mode = mode === 'login' ? 'signup' : 'login'; draw(); };
    $('#af').onsubmit = async e => { e.preventDefault(); const f = new FormData(e.target); const r = await fetch(mode === 'login' ? '/api/login' : '/api/signup', { method: 'POST', body: JSON.stringify({ email: f.get('email'), password: f.get('password') }) }); const j = await r.json(); if (r.ok) location.href = '/dashboard'; else draw(t('err_' + j.code) === 'err_' + j.code ? j.error : t('err_' + j.code)); }; };
  draw();
} else if (parts[0] === 'dashboard') {
  document.title = t('myEvents') + ' · Timedstage';
  const load = async () => {
    const r = await fetch('/api/my/rooms'); if (r.status === 401) { location.href = '/login'; return; }
    const rooms = (await r.json()).rooms;
    app.innerHTML = `<header class="top"><b><a href="/" class="brand">Timedstage</a></b><span>${t('myEvents')}</span><button id="lo" class="linkbtn">${t('logOut')}</button>${langSel()}</header><main>
      <div class="row dh"><h1>${t('myEvents')}</h1><button id="ne" class="primary">${t('newEvent')}</button></div>
      ${rooms.length ? '' : `<p class="empty">${t('noEvents')}</p>`}
      <div class="evs">${rooms.map(x => `<div class="ev" data-id="${x.id}"><div><b>${esc(x.name)}</b>${x.running ? ` <span class="live">${t('runningNow')}</span>` : ''}<div class="hint">${x.talks} ${x.talks === 1 ? t('talkOne') : t('talksN')}${x.startDate ? ' · ' + shortDay(x.startDate) : ''}${x.startAt ? ' · ' + x.startAt : ''}${x.updated ? ' · ' + t('editedAt') + ' ' + agoText(x.updated) : ''}</div></div>
        <div class="row"><a class="btn primary" href="/r/${x.id}/control?key=${x.key}">${t('openCtl')}</a>
        <details class="menu"><summary class="btn" aria-label="${t('talkOpts')}">⋯</summary><div class="pop"><button data-d="dup">${t('duplicate')}</button><button data-d="del" class="danger">${t('delEvent')}</button></div></details></div></div>`).join('')}</div></main>`;
    bindLang();
    $('#lo').onclick = async () => { await fetch('/api/logout', { method: 'POST' }); location.href = '/'; };
    $('#ne').onclick = async () => { const j = await (await fetch('/api/rooms', { method: 'POST', body: JSON.stringify({ name: t('defName'), tz: deviceZone(), timers: [{ title: t('defT1'), duration: 300 }, { title: t('defT2'), speaker: t('defSp'), duration: 1200 }] }) })).json(); location.href = `/r/${j.id}/control?key=${j.key}&welcome=1`; };
    app.querySelectorAll('[data-d]').forEach(b => b.onclick = async () => { const id = b.closest('.ev').dataset.id;
      if (b.dataset.d === 'del') { if (!confirm(t('delEventAsk'))) return; await fetch('/api/my/rooms/' + id, { method: 'DELETE' }); } else await fetch(`/api/my/rooms/${id}/duplicate`, { method: 'POST' });
      load(); });
  };
  load();
} else if (parts[0] === 'account') {
  document.title = t('account') + ' · Timedstage';
  const draw = async () => {
    const r = await fetch('/api/account'); if (r.status === 401) { location.href = '/login'; return; }
    const d = await r.json(); const u = d.user;
    app.innerHTML = `<header class="top"><b><a href="/" class="brand">Timedstage</a></b><span>${t('account')}</span><a class="navlink" href="/dashboard">${t('myEvents')}</a>${langSel()}</header><main>
      <h1>${t('account')}</h1>
      <section class="card"><h2>${t('accWho')}</h2>
        <div class="row accrow"><label>${t('accName')}<input id="uname" value="${esc(u.name || '')}" placeholder="${t('accNamePh')}"></label>
        <label>${t('accEmail')}<input id="uemail" value="${esc(u.email)}" disabled></label></div>
        <div class="row accrow"><label>${t('accWorkspace')}<input id="aname" value="${esc(u.account.name || '')}" placeholder="${t('accWorkspacePh')}"></label></div>
        <p class="hint">${t('accWorkspaceHelp')}</p>
        <button id="save" class="primary">${t('save')}</button><span id="saved" class="hint okmsg" hidden>${t('saved')}</span>
      </section>
      <section class="card"><h2>${t('accPlan')}</h2>
        <p><b>${t('planFree')}</b> · ${d.events} ${d.events === 1 ? t('eventOne') : t('eventsN')}</p>
        <p class="hint">${t('accPlanHelp')}</p>
      </section>
      <section class="card"><h2>${t('accPw')}</h2>
        <div class="row accrow"><label>${t('accPwNow')}<input id="pwnow" type="password" autocomplete="current-password"></label>
        <label>${t('accPwNew')}<input id="pwnew" type="password" autocomplete="new-password" minlength="8"></label></div>
        <button id="pwgo">${t('accPwGo')}</button><span id="pwmsg" class="hint"></span>
        <p class="hint">${t('accPwHelp')}</p>
      </section>
      <section class="card"><h2>${t('accSessions')}</h2>
        <div class="sess">${(d.sessions || []).map(x => `<div class="srow"><div><b>${esc(x.device)}</b>${x.current ? ` <span class="live">${t('thisOne')}</span>` : ''}<div class="hint">${x.seen ? agoText(x.seen) : ''}</div></div>${x.current ? '' : `<button class="linkbtn" data-end="${x.id}">${t('closeIt')}</button>`}</div>`).join('')}</div>
        <button id="endall" class="linkbtn">${t('closeOthers')}</button>
      </section>
      <p><button id="lo" class="linkbtn">${t('logOut')}</button></p></main>`;
    bindLang();
    const flash = (el, msg, bad) => { el.textContent = msg; el.className = 'hint ' + (bad ? 'bad' : 'okmsg'); };
    $('#save').onclick = async () => {
      const b = { name: $('#uname').value, accountName: $('#aname').value };
      const rr = await fetch('/api/account', { method: 'PATCH', body: JSON.stringify(b) });
      const jj = await rr.json();
      flash($('#saved'), rr.ok ? t('saved') : (jj.error || t('err_generic')), !rr.ok);
    };
    $('#pwgo').onclick = async () => {
      const rr = await fetch('/api/account/password', { method: 'POST', body: JSON.stringify({ current: $('#pwnow').value, next: $('#pwnew').value }) });
      const jj = await rr.json();
      if (rr.ok) { $('#pwnow').value = ''; $('#pwnew').value = ''; flash($('#pwmsg'), t('accPwDone')); }
      else flash($('#pwmsg'), t('err_' + jj.code) === 'err_' + jj.code ? (jj.error || t('err_generic')) : t('err_' + jj.code), true);
    };
    app.querySelectorAll('[data-end]').forEach(b => b.onclick = async () => { await fetch('/api/account/sessions/' + b.dataset.end, { method: 'DELETE' }); draw(); });
    $('#endall').onclick = async () => { await fetch('/api/account/sessions', { method: 'DELETE' }); draw(); };
    $('#lo').onclick = async () => { await fetch('/api/logout', { method: 'POST' }); location.href = '/'; };
  };
  draw();
} else if (!parts.length) {
  document.title = t('homeTitle');
  app.innerHTML = `<header class="top"><b>Timedstage</b>${langSel()}</header>
  <main class="home">
    <h1>${t('h1')}</h1>
    <p class="lead">${t('lead')}</p>
    <button id="go" class="cta">${t('cta')}</button>
    <p class="hint">${t('ctaHint')}</p>
    <div class="demo"><div class="demo-t">07:42</div><div class="demo-s">Keynote · Ana</div><div class="demo-m">${t('demoMsg')}</div></div>
    <ol class="steps">
      <li><b>${t('s1')}</b><span>${t('s1d')}</span></li>
      <li><b>${t('s2')}</b><span>${t('s2d')}</span></li>
      <li><b>${t('s3')}</b><span>${t('s3d')}</span></li>
    </ol>
  </main>`;
  bindLang(); acctNav();
  $('#go').onclick = async () => {
    $('#go').disabled = true; $('#go').textContent = t('creating');
    const r = await (await fetch('/api/rooms', { method: 'POST', body: JSON.stringify({ name: t('defName'), tz: deviceZone(), timers: [{ title: t('defT1'), duration: 300 }, { title: t('defT2'), speaker: t('defSp'), duration: 1200 }] }) })).json();
    location.href = `/r/${r.id}/control?key=${r.key}&welcome=1`;
  };
} else {
  // Which screen this page is: the server decides what each key may open.
  const pageView = { control: 'control', operator: 'operator', moderate: 'moderator', output: 'output', agenda: 'agenda', ask: 'ask' }[parts[2]] || 'full';
  const needsKey = parts[2] === 'control' || parts[2] === 'operator' || parts[2] === 'moderate'; // screens that are useless without a key
  const vq = `?view=${pageView}&key=${encodeURIComponent(key || '')}${did ? `&did=${did}` : ''}`;
  drawLink();
  const startEvents = () => {
    const es = new EventSource(`/api/rooms/${parts[1]}/events${vq}`);
    es.onopen = () => setLink('live');
    es.onmessage = e => { const d = JSON.parse(e.data); offset = d.now - Date.now(); room = d.room; setLink('live'); render(); };
    es.addEventListener('kicked', () => { kicked = true; try { es.close(); } catch {} closedView(); });
    es.onerror = () => {
      if (kicked) return; // somebody closed this screen on purpose: do not reconnect behind their back
      if (es.readyState === 2) { setLink('closed'); probeRoom(); return; }
      if (link === 'live') setLink('retrying'); // the browser retries on its own; the grace timer decides when to say it is lost
    };
  };
  // The browser stops retrying after the server answers with something that is not a feed. Ask once: if the room
  // is gone, say that; if it is still there, open the feed again.
  const probeRoom = async () => {
    if (probing) return; probing = true;
    const r = await fetch(`/api/v1/rooms/${parts[1]}${vq}`).catch(() => null);
    const d = r ? await r.json().catch(() => ({})) : {};
    probing = false;
    if (r && r.status === 404 && d.code === 'room_gone') { setLink('live'); return goneView(parts[2] === 'moderate'); }
    setTimeout(() => { setLink('retrying'); startEvents(); }, 3000);
  };
  fetch(`/api/v1/rooms/${parts[1]}${vq}`).then(async r => { const d = await r.json().catch(() => ({}));
    if (r.ok) { offset = d.now - Date.now(); room = d.room; render(); startEvents(); setInterval(() => room && tick(), 200); }
    else if (d.needsPassword) pwForm(d.view);
    else if (r.status === 403) app.innerHTML = `<main><h1>${t('keyNotFor')}</h1><p>${t('keyNotForD')}</p><p><a href="/">${t('goHome')}</a></p></main>`;
    else if (d.code === 'room_gone' && (key || !needsKey)) goneView(parts[2] === 'moderate'); // the link is right, the room behind it is not there anymore
    else if (key && d.code === 'unauthorized') badKeyView(); // the room is alive but this key is not one of its keys
    else app.innerHTML = `<main><h1>${t('notCtl')}</h1><p>${t('notCtlD')}</p><p><a href="/">${t('goHome')}</a></p></main>`; }).catch(() => { if (!room) { setLink('lost'); app.innerHTML = `<main class="auth"><h1>${t('linkClosed')}</h1><p class="hint">${t('linkLostD')}</p><p><a href="/">${t('goHome')}</a></p></main>`; } });
  // never rebuild the page while the user is typing in a field
  document.addEventListener('focusout', () => setTimeout(() => { if (pending && !editing()) render(); }, 50));
}
const editing = () => /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName || '') && app.contains(document.activeElement);

// Before the event starts the stage screen counts down to the planned start, by itself: the tick already runs
// every 200 ms, so the number comes down on its own and nobody has to reload. The shape of the number is chosen
// once, when the countdown begins, so it never changes width in the last seconds and the digits never jump; at
// zero it steps out of the way and the normal display takes over, again with nobody touching anything.
function preShow(d) {
  if (parts[2] !== 'output' || room.preShow?.on === false || !room.startAt || d.timer) return null;
  const first = plan(room).rows.find(r => r.atMs != null);
  if (!first) return null;
  const left = first.atMs - now();
  if (left <= 0) return null;
  if (preShow.id !== first.id) { preShow.id = first.id; preShow.hours = left >= 3600000; }
  return { text: fmt(left, preShow.hours ? 'always' : true), label: `${room.name} · ${t('preShowStarts')}` };
}
function timerText(d) {
  if (d.phase === 'clock') return clockIn(now(), room?.tz);
  return d.timer ? fmt(d.remainingMs) : '--:--';
}
function msgHtml() {
  const m = room.message; if (!m.visible) return '';
  return `<div class="msg ${m.color} ${m.flash ? 'flash' : ''}">${esc(m.text)}</div>`;
}
function render() {
  document.title = room.name + ' · Timedstage';
  const view = parts[2];
  if (view === 'ask' || view === 'moderate') { if (!render.done) { render.done = true; (view === 'ask' ? askView : modView)(); } return; }
  if (view !== 'output' && view !== 'agenda' && editing()) { pending = true; return; }
  pending = false;
  if (view !== 'agenda') document.body.classList.remove('print');
  if (view === 'output') {
    keepAwake();
    const bl = room.blackout;
    app.innerHTML = bl?.on
      ? `<div class="out blackout">${bl.show === 'clock' ? '<div id="big" class="big bclock"></div>' : ''}</div>` // a blackout means blank: the operator screen carries the link news
      : `<div class="out ${opt().theme} f-${opt().font}">${room.rehearsal?.on ? `<div class="rehbadge">${t('rehBadge')}</div>` : ''}<div id="big" class="big" style="font-size:${opt().size}vw"></div>${opt().title ? '<div id="ttl" class="ttl"></div>' : ''}${opt().next ? '<div id="next" class="next"></div>' : ''}<div id="linkbig" class="linkbig"></div>${msgHtml()}</div>`;
  } else if (view === 'operator') {
    if (!key) { app.innerHTML = `<main><h1>${t('notCtl')}</h1><p>${t('notCtlD')}</p></main>`; return; }
    const cur = room.run.timerId;
    app.innerHTML = `<header class="top"><b>Timedstage</b><span>${t('opT')}${room.rehearsal?.on ? ` · <b class="rehmark">${t('rehBadge')}</b>` : ''}</span><button data-a="alerts" class="bell${ALERTS.on ? '' : ' off'}" aria-label="${t('alertsT')}" aria-pressed="${ALERTS.on}" title="${t('alertsT')}"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 3a5 5 0 0 0-5 5v3.6L5.5 15h13L17 11.6V8a5 5 0 0 0-5-5Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M10 18a2 2 0 0 0 4 0" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>${ALERTS.on ? '' : '<line x1="4" y1="4" x2="20" y2="20" stroke="currentColor" stroke-width="1.8"/>'}</svg></button>${langSel()}</header><main class="op">
      ${alertsBlocked()}
      <div id="opAlert" class="opalert" hidden role="status" aria-live="polite"></div>
      <div id="status" class="status"></div>${readoutHtml()}<div id="big" class="big sm"></div><div id="curNotes" class="curnotes"></div>
      <div class="opbtns">${room.run.running ? `<button data-a="pause" class="primary">${t('pause')}</button>` : `<button data-a="start" class="primary">${t('start')}</button>`}<button data-a="next">${t('next')}</button></div>
      <div class="opbtns small"><button data-a="prev">${t('prev')}</button><button data-a="adj" data-s="-60">${t('minus1')}</button><button data-a="adj" data-s="60">${t('plus1')}</button><button data-a="blackout" class="bo${room.blackout?.on ? ' on' : ''}">${room.blackout?.on ? t('blackoutOn') : t('blackout')}</button></div>
      <div class="opbtns small"><button data-a="adjsel" data-sign="-1">− <span class="sv"></span></button><select id="adjStep" class="stepsel">${STEPS.map(x => `<option value="${x.s}">${x.label}</option>`).join('')}</select><button data-a="adjsel" data-sign="1">+ <span class="sv"></span></button></div>${progHtml()}${screensHtml()}<div id="boEnd" class="boend"></div>
      <ol class="agenda">${room.timers.map(x => x.heading ? `<li class="hd"><b>${esc(x.title)}</b></li>` : `<li class="${x.id === cur ? 'cur' : ''}" data-id="${x.id}"><div><b>${esc(x.title)}</b>${x.speaker ? ` <span class="sp">${esc(x.speaker)}</span>` : ''}</div><div class="row"><span class="dur">${durText(x.duration)}</span><button data-a="startid" aria-label="${t('runTalk')}">▶</button></div></li>`).join('')}</ol></main>`;
    bindLang(); bindOU(); keepAwake();
    app.querySelectorAll('[data-a]').forEach(b => b.onclick = () => { const k = b.dataset.a, id = b.closest('[data-id]')?.dataset.id;
      if (k === 'alerts') {
        // Alerts start on, so the bell starts lit. On a device that never answered the permission question the
        // first tap asks for it instead of switching them off: an operator tapping the bell means "tell me",
        // and a bell that goes dark on the first tap of an iPhone would read as broken.
        const hasApi = typeof Notification !== 'undefined';
        const neverAsked = hasApi && Notification.permission === 'default';
        if (!ALERTS.on) {
          alertsSave(true);
          if (neverAsked) Notification.requestPermission().catch(() => {}); // asked on the tap, never on load
          else if (!hasApi) alert(t('alertsNoOs')); // an iPhone without the page on the home screen: in-screen only, which still works
        } else if (neverAsked) {
          Notification.requestPermission().catch(() => {});
        } else {
          alertsSave(false);
        }
        render(); return;
      }
      act(k === 'adj' ? { type: 'adjust', seconds: +b.dataset.s } : k === 'startid' ? { type: 'start', id } : { type: k }); });
  } else if (view === 'agenda') {
    const pl = plan(room);
    document.body.classList.toggle('print', qs.get('print') === '1');
    app.innerHTML = `<header class="top"><b>Timedstage</b><span>${t('agenda')}</span><button data-a="print" class="printbtn">${t('printBtn')}</button>${langSel()}</header><main><h1>${esc(room.name)}</h1>
      <p class="hint">${t('agendaHint')}</p>
      ${pl.end ? `<p class="hint">${t('endsAt')}: <b>${pl.end}${pl.days > 1 ? ' · ' + shortDay(pl.endDate) : ''}</b></p>` : ''}${qs.get('notes') === '1' ? `<p class="hint">${t('notesOnAgenda')}</p>` : ''}${agendaHtml(pl)}${msgHtml()}</main>`; bindLang();
    const pb = app.querySelector('[data-a=print]'); if (pb) pb.onclick = () => window.print();
  } else {
    if (!key) { app.innerHTML = `<main><h1>${t('notCtl')}</h1><p>${t('notCtlD')}</p><p><a href="/">${t('goHome')}</a></p></main>`; return; }
    const base = `${location.origin}/r/${room.id}`;
    const open = new Set([...app.querySelectorAll('details[open]')].map(d => d.dataset.k));
    if (qs.get('welcome') && !render.seen) { open.add('guide'); render.seen = true; }
    if (imp.text || imp.prev) open.add('imp');
    const shareLink = (label, desc, url, secret) => `<div class="share"><div><b>${label}</b><div class="hint">${desc}</div><input readonly value="${esc(url)}" onfocus="this.select()"></div><div class="sbtns"><button data-copy="${esc(url)}">${t('copy')}</button><button data-qr="${esc(url)}">${t('qr')}</button>${secret ? '' : `<a class="btn" href="${esc(url)}" target="_blank" rel="noopener">${t('open')}</a>`}</div><div class="qrp" hidden></div></div>`;
    const pl = plan(room);
    const running = room.run.running, msgOn = room.message.visible;
    app.innerHTML = `<header class="top"><b>Timedstage</b><span>${t('control')}</span>${langSel()}</header><main>
      <input id="name" value="${esc(room.name)}" class="name" placeholder="${t('eventName')}" aria-label="${t('eventName')}">

      <details class="card" data-k="share"><summary><b>${t('shareT')}</b> <span class="hint">${t('shareS')}</span></summary>
        ${shareLink(t('stageScreen'), t('stageD'), base + '/output')}
        ${shareLink(t('agenda'), t('agendaD'), base + '/agenda')}
        ${shareLink(t('opT'), t('opD'), `${base}/operator?key=${room.operatorKey}`, true)}
        ${shareLink(t('askT'), t('askD'), base + '/ask')}
        ${shareLink(t('modT'), t('modD'), `${base}/moderate?key=${room.moderatorKey}`, true)}
        ${shareLink(t('ctlLink'), t('ctlD'), `${base}/control?key=${key}`, true)}
        <p class="hint">${t('opts')}: <code>?theme=light</code> or <code>?theme=green</code>, <code>&amp;title=0</code>, <code>&amp;size=30</code>.</p>
      </details>
      <details class="card" data-k="look"><summary><b>${t('lookT')}</b> <span class="hint">${t('lookS')}</span></summary>
        <div class="look"><label>${t('theme')}<select id="lk-theme">${[['dark', 'tDark'], ['light', 'tLight'], ['green', 'tGreen']].map(([v, k]) => `<option value="${v}" ${(room.style?.theme || 'dark') === v ? 'selected' : ''}>${t(k)}</option>`).join('')}</select></label>
        <label>${t('font')}<select id="lk-font">${[['sans', 'fSans'], ['mono', 'fMono'], ['serif', 'fSerif']].map(([v, k]) => `<option value="${v}" ${(room.style?.font || 'sans') === v ? 'selected' : ''}>${t(k)}</option>`).join('')}</select></label>
        <label>${t('digits')}: <span id="lk-sv">${room.style?.size || 22}</span><input type="range" id="lk-size" min="10" max="40" value="${room.style?.size || 22}"></label>
        <label class="chk"><input type="checkbox" id="lk-title" ${room.style?.title === false ? '' : 'checked'}> ${t('showTitle')}</label><label class="chk"><input type="checkbox" id="lk-next" ${room.style?.next === false ? '' : 'checked'}> ${t('stageNext')}</label></div>
        <p class="hint">${t('lookHint')}</p></details>
      <details class="card" data-k="pw"><summary><b>${t('pwT')}</b> <span class="hint">${(room.locked || []).length ? t('pwOn') : t('pwOff')}</span></summary>
        <p class="hint">${t('pwHelp')}</p>
        ${[['output', 'stageScreen'], ['agenda', 'agenda'], ['ask', 'askT']].map(([v, k]) => `<div class="row pwrow" data-v="${v}"><b>${t(k)}</b><span class="hint">${(room.locked || []).includes(v) ? '🔒 ' + t('pwProtd') : t('pwOpen')}</span>
          <input type="password" autocomplete="new-password" placeholder="${t('pwNew')}" aria-label="${t('pwNew')} (${t(k)})"><button data-pw="set">${t('pwSet')}</button>${(room.locked || []).includes(v) ? `<button data-pw="del">${t('pwDel')}</button>` : ''}</div>`).join('')}
        <div class="row"><button data-pw="reset">${t('pwReset')}</button></div><p class="hint">${t('pwResetH')}</p></details>
      <details class="card" data-k="api"><summary><b>${t('apiT')}</b> <span class="hint">${t('apiS')}</span></summary>
        <p class="hint">${t('apiHelp')}</p>
        ${ROLES.filter(r => r !== 'control').map(role => { const [label, desc] = KEY_TEXT[role] || [role, role], v = room[KEY_FIELD[role]] || '';
          return `<div class="share"><div><b>${t(label)}</b><div class="hint">${t(desc)}</div><input readonly value="${esc(v)}" onfocus="this.select()"></div><div class="sbtns"><button data-copy="${esc(v)}">${t('copy')}</button><button data-pw="rotate" data-role="${role}">${t('rotateThis')}</button></div></div>`; }).join('')}
        <div class="row"><a class="btn" href="/docs/api" target="_blank" rel="noopener">${t('apiDocs')}</a></div>
        <p class="hint">${t('apiCtl')}</p></details>
      <details class="card" data-k="guide"><summary><b>${t('howT')}</b> <span class="hint">${t('howS')}</span></summary>
        <ol><li>${t('how0')}</li>
        <li>${t('how1')}</li>
        <li>${t('how2')}</li>
        <li>${t('how3')}</li>
        <li>${t('how4')}</li></ol></details>

      <section class="nowbox"><div id="status" class="status"></div>
        ${readoutHtml()}
        <div id="curNotes" class="curnotes"></div>
        <div id="big" class="big sm"></div>
        <div class="row ctl">
          ${running ? `<button data-a="pause" class="primary">${t('pause')}</button>` : `<button data-a="start" class="primary">${t('start')}</button>`}
          <button data-a="next">${t('next')}</button>
          <button data-a="blackout" class="bo${room.blackout?.on ? ' on' : ''}">${room.blackout?.on ? t('blackoutOn') : t('blackout')}</button>
          <details class="menu" data-k="more"><summary class="btn">${t('more')}</summary><div class="pop">
            <button data-a="prev">${t('prev')}</button><button data-a="reset">${t('reset')}</button>
            <button data-a="adj" data-s="60">${t('plus1')}</button><button data-a="adj" data-s="-60">${t('minus1')}</button>
            <label>${t('step')}<select id="adjStep">${STEPS.map(x => `<option value="${x.s}">${x.label}</option>`).join('')}</select></label>
            <div class="row"><button data-a="adjsel" data-sign="-1">− <span class="sv"></span></button><button data-a="adjsel" data-sign="1">+ <span class="sv"></span></button></div>
            <label>${t('blackoutShow')}<select id="bshow"><option value="black"${room.blackout?.show !== 'clock' ? ' selected' : ''}>${t('blackoutBlack')}</option><option value="clock"${room.blackout?.show === 'clock' ? ' selected' : ''}>${t('blackoutClock')}</option></select></label></div></details>
        </div>
        ${progHtml()}${screensHtml()}<div id="boEnd" class="boend"></div>
      </section>

      ${room.rehearsal?.on ? `<div class="undobar rehbar"><span><b>${t('rehBadge')}</b> · ${t('rehOn')}</span><button data-a="reh">${t('rehOff')}</button></div>` : ''}
      ${room.undo ? `<div class="undobar"><span>${t('undoT')}: ${t(UNDO_LABEL[room.undo.label] || 'undoEdit')}${room.undo.title ? ` <b>${esc(room.undo.title)}</b>` : ''}${room.undo.label === 'import' && room.undo.title ? ` ${t('impTalks')}` : ''}</span><button data-a="undo">${t('undoBtn')}</button></div>` : ''}
      <section><h2>${t('schedule')}</h2>
        <div class="row startrow"><label class="chk">${t('startsAt')} <input type="time" id="startAt" value="${room.startAt || ''}"></label><label class="chk">${t('eventDate')} <input type="date" id="startDate" value="${room.startDate || ''}"></label><label class="chk">${t('tzT')} <select id="tz">${tzOptions()}</select></label><span class="hint">${pl.end ? `${t('totalTalks')}: ${durText(pl.total)} · ${t('fromTo')} ${pl.start} ${t('to')} ${pl.end}${pl.days > 1 ? ' (' + shortDay(pl.endDate) + ')' : ''}` : t('startsHelp')}</span></div>
        <div class="row chimerow"><label class="chk"><input type="checkbox" id="preShow" ${room.preShow?.on === false ? '' : 'checked'}> ${t('preShowT')}</label><label class="chk"><input type="checkbox" id="reh" ${room.rehearsal?.on ? 'checked' : ''}> ${t('rehT')}</label></div>
        <p class="hint">${t('rehHelp')}</p>
        <div class="row chimerow"><span>${t('chimesT')}</span>${[[300, 'chime5'], [60, 'chime1'], [0, 'chimeEnd']].map(([at, k]) => `<label class="chk"><input type="checkbox" data-chime="${at}" ${(room.chimes || []).some(c => c.on && c.at === at) ? 'checked' : ''}> ${t(k)}</label>`).join('')}<span class="hint">${t('chimesHelp')}</span></div>
        <div class="tl">${room.timers.map((x, i) => x.heading ? `<div class="trow hrow" data-id="${x.id}"><span class="hmark">§</span><input data-f="title" class="hin" value="${esc(x.title)}" aria-label="${t('section')}"><input type="time" data-sec="time" class="hstart" value="${x.startAt || ''}" aria-label="${t('secStart')}" title="${t('secStartHint')}"><input type="date" data-sec="date" class="hdate" value="${x.date || ''}" aria-label="${t('eventDate')}"><input data-sec="brk" class="hdur" value="${x.brk ? durText(x.brk) : ''}" placeholder="${t('secBreakPh')}" title="${t('secBreakHint')}" aria-label="${t('secBreak')}"><span class="plan">${planText(pl, pl.rows[i])}</span><details class="menu" data-k="m-${x.id}"><summary class="btn" aria-label="${t('talkOpts')}">⋯</summary><div class="pop"><div class="row"><button data-a="up">${t('up')}</button><button data-a="down">${t('down')}</button></div><button data-a="del" class="danger">${t('delSec')}</button></div></details></div>` : `<div class="trow ${x.id === room.run.timerId ? 'cur' : ''}" data-id="${x.id}">
          <button data-a="startid" class="tplay" title="${t('runTalk')}" aria-label="${t('runTalk')} ${i + 1}">▶</button>
          <input data-f="title" value="${esc(x.title)}" placeholder="${t('talkTitle')}" aria-label="${t('talkTitle')}">
          <input data-f="speaker" value="${esc(x.speaker)}" placeholder="${t('speaker')}" aria-label="${t('speaker')}">
          <span class="plan">${planText(pl, pl.rows[i])}</span>
          <input data-f="duration" class="dur-in" value="${durText(x.duration)}" inputmode="numeric" placeholder="10:00" title="${t('timeTip')}" aria-label="${t('timeLbl')}">
          <details class="menu" data-k="m-${x.id}"><summary class="btn" aria-label="${t('talkOpts')}">⋯</summary><div class="pop">
            <label>${t('type')}<select data-f="mode">${Object.entries(types()).map(([k, v]) => `<option value="${k}" ${k === x.mode ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
            <label class="chk"><input data-f="linked" type="checkbox" ${x.linked ? 'checked' : ''}> ${t('auto')}</label>
            <label>${t('notesT')}<textarea data-f="notes" rows="2" placeholder="${t('notesPh')}">${esc(x.notes || '')}</textarea></label>
            <button data-a="sched">${t('schedStart')}</button>
            <div class="row"><button data-a="up">${t('up')}</button><button data-a="down">${t('down')}</button></div>
            <button data-a="del" class="danger">${t('del')}</button></div></details>
        </div>`).join('')}</div>
        ${(pl.warns || []).map(w => { const a = room.timers.find(x => x.id === w.id), b = room.timers.find(x => x.id === w.otherId); return `<p class="hint bad">${t('overlapWarn')}: <b>${esc(a?.title || '')}</b> · ${t('overlapOver')} <b>${esc(b?.title || '')}</b> (${fmt(w.ms)})</p>`; }).join('')}
        <div class="row"><button data-a="add">${t('addTalk')}</button><button data-a="addh">${t('addSection')}</button><button data-a="csvout" class="link">${t('csvExport')}</button><button data-a="sheetout" class="link">${t('sheetExport')}</button><button data-a="backup" class="link">${t('backupDl')}</button><button data-a="restorefile" class="link">${t('backupUp')}</button>
          <input type="file" id="backupfile" accept=".json,application/json" hidden></div>
        <p class="hint">${t('backupNote')}</p>
        <details class="imp" data-k="imp"><summary><b>${t('impT')}</b> <span class="hint">${t('impSum')}</span></summary>
          <div class="row"><input id="impLink" class="imlink" placeholder="${t('impLinkPh')}" aria-label="${t('impLink')}"><button data-a="imppull">${t('impPull')}</button></div>
          <p class="hint">${t('impLinkHelp')}</p>
          <textarea id="impText" rows="4" spellcheck="false" placeholder="${t('impPh')}">${esc(imp.text)}</textarea>
          <div class="row"><button data-a="impread">${t('impRead')}</button><button data-a="impfile">${t('impFile')}</button>
            <input type="file" id="csvfile" accept=".csv,text/csv,text/plain,.tsv" hidden></div>
          <div id="impPrev">${impPrevHtml()}</div>
        </details>
        <p class="hint">${t('timeHelp')}${room.schedule ? ` ${t('schedAt')}: ${new Date(room.schedule.at).toLocaleString()} (<a href="#" data-a="unsched">${t('cancel')}</a>)` : ''}</p>
      </section>

      <section><h2>${t('msgT')}</h2>
        <div class="row"><input id="mt" placeholder='${t("msgPh")}' value="${esc(room.message.text)}" class="grow">
          <button data-a="show" class="primary">${msgOn ? t('update') : t('showStage')}</button>${msgOn ? `<button data-a="hide">${t('hide')}</button>` : ''}</div>
        ${room.blackout?.on ? `<p class="hint bo-hint">${t('stageInBlackout')}</p>` : ''}
        <details class="menu inline" data-k="mopt"><summary class="link">${t('msgOpt')}</summary><div class="row">
          <select id="mc"><option value="white">${t('cWhite')}</option><option value="green">${t('cGreen')}</option><option value="yellow">${t('cYellow')}</option><option value="red">${t('cRed')}</option></select>
          <label class="chk"><input type="checkbox" id="mf" ${room.message.flash ? 'checked' : ''}> ${t('flash')}</label></div>
          <div class="row quick">${['q5', 'q2', 'q1', 'qWrap'].map(k => `<button data-q="${esc(t(k))}" data-k="${k}">${t(k)}</button>`).join('')}</div></details>
      </section>
      <p class="foot">${t('keys')} ${t('demoNote')}</p></main>`;
    app.querySelectorAll('details[data-k]').forEach(d => { if (open.has(d.dataset.k)) d.open = true; });
    $('#mc').value = room.message.color;
    bindControls(); bindLang(); bindOU(); growNotes();
  }
  drawLink();
  tick();
}
// A note is up to 500 characters, so the field grows with what is typed instead of hiding it behind a scrollbar.
// It stops at 220px (about nine lines) and then scrolls, so a long note cannot push the menu off the screen.
function growNotes(only) {
  for (const i of only ? [only] : app.querySelectorAll('textarea[data-f=notes]')) { i.style.height = 'auto'; i.style.height = Math.min(i.scrollHeight + 2, 220) + 'px'; }
}
// The room in the link is not in memory: the link is right, the room is gone (the server restarted, or it was deleted).
// Whoever opens it needs to know that, and what to do next, instead of being told their link is wrong.
function goneView(forModerator) {
  document.title = (forModerator ? t('modGoneT') : t('goneT')) + ' · Timedstage';
  const body = forModerator
    ? `<h1>${t('modGoneT')}</h1><p class="hint">${t('modGoneD')}</p>`
    : `<h1>${t('goneT')}</h1><p class="hint">${t('goneD')}</p><p class="hint">${t('goneOrg')}</p><p class="hint">${t('goneGuest')}</p>`;
  app.innerHTML = `<header class="top"><b>Timedstage</b>${langSel()}</header><main class="auth">${body}${forModerator ? `<p><a href="/">${t('goHome')}</a></p>` : `<p><a class="cta btn" href="/">${t('goneNew')}</a></p>`}</main>`;
  bindLang();
}
// The room is alive and the link carries a key, but not one of this room's keys.
function badKeyView() {
  document.title = t('badKeyT') + ' · Timedstage';
  app.innerHTML = `<header class="top"><b>Timedstage</b>${langSel()}</header><main class="auth"><h1>${t('badKeyT')}</h1><p class="hint">${t('badKeyD')}</p><p><a href="/">${t('goHome')}</a></p></main>`;
  bindLang();
}
function pwForm(view) {
  app.innerHTML = `<header class="top"><b>Timedstage</b>${langSel()}</header><main class="auth"><h1>${t('pwProt')}</h1><p class="hint">${t('pwProtD')}</p>
    <form id="pf"><label>${t('password')}<input type="password" name="password" autocomplete="off" required autofocus></label><p class="err" role="alert"></p><button class="cta" type="submit">${t('pwGo')}</button></form></main>`;
  bindLang();
  $('#pf').onsubmit = async e => { e.preventDefault(); const r = await fetch(`/api/rooms/${parts[1]}/unlock`, { method: 'POST', body: JSON.stringify({ view, password: e.target.password.value }) });
    if (r.ok) location.reload(); else app.querySelector('.err').textContent = r.status === 429 ? t('err_rate') : t('pwBad'); };
}
function askView() {
  document.title = t('askT') + ' · ' + room.name;
  app.innerHTML = `<header class="top"><b>Timedstage</b>${langSel()}</header><main class="auth"><h1>${esc(room.name)}</h1><p class="hint">${t('askHint')}</p>
    <form id="qf"><label>${t('yourQ')}<textarea name="text" maxlength="280" rows="4" required></textarea></label>
    <label>${t('yourName')}<input name="name" maxlength="60" autocomplete="name"></label><p class="err" role="alert"></p><p class="ok"></p>
    <button class="cta" type="submit">${t('sendQ')}</button></form></main>`;
  bindLang();
  $('#qf').onsubmit = async e => { e.preventDefault(); const f = e.target, err = app.querySelector('.err'), ok = app.querySelector('.ok'); err.textContent = ok.textContent = '';
    const r = await fetch(`/api/rooms/${parts[1]}/ask`, { method: 'POST', body: JSON.stringify({ text: f.text.value, name: f.name.value }) });
    if (r.ok) { ok.textContent = t('sentQ'); f.text.value = ''; } else err.textContent = r.status === 429 ? t('err_rate2') : t('err_q'); };
}
function modView() {
  document.title = t('modT') + ' · ' + room.name;
  let stopped = false; // a room that is not there anymore is not worth asking every 3 seconds
  const load = async () => {
    if (editing() || stopped) return;
    let r;
    try { r = await fetch(`/api/rooms/${parts[1]}/questions?key=${encodeURIComponent(key || '')}`); }
    catch { setLink('lost'); return; } // the server is not answering: say so instead of showing a list that stopped moving
    setLink('live');
    if (!r.ok) {
      stopped = true;
      const d = await r.json().catch(() => ({}));
      if (d.code === 'room_gone') goneView(true);
      else app.innerHTML = `<main><h1>${t('keyNotFor')}</h1><p>${t('keyNotForD')}</p><p><a href="/">${t('goHome')}</a></p></main>`;
      return;
    }
    const qs = (await r.json()).questions, pend = qs.filter(q => q.status === 'pending'), done = qs.filter(q => q.status !== 'pending').reverse();
    const card = q => `<div class="ev q-${q.status}" data-id="${q.id}"><div><b>${esc(q.text)}</b><div class="hint">${q.name ? esc(q.name) + ' · ' : ''}${new Date(q.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}${q.status === 'shown' ? ' · ' + t('qShown') : q.status === 'dismissed' ? ' · ' + t('qDismissed') : ''}</div></div>
      <div class="row">${q.status === 'pending' ? `<button data-s="shown" class="primary">${t('showStage')}</button><button data-s="dismissed">${t('dismiss')}</button>` : `<button data-s="pending">${t('restore')}</button>`}</div></div>`;
    app.innerHTML = `<header class="top"><b>Timedstage</b><span>${t('modT')}</span>${langSel()}</header><main><h1>${esc(room.name)}</h1>
      <h2>${t('qPending')} (${pend.length})</h2><div class="evs">${pend.map(card).join('') || `<p class="empty">${t('noQ')}</p>`}</div>
      ${done.length ? `<h2>${t('qDone')}</h2><div class="evs">${done.map(card).join('')}</div>` : ''}</main>`;
    bindLang();
    app.querySelectorAll('[data-s]').forEach(b => b.onclick = async () => { await act({ type: 'questionStatus', id: b.closest('.ev').dataset.id, status: b.dataset.s }); load(); });
  };
  load(); setInterval(load, 3000);
}
// A phone that locks in the middle of a talk is a phone the operator has to wake with one hand while the
// speaker waits. The screens that are watched, not touched, ask the browser to keep the screen awake; a browser
// without the API, or a page in the background, simply does nothing.
let wakeLock = null;
const keepAwake = async () => {
  try {
    if (!navigator.wakeLock || wakeLock) return;
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch {}
};
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && ['operator', 'output'].includes(parts[2])) keepAwake(); });
// Alerts on the operator screen: the operator is often looking at the room, not at the phone, so a message sent
// to the stage should reach him with a buzz and a sound instead of waiting for him to notice. Three rules:
// he can turn them off, they never fire for something his own tab did, and asking the browser for notification
// permission happens when he turns them on, never when the screen opens.
const ALERTS = (() => { try { return { on: (localStorage.getItem('td.alerts') ?? '1') === '1' }; } catch { return { on: true }; } })();
const alertsSave = on => { ALERTS.on = on; try { localStorage.setItem('td.alerts', on ? '1' : '0'); } catch {} };
// The bell can be lit while the phone itself has already said no: the browser never asks again, so the screen
// says where the permission really lives. Only when it is denied; granted or undecided needs no line.
const osName = () => { const ua = navigator.userAgent || ''; return /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : ''; };
const alertsBlocked = () => {
  if (typeof Notification === 'undefined' || Notification.permission !== 'denied') return '';
  const os = osName();
  return `<p class="hint bad">${(os ? t('alertsBlockedOs') : t('alertsBlocked')).replace('{os}', os)}</p>`;
};
let opSeen = null; // the message that was already on the stage the first time this screen looked
function opAlert(text) {
  const box = $('#opAlert'); if (!box) return;
  box.textContent = text; box.hidden = false; box.classList.add('on');
  try { navigator.vibrate?.([120, 60, 120]); } catch {}
  beep(880, 180);
  clearTimeout(opAlert.t); opAlert.t = setTimeout(() => { box.hidden = true; box.classList.remove('on'); }, 20000);
  // outside the screen too, but only where the browser allows it and the operator said yes
  if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.visibilityState !== 'visible') {
    try { new Notification('Timedstage', { body: text }); } catch {}
  }
}
// Only a message that arrives while this screen is open, and never one this browser sent itself. The first look
// at the screen takes whatever is already on the stage as old news, so opening the screen does not buzz; and
// nothing here compares the server's clock with the phone's, which can be minutes apart.
function opAlerts() {
  if (parts[2] !== 'operator') return;
  const m = room.message, at = m && m.at ? m.at : 0;
  if (opSeen === null) { opSeen = at; return; }
  if (at === opSeen) return;
  opSeen = at;
  if (!ALERTS.on || !m.visible || m.by === dev) return;
  opAlert(`${t('alertMsg')}: ${m.text}`);
}
const BO_TRACE_MS = 20000; // how long the blackout-ended note stays on the panel
let lastPhase = null;
function beep(f, ms) { try { const c = beep.c ||= new AudioContext(); if (c.state === 'suspended') c.resume(); const o = c.createOscillator(); o.frequency.value = f; o.connect(c.destination); o.start(); o.stop(c.currentTime + ms / 1000); } catch {} }
// Chimes: a sound the stage plays by itself when a talk reaches a threshold, so a speaker hears "five minutes"
// without anyone at the desk pressing anything. A chime fires when the remaining time CROSSES its threshold from
// above, which means: not on a reload (nothing to cross), once per talk, and again if the talk is restarted or
// seeked back before the threshold and runs up to it a second time.
let chimeState = null;
const chimedKey = (talkId, at) => `td.chime.${room?.id || ''}.${talkId}.${at}`;
const wasChimed = (talkId, at) => { try { return sessionStorage.getItem(chimedKey(talkId, at)) === '1'; } catch { return false; } };
const markChimed = (talkId, at) => { try { sessionStorage.setItem(chimedKey(talkId, at), '1'); } catch {} };
function chimes(d) {
  const list = (room.chimes || []).filter(c => c.on);
  if (parts[2] !== 'output' || !list.length || !d.timer || d.timer.mode !== 'countdown' || !d.running) { chimeState = null; return; }
  const rem = d.remainingMs;
  if (!chimeState || chimeState.id !== d.timer.id) { chimeState = { id: d.timer.id, rem }; return; } // first sight of this talk: no chime
  const prev = chimeState.rem; chimeState.rem = rem;
  for (const c of list) {
    const at = c.at * 1000;
    if (prev > at && rem <= at && !wasChimed(d.timer.id, c.at)) { markChimed(d.timer.id, c.at); beep(c.at === 0 ? 440 : 880, c.at === 0 ? 600 : 250); }
  }
}
function tick() {
  const d = display(room, now()); const big = $('#big'); if (!big) return;
  if (parts[2] === 'output' && room.blackout?.on) { big.textContent = room.blackout.show === 'clock' ? clockIn(now(), room.tz) : ''; return; }
  const key2 = (d.timer?.id || '') + d.phase;
  const endChime = (room.chimes || []).some(c => c.on && c.at === 0);
  if (parts[2] === 'output' && key2 !== lastPhase) { if (lastPhase !== null && d.running) { if (d.phase === 'red') beep(660, 200); if (d.phase === 'overtime' && !endChime) beep(440, 600); } lastPhase = key2; }
  chimes(d); opAlerts();
  const pre = preShow(d);
  big.textContent = pre ? pre.text : timerText(d); big.className = 'big ' + (parts[2] === 'output' ? '' : 'sm ') + (pre ? 'pre' : (d.phase || ''));
  if (parts[2] === 'output') { const o = opt(); document.body.classList.remove('dark', 'light', 'green'); document.body.classList.add(o.theme); big.style.fontSize = (d.phase === 'clock' || big.textContent.length > 5 ? o.size * 0.62 : o.size) + 'vw'; }
  const ttl = $('#ttl'); if (ttl) ttl.textContent = pre ? pre.label : d.timer ? `${d.timer.title}${d.timer.speaker ? ' · ' + d.timer.speaker : ''}` : '';
  const nx = $('#next');
  if (nx) {
    // the talk after the one running, with the clock time the plan gives it, so the room knows what follows
    const talks = room.timers.filter(x => !x.heading);
    const i = talks.findIndex(x => x.id === (pre ? null : d.timer?.id));
    const after = i >= 0 ? talks[i + 1] : talks[0];
    const row = after ? plan(room).rows.find(r => r.id === after.id) : null;
    nx.textContent = after ? `${t('nextUp')}: ${after.title}${row && row.start ? ' · ' + row.start : ''}` : '';
  }
  const info = runInfo(room, now());
  const tod = $('#tod'); if (tod) tod.textContent = clockIn(now(), room.tz);
  const ou = $('#ou');
  if (ou) { const o = info.overMs;
    ou.textContent = o == null ? '—' : `${o > 999 ? t('overT') : o < -999 ? t('underT') : t('onTimeT')}${Math.abs(o) > 999 ? ' ' + fmt(Math.abs(o)) : ''}`;
    ou.className = 'ou ' + (o == null ? '' : o > 999 ? 'over' : o < -999 ? 'under' : 'ok'); }
  const ends = $('#ends'); if (ends) ends.textContent = info.endsAt || '—';
  const est = $('#est'); if (est) est.textContent = info.estimated || '—';
  const pg = $('#pg'); if (pg && !seeking) { pg.style.width = (info.progress * 100).toFixed(1) + '%'; pg.style.minWidth = info.progress > 0 ? '4px' : '0'; }
  const lf = $('#left'); if (lf && !seeking) lf.textContent = info.totalMs ? `${fmt(info.leftMs)} ${t('leftT')}` : '';
  // A blackout can end without the person at this screen doing it (a moderator question, a message from
  // another panel), so the reason stays visible for a few seconds instead of the stage just lighting up.
  const be = $('#boEnd');
  if (be) {
    const n = room.blackoutNote, age = n?.at ? now() - n.at : Infinity;
    if (n && age >= -1000 && age < BO_TRACE_MS) {
      be.textContent = `${t('boEnded')} ${n.by === 'message' ? t('boByMsg') : n.by === 'question' ? t('boByQ') : t('boByBtn')}${n.text ? `: ${n.text}` : ''}`;
      be.style.display = '';
    } else be.style.display = 'none';
  }
  const cn = $('#curNotes'); if (cn) { const cur = room.timers.find(x => x.id === room.run.timerId), txt = cur?.notes || ''; cn.textContent = txt; cn.style.display = txt ? '' : 'none'; }
  const s = $('#status'); if (s) s.innerHTML = !d.timer ? t('idle') :
    `${d.running ? `<span class="dot on"></span> ${t('running')}` : `<span class="dot"></span> ${t('paused')}`}: <b>${esc(d.timer.title)}</b>${d.timer.speaker ? ' · ' + esc(d.timer.speaker) : ''}` + (d.phase === 'overtime' ? ` <em class="now">${t('over')}</em>` : '');
}
document.addEventListener('keydown', e => {
  if (parts[2] !== 'control' || !room || editing() || e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === ' ') act({ type: room.run.running ? 'pause' : 'start' });
  else if (k === 'n') act({ type: 'next' }); else if (k === 'p') act({ type: 'prev' }); else if (k === 'r') act({ type: 'reset' });
  else if (k === 'arrowup') act({ type: 'adjust', seconds: 60 }); else if (k === 'arrowdown') act({ type: 'adjust', seconds: -60 });
  else return;
  e.preventDefault();
});
function bindControls() {
  $('#lk-theme').onchange = e => act({ type: 'setStyle', theme: e.target.value });
  $('#lk-font').onchange = e => act({ type: 'setStyle', font: e.target.value });
  $('#lk-size').oninput = e => { $('#lk-sv').textContent = e.target.value; }; $('#lk-size').onchange = e => act({ type: 'setStyle', size: +e.target.value });
  $('#lk-title').onchange = e => act({ type: 'setStyle', title: e.target.checked });
  $('#lk-next').onchange = e => act({ type: 'setStyle', next: e.target.checked });
  app.querySelectorAll('[data-pw]').forEach(b => b.onclick = async () => { const row = b.closest('[data-v]'), v = row?.dataset.v, k = b.dataset.pw;
    let action; if (k === 'rotate') { if (!confirm(t('rotateRoleAsk'))) return; action = { type: 'rotateRoleKey', role: b.dataset.role }; } else if (k === 'reset') { if (!confirm(t('pwResetAsk'))) return; action = { type: 'resetViewers' }; }
    else if (k === 'del') action = { type: 'setViewPassword', view: v, password: '' };
    else { const pw = row.querySelector('input').value; if (pw.length < 4) { alert(t('pwShort')); return; } action = { type: 'setViewPassword', view: v, password: pw }; }
    const r = await act(action); if (!r.ok) alert((await r.json().catch(() => ({}))).error || 'Error'); });
  $('#startAt').onchange = e => act({ type: 'setStart', time: e.target.value });
  if ($('#startDate')) $('#startDate').onchange = e => act({ type: 'setStart', date: e.target.value });
  if ($('#tz')) $('#tz').onchange = e => act({ type: 'setTz', tz: e.target.value });
  if ($('#preShow')) $('#preShow').onchange = e => act({ type: 'setPreShow', on: e.target.checked });
  if ($('#reh')) $('#reh').onchange = e => act({ type: 'setRehearsal', on: e.target.checked });
  app.querySelectorAll('[data-chime]').forEach(i => i.onchange = () => {
    const on = [...app.querySelectorAll('[data-chime]')].filter(x => x.checked).map(x => ({ at: +x.dataset.chime, on: true }));
    act({ type: 'setChimes', chimes: on });
  });
  app.querySelectorAll('[data-sec]').forEach(i => i.onchange = () => {
    const row = i.closest('.hrow');
    // a section can carry a length: the afternoon starts after the break, unless a talk pins its own hour
    const brk = row.querySelector('[data-sec=brk]');
    act({ type: 'setSectionStart', id: row.dataset.id, time: row.querySelector('[data-sec=time]').value, date: row.querySelector('[data-sec=date]').value, brk: brk ? (parseDuration(brk.value) || 0) : undefined });
  });
  if ($('#bshow')) $('#bshow').onchange = e => act({ type: 'blackout', show: e.target.value });
  $('#backupfile').onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    const raw = await f.text();
    let back;
    try { back = readBackup(raw); } // read it here first, so a bad file never leaves this screen
    catch (err) { alert(`${t('backupBad')}\n${backupWhy(err.message)}`); return; }
    const count = x => x.timers.filter(t => !t.heading).length, secs = x => x.timers.filter(t => t.heading).length;
    if (!confirm(`${t('backupAsk')}\n\n${t('backupFrom')} "${back.name}" — ${t('impTalks')}: ${count(back)} · ${t('backupSecs')}: ${secs(back)}\n${t('backupOver')} "${room.name}" — ${t('impTalks')}: ${count(room)} · ${t('backupSecs')}: ${secs(room)}`)) return;
    act({ type: 'restore', data: raw }); // the file as it came, which is what the server checks again
  };
  $('#csvfile').onchange = async e => { const f = e.target.files[0]; if (!f) return; imp.text = (await f.text()).replace(/^\ufeff/, ''); imp.prev = parseRundown(imp.text); imp.ticks = (imp.prev.rows || []).map(() => true); e.target.value = ''; render(); };
  if ($('#impText')) $('#impText').oninput = e => { imp.text = e.target.value; };
  app.querySelectorAll('[data-imp]').forEach(c => c.onchange = () => { imp.ticks[+c.dataset.imp] = c.checked; const b = app.querySelector('[data-a=impadd]'); if (b) { const n = imp.rows = (imp.prev?.rows || []).filter((r, i) => imp.ticks[i]).length; b.textContent = `${t('impAdd')} ${n} ${t('impTalks')}`; b.disabled = !n; } });
  $('#name').onchange = e => act({ type: 'rename', name: e.target.value });
  app.querySelectorAll('[data-qr]').forEach(b => b.onclick = () => drawQr(b, b.closest('.share').querySelector('.qrp')));
  // − / + apply whatever step the menu holds, to the second
  const stepVal = () => +($('#adjStep')?.value || 60);
  const stepLabel = () => ($('#adjStep')?.selectedOptions?.[0]?.textContent || '1 min');
  app.querySelectorAll('.sv').forEach(x => { x.textContent = stepLabel(); });
  if ($('#adjStep')) $('#adjStep').onchange = () => { app.querySelectorAll('.sv').forEach(x => { x.textContent = stepLabel(); }); };
  // (the generic [data-a] handler below owns the click, so adjsel is wired there, not here)
  // Drag the progress bar to jump: while dragging it shows where it would land, and one action sends the jump.
  const prog = $('#prog');
  if (prog) {
    const seekAt = e => {
      const r = prog.getBoundingClientRect(), f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
      const d = display(room, now()), dur = d.timer?.duration || 0;
      if (!dur || d.timer?.mode === 'clock') return null;
      return { f, d, target: Math.round(dur * (d.timer.mode === 'countup' ? f : 1 - f)) };
    };
    const show = (e, commit) => {
      const s = seekAt(e); if (!s) return;
      $('#pg').style.width = (s.f * 100).toFixed(1) + '%';
      const lf = $('#left'); if (lf) lf.textContent = t('seekTo') + ' ' + fmt(s.target * 1000);
      if (commit) { act({ type: 'adjust', seconds: Math.round((s.target * 1000 - s.d.remainingMs) / 1000) }); }
    };
    prog.onpointerdown = e => { seeking = true; prog.setPointerCapture(e.pointerId); show(e, false); };
    prog.onpointermove = e => { if (seeking) show(e, false); };
    prog.onpointerup = e => { if (!seeking) return; show(e, true); seeking = false; };
    prog.onkeydown = e => {
      const d = display(room, now()), dur = d.timer?.duration || 0; if (!dur) return;
      const step = e.shiftKey ? 60 : 10;
      if (e.key === 'ArrowLeft') { act({ type: 'adjust', seconds: d.timer.mode === 'countup' ? -step : step }); e.preventDefault(); }
      if (e.key === 'ArrowRight') { act({ type: 'adjust', seconds: d.timer.mode === 'countup' ? step : -step }); e.preventDefault(); }
    };
  }
  app.querySelectorAll('[data-cname]').forEach(b => b.onclick = () => {
    const row = b.closest('.conn'), cur = (room.conns || []).find(c => c.id === b.dataset.cid);
    const v = prompt(t('connAsk'), cur?.name || '');
    if (v === null) return;
    act({ type: 'nameConn', did: b.dataset.cname, name: v.trim() });
  });
  app.querySelectorAll('[data-cclose]').forEach(b => b.onclick = () => { if (confirm(t('connCloseAsk'))) act({ type: 'closeConn', id: b.dataset.cclose }); });
  app.querySelectorAll('[data-copy]').forEach(b => b.onclick = async () => {
    try { await navigator.clipboard.writeText(b.dataset.copy); } catch { const i = b.closest('.share').querySelector('input'); i.select(); document.execCommand('copy'); }
    b.textContent = t('copied'); setTimeout(() => (b.textContent = t('copy')), 1500);
  });
  app.querySelectorAll('[data-q]').forEach(b => b.onclick = () => act({ type: 'message', text: b.dataset.q, color: b.dataset.k === 'qWrap' ? 'red' : 'yellow', flash: false, visible: true, by: dev }));
  app.querySelectorAll('[data-a]').forEach(b => b.onclick = ev => {
    ev.preventDefault();
    const a = b.dataset.a, id = b.closest('[data-id]')?.dataset.id;
    if (a === 'start') act({ type: 'start' });
    else if (['pause', 'reset', 'next', 'prev'].includes(a)) act({ type: a });
    else if (a === 'adj') act({ type: 'adjust', seconds: +b.dataset.s });
    else if (a === 'adjsel') act({ type: 'adjust', seconds: +b.dataset.sign * stepVal() });
    else if (a === 'startid') act({ type: 'start', id });
    else if (a === 'up') act({ type: 'move', id, dir: -1 });
    else if (a === 'down') act({ type: 'move', id, dir: 1 });
    else if (a === 'del') { if (confirm(t('delAsk'))) act({ type: 'deleteTimer', id }); }
    else if (a === 'add') act({ type: 'addTimer', timer: { title: t('newTalk'), duration: 600 } });
    else if (a === 'backup') {
      const u = URL.createObjectURL(new Blob([JSON.stringify(exportRoom(room), null, 2)], { type: 'application/json' }));
      const l = document.createElement('a'); l.href = u; l.download = (room.name || 'evento').replace(/[^\w-]+/g, '_') + '.timedstage.json'; l.click();
      setTimeout(() => URL.revokeObjectURL(u), 1000);
    }
    else if (a === 'restorefile') { $('#backupfile').click(); }
    else if (a === 'sheetout') {
      const text = toSheet(room);
      const done = () => alert(t('sheetCopied'));
      if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, () => alert(t('sheetCopyBad')));
      else alert(t('sheetCopyBad'));
    }
    else if (a === 'csvout') { const u = URL.createObjectURL(new Blob(['\ufeff' + toCsv(room.timers)], { type: 'text/csv' })); const l = document.createElement('a'); l.href = u; l.download = (room.name || 'event').replace(/[^\w-]+/g, '_') + '.csv'; l.click(); setTimeout(() => URL.revokeObjectURL(u), 1000); }
    else if (a === 'impfile') $('#csvfile').click();
    else if (a === 'impread') { imp.prev = parseRundown(imp.text); imp.ticks = (imp.prev.rows || []).map(() => true); render(); }
    else if (a === 'impadd') {
      const p = imp.prev, rows = (p?.rows || []).filter((r, i) => imp.ticks[i]); if (!rows.length) return;
      imp = { text: '', prev: null, ticks: [] };
      act({ type: 'importTimers', timers: rows });
      // A rundown written with clock times also tells the room when the event starts.
      if (p.eventStart && !room.startAt) act({ type: 'setStart', time: p.eventStart });
    }
    else if (a === 'imppull') {
      const link = ($('#impLink')?.value || '').trim();
      if (!link) { alert(t('impLinkAsk')); return; }
      const b = app.querySelector('[data-a=imppull]'); if (b) { b.disabled = true; b.textContent = t('impPulling'); }
      fetch(`/api/rooms/${parts[1]}/sheet`, { method: 'POST', body: JSON.stringify({ key, link }) })
        .then(x => x.json()).catch(e => ({ error: e.message }))
        .then(r => {
          const b2 = app.querySelector('[data-a=imppull]'); if (b2) { b2.disabled = false; b2.textContent = t('impPull'); }
          if (r.error) { alert(`${t('impPullBad')}\n${r.error}`); return; }
          imp.text = r.text; imp.prev = parseRundown(imp.text); imp.ticks = (imp.prev.rows || []).map(() => true); render();
        });
    }
    else if (a === 'impclear') { imp = { text: '', prev: null, ticks: [] }; render(); }
    else if (a === 'addh') act({ type: 'addHeading', title: t('newSection') })
    else if (a === 'unsched') act({ type: 'schedule', at: null });
    else if (a === 'sched') { const v = prompt(t('schedAsk')); if (v === null) return; const mm = v.match(/^(\d{1,2}):(\d{2})$/);
      if (!v) act({ type: 'schedule', at: null }); else if (mm) { const d = new Date(now()); d.setHours(+mm[1], +mm[2], 0, 0); if (d.getTime() <= now()) d.setDate(d.getDate() + 1); act({ type: 'schedule', id, at: d.getTime() }); } else alert(t('schedBad')); }
    else if (a === 'show') { if (room.blackout?.on && !confirm(t('msgEndsBlackout'))) return; act({ type: 'message', text: $('#mt').value, color: $('#mc').value, flash: $('#mf').checked, visible: true, by: dev }); }
    else if (a === 'hide') act({ type: 'hideMessage' });
    else if (a === 'blackout') act({ type: 'blackout' });
    else if (a === 'undo') act({ type: 'undo' });
    else if (a === 'reh') act({ type: 'setRehearsal', on: false });
  });
  app.querySelectorAll('textarea[data-f=notes]').forEach(i => { i.oninput = () => growNotes(i); });
  app.querySelectorAll('[data-f]').forEach(i => i.onchange = () => {
    const id = i.closest('[data-id]').dataset.id, f = i.dataset.f;
    if (f === 'duration') { const s = parseDuration(i.value); if (s == null) { alert(t('durBad')); render(); return; } return act({ type: 'updateTimer', id, duration: s }); }
    act({ type: 'updateTimer', id, [f]: i.type === 'checkbox' ? i.checked : i.value });
  });
}
