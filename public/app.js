'use strict';
(() => {
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Språk: servern sätter <html lang> utifrån APP_LANG. Texterna skrivs på svenska i koden och slås upp i ordlistan (i18n-en.js).
const DICT = document.documentElement.lang === 'en' && window.I18N_EN ? window.I18N_EN : null;
const tr = (s, v) => { const r = (DICT && DICT[s]) || s; return v ? r.replace(/\{(\w+)\}/g, (m, k) => (k in v ? String(v[k]) : m)) : r; };
const trn = (n, one, other, v) => tr(n === 1 ? one : other, { n, ...v });
const LOCALE = DICT ? 'en-GB' : 'sv-SE';
const DS = DICT?.__DS || ['sön', 'mån', 'tis', 'ons', 'tor', 'fre', 'lör'], DL = DICT?.__DL || ['söndag', 'måndag', 'tisdag', 'onsdag', 'torsdag', 'fredag', 'lördag'];
const MS = DICT?.__MS || ['jan', 'feb', 'mar', 'apr', 'maj', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
const ML = DICT?.__ML || ['januari', 'februari', 'mars', 'april', 'maj', 'juni', 'juli', 'augusti', 'september', 'oktober', 'november', 'december'];
const ZONES = DICT?.__ZONES || ['Kyl & frys', 'Spis & ugn', 'Diskrum', 'Golv & avlopp', 'Ventilation', 'Förråd', 'Allmänt'];
const p2 = (n) => String(n).padStart(2, '0'), cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const ymd = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const parseD = (s) => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, m - 1, d); };
const sod = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addD = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const dim = (y, m) => new Date(y, m + 1, 0).getDate();
const today = () => sod(new Date());
const hm = (d) => `${p2(d.getHours())}:${p2(d.getMinutes())}`;
const fmt = (d) => `${DS[d.getDay()]} ${d.getDate()} ${MS[d.getMonth()]}`;
const ordn = (n) => {
  if (DICT) { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); }
  const a = n % 10, b = n % 100; return n + ((a === 1 || a === 2) && b !== 11 && b !== 12 ? ':a' : ':e');
};
const rel = (d) => { const n = today(), x = sod(d); return +x === +n ? tr('idag {h}', { h: hm(d) }) : +x === +addD(n, -1) ? tr('igår {h}', { h: hm(d) }) : fmt(d); };
const sv = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), LOCALE);
const CHECK = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const VIEWS = ['login', 'setup', 'idag', 'prep', 'rutiner', 'temp', 'admin'];

let tasks = [], done = {}, staff = [], board = null, units = [], temps = {}, prep = [], prepItems = [], me = null, noVolume = false, resetVar = false, pushPeople = 0, setupMode = false, ready = false;
let editing = null, editingS = null, editingU = null, editingPI = null, fixing = null, pin = '', pinBusy = false, delArmed = false;
const fresh = new Set(), busy = new Set(), openSet = new Set(), reopen = new Set();
const isAdmin = () => me?.role === 'admin';
const FEAT = { temp: !document.body.classList.contains('no-temp'), prep: !document.body.classList.contains('no-prep') }; // sätts av servern (DISABLE)
const nameOf = (e) => staff.find((s) => s.id === e?.sid)?.name || e?.by || '';

// ---------- Server ----------
class ApiError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
async function api(method, url, body) {
  let r;
  try {
    r = await fetch(url, { method, credentials: 'same-origin', cache: 'no-store',
      headers: body !== undefined ? { 'Content-Type': 'application/json', 'X-KS': '1' } : { 'X-KS': '1' },
      body: body !== undefined ? JSON.stringify(body) : undefined });
  } catch { throw new ApiError(0, tr('Ingen kontakt med servern. Kontrollera nätet.')); }
  let j = {}; try { j = await r.json(); } catch {}
  if (!r.ok) {
    if (r.status === 401 && me && !url.startsWith('/api/login')) signedOut(tr('Du har loggats ut. Logga in med din kod igen.'));
    throw new ApiError(r.status, j.error || tr('Något gick fel.'));
  }
  return j;
}
const setStatus = (t) => { $('#status').hidden = !t; $('#status').textContent = t || ''; };

let loading = false, again = false;
async function load() {
  if (!me) return;
  if (loading) { again = true; return; }
  loading = true;
  try {
    const s = await api('GET', '/api/state');
    me = s.me; staff = s.staff || []; tasks = s.tasks || []; done = s.done || {}; board = s.board || null; units = s.units || []; temps = s.temps || {}; prep = s.prep || []; prepItems = s.prepItems || []; noVolume = !!s.noVolume; resetVar = !!s.resetVar; pushPeople = s.pushPeople || 0;
    setStatus(''); render(); route();
  } catch (e) { if (e.status !== 401) setStatus(e.message); }
  finally { loading = false; if (again) { again = false; load(); } }
}
let es = null;
function listen() {
  if (es || !window.EventSource) return;
  es = new EventSource('/api/events');
  es.addEventListener('change', () => load());
  es.onopen = () => { if ($('#status').textContent.startsWith(tr('Ingen kontakt'))) setStatus(''); };
  es.onerror = () => { if (es && es.readyState !== 1) setStatus(tr('Ingen kontakt med servern – försöker igen…')); };
}
function unlisten() { if (es) { es.close(); es = null; } }
document.addEventListener('visibilitychange', () => { if (!document.hidden && me) load(); });
setInterval(() => { if (!document.hidden && me) load(); }, 60000);

function signedOut(msg) {
  me = null; unlisten(); tasks = []; done = {}; staff = []; board = null; units = []; temps = {}; prep = []; prepItems = []; noVolume = false; resetVar = false; pin = '';
  for (const d of [$('#dlg'), $('#sdlg'), $('#udlg'), $('#tdlg'), $('#pkdlg'), $('#pidlg'), $('#idlg')]) if (d.open) d.close();
  render(); route(); if (msg) toast(msg);
}
async function act(method, url, body, okMsg) {
  try { const r = await api(method, url, body); if (okMsg) toast(okMsg); return r; }
  catch (e) { if (e.status !== 401) toast(e.message); return null; }
  finally { load(); }
}

// ---------- Schema ----------
const created = (t) => t.created ? sod(new Date(t.created)) : null;
function occursOn(t, d) {
  switch (t.freq) {
    case 'daily': return true;
    case 'weekly': return Array.isArray(t.days) && t.days.includes(d.getDay());
    case 'monthly': return d.getDate() === Math.min(+t.monthday || 1, dim(d.getFullYear(), d.getMonth()));
    case 'once': return t.date === ymd(d);
  }
  return false;
}
function prevOcc(t, d) {
  if (t.freq === 'once') { if (!t.date) return null; const x = parseD(t.date); return x <= d ? x : null; }
  for (let i = 0; i < 62; i++) { const x = addD(d, -i); if (occursOn(t, x)) return x; }
  return null;
}
function nextOcc(t, d) {
  if (t.freq === 'once') { if (!t.date) return null; const x = parseD(t.date); return x >= d ? x : null; }
  for (let i = 0; i < 62; i++) { const x = addD(d, i); if (occursOn(t, x)) return x; }
  return null;
}
const hist = (id) => Array.isArray(done[id]) ? done[id] : [];
const lastE = (id) => { const h = hist(id); return h[h.length - 1] || null; };
function status(t, now) {
  const due = prevOcc(t, now), c = created(t);
  if (!due || (c && due < c)) return { s: 'upcoming' };
  const e = lastE(t.id), l = e ? new Date(e.at) : null;
  if (l && l >= due) return { s: 'done', due, l, e };
  return { s: +due === +now ? 'today' : 'late', due };
}
function rate(t) {
  let n = 0, k = 0; const now = today(), c = created(t), h = hist(t.id).map((e) => new Date(e.at));
  for (let i = 30; i >= 1; i--) {
    const d = addD(now, -i); if ((c && d < c) || !occursOn(t, d)) continue;
    const nx = nextOcc(t, addD(d, 1)), end = nx && nx <= now ? nx : addD(now, 1);
    n++; if (h.some((x) => x >= d && x < end)) k++;
  }
  return { n, k };
}
function when(t) {
  switch (t.freq) {
    case 'daily': return tr('Varje dag');
    case 'weekly': { const d = (Array.isArray(t.days) ? t.days : []).slice().sort((a, b) => (a + 6) % 7 - (b + 6) % 7);
      return d.length === 7 ? tr('Varje dag') : d.length ? tr('Varje {d}', { d: d.map((i) => DS[i]).join(', ') }) : tr('Ingen dag vald'); }
    case 'monthly': return tr('Den {n} varje månad', { n: ordn(+t.monthday || 1) });
    case 'once': return t.date ? tr('En gång, {d}', { d: fmt(parseD(t.date)) }) : tr('En gång');
  }
  return '';
}
const active = () => tasks.filter((t) => t.active !== false);
const isDaily = (t) => t.freq === 'daily' || (t.freq === 'weekly' && t.days?.length === 7);

// ---------- Rendering ----------
const mayDelQ = (t) => !!t.quick && (isAdmin() || t.addedSid === me?.id);
const body = (t) => t.quick
  ? `<p class="how">${esc(tr('Tillagd av {n}, {d}.', { n: t.addedBy || tr('okänd'), d: rel(new Date(t.created)) }))}</p>${mayDelQ(t) ? `<p><button class="btn danger" type="button" data-qdel="${esc(t.id)}">${esc(tr('Ta bort uppgiften'))}</button></p>` : ''}`
  : (t.how ? `<p class="how">${esc(t.how)}</p>` : `<p class="how">${esc(tr('Ingen instruktion ännu.'))}</p>`) + (t.gear ? `<p class="gear">${esc(tr('Medel: {g}', { g: t.gear }))}</p>` : '');
const addedBy = (t) => tr('tillagd av {n}', { n: t.addedBy || tr('okänd') });
const addedTxt = (t) => t.quick ? tr('Tillagd av {n} {h}', { n: t.addedBy || tr('okänd'), h: hm(new Date(t.created)) }) : '';
const det = (key, sum, t) => `<details data-o="${esc(key)}"${openSet.has(key) ? ' open' : ''}><summary>${sum}</summary>${body(t)}</details>`;
function row({ t, s, due, l, e }) {
  const d = s === 'done', mayUndo = d && (e?.sid === me?.id || isAdmin());
  const meta = s === 'late' ? `<span class="fl">${esc(tr('Försenad – skulle gjorts {d}', { d: fmt(due) }))}</span> · ${esc(t.quick ? addedBy(t) : t.zone || tr('Övrigt'))}`
    : d ? `${esc(tr('Klar {h}', { h: hm(l) }))}${nameOf(e) ? ' · ' + esc(nameOf(e)) : ''}${t.quick ? ` <span class="qby">· ${esc(addedBy(t))}</span>` : ''}`
    : t.quick ? esc(addedTxt(t)) : `${esc(t.zone || tr('Övrigt'))} · ${esc(when(t))}`;
  return `<li class="it ${s}${fresh.has(t.id) ? ' new' : ''}"><button class="ck" type="button" data-${d ? 'undo' : 'done'}="${esc(t.id)}" aria-label="${esc(tr(d ? 'Ångra' : 'Bocka av'))}: ${esc(t.title)}"${d && !mayUndo ? ' disabled' : ''}><i>${CHECK}</i></button>${det(t.id, `<b>${esc(t.title)}</b><small>${meta}</small>`, t)}</li>`;
}
function renderIdag() {
  const now = today(), rows = active().map((t) => ({ t, ...status(t, now) })), o = (a, b) => sv(a.t.zone, b.t.zone) || sv(a.t.title, b.t.title);
  const oq = (a, b) => (!!a.t.quick - !!b.t.quick) || (a.t.quick ? new Date(a.t.created) - new Date(b.t.created) : o(a, b)); // extra uppgifter sist, i den ordning de lades till
  const late = rows.filter((r) => r.s === 'late').sort(o), td = rows.filter((r) => r.s === 'today').sort(oq);
  const dn = rows.filter((r) => r.s === 'done' && +sod(r.l) === +now).sort((a, b) => b.l - a.l);
  const left = late.length + td.length, tot = left + dn.length;
  $('#iTitle').textContent = !tot ? tr('Inget att göra idag') : left ? tr('{n} kvar idag', { n: left }) : tr('Allt klart idag');
  $('#iSub').textContent = `${cap(DL[now.getDay()])} ${now.getDate()} ${ML[now.getMonth()]}` + (tot ? ' · ' + tr('{a} av {b} klara', { a: dn.length, b: tot }) : '')
    + (late.length ? ' · ' + trn(late.length, '{n} försenad', '{n} försenade') : '');
  $('#progBar').style.width = tot ? (dn.length / tot * 100) + '%' : '0';
  $('#allBtn').hidden = !td.length;
  $('#todo').innerHTML = [...late, ...td].map(row).join('')
    || `<li class="empty">${esc(tr(!tasks.length ? 'Inga rutiner är upplagda än.' : tot ? 'Allt är avbockat för idag.' : 'Inga rutiner idag.'))}</li>`;
  $('#dnH').hidden = $('#doneList').hidden = !dn.length; $('#doneList').innerHTML = dn.map(row).join('');
  let up = '';
  for (let i = 1; i <= 7; i++) {
    const d = addD(now, i), it = active().filter((t) => !isDaily(t) && occursOn(t, d)).sort((a, b) => sv(a.title, b.title));
    if (it.length) up += `<li class="dh">${esc(i === 1 ? tr('Imorgon, {d}', { d: DL[d.getDay()] }) : cap(DL[d.getDay()]))} ${d.getDate()} ${MS[d.getMonth()]}</li>`
      + it.map((t) => `<li class="ro"><b>${esc(t.title)}</b><small>${esc(t.zone || tr('Övrigt'))}</small></li>`).join('');
  }
  $('#upH').hidden = $('#up').hidden = !up; $('#up').innerHTML = up;
  const m = board?.text ? String(board.text) : '';
  $('#msg').hidden = !m; $('#msgText').textContent = m;
  $('#msgAt').textContent = m && board.at ? `${board.by ? tr('Från {n}', { n: board.by }) + ' · ' : ''}${rel(new Date(board.at))}` : '';
}
function renderRutiner() {
  const fixed = active().filter((t) => !t.quick);
  const zones = [...new Set(fixed.map((t) => t.zone || tr('Övrigt')))].sort(sv);
  $('#ref').innerHTML = zones.map((z) => {
    const ts = fixed.filter((t) => (t.zone || tr('Övrigt')) === z).sort((a, b) => sv(a.title, b.title));
    return `<div class="zh"><h2>${esc(z)}</h2><span>${esc(tr('{n} st', { n: ts.length }))}</span></div><ul class="list">${ts.map((t) => {
      const e = lastE(t.id), last = e ? rel(new Date(e.at)) + (nameOf(e) ? ' · ' + nameOf(e) : '') : tr('aldrig');
      return `<li class="it ref">${det('r' + t.id, `<b>${esc(t.title)}</b><small>${esc(when(t))} · ${esc(tr('Senast: {d}', { d: last }))}</small>`, t)}</li>`;
    }).join('')}</ul>`;
  }).join('') || `<ul class="list"><li class="empty">${esc(tr('Inga rutiner är upplagda än.'))}</li></ul>`;
}
function renderAdmin() {
  if (!isAdmin()) return;
  const now = today(), rows = active().map((t) => ({ t, ...status(t, now) }));
  const left = rows.filter((r) => r.s === 'today' || r.s === 'late').length, late = rows.filter((r) => r.s === 'late').length;
  const dn = rows.filter((r) => r.s === 'done' && +sod(r.l) === +now).length;
  let N = 0, K = 0; const rt = {};
  for (const t of active()) { const r = rate(t); rt[t.id] = r; N += r.n; K += r.k; }
  $('#adTitle').textContent = staff.length < 2 ? tr('Lägg upp personalen') : !tasks.length ? tr('Lägg till din första rutin')
    : late ? tr('{a}, {b} kvar idag', { a: trn(late, '{n} försenad', '{n} försenade'), b: left }) : left ? trn(left, '{n} rutin kvar idag', '{n} rutiner kvar idag') : tr('Allt klart idag');
  $('#figs').innerHTML = [[left, tr('kvar idag')], [late, tr(late === 1 ? 'försenad' : 'försenade'), 'late'], [dn, tr('klara idag')],
    [N ? Math.round(K / N * 100) + ' %' : '–', N ? tr('utfört senaste 30 d ({k} av {n})', { k: K, n: N }) : tr('utfört senaste 30 d')]]
    .map(([v, l, c]) => `<div class="fg ${c && v ? c : ''}"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join('');
  $('#tbody').innerHTML = tasks.filter((t) => !t.quick).sort((a, b) => sv(a.zone, b.zone) || sv(a.title, b.title)).map((t) => {
    const e = lastE(t.id), r = rt[t.id] || rate(t), off = t.active === false;
    return `<tr class="${off ? 'off' : ''}"><td><b>${esc(t.title)}</b><small>${esc(t.zone || tr('Övrigt'))}</small></td><td>${esc(when(t))}${off ? `<small>${esc(tr('Pausad'))}</small>` : ''}</td>`
      + `<td class="nw">${e ? esc(rel(new Date(e.at))) + (nameOf(e) ? `<small>${esc(nameOf(e))}</small>` : '') : esc(tr('Aldrig'))}</td>`
      + `<td class="num">${r.n ? Math.round(r.k / r.n * 100) + ' %' : '–'}${r.n ? `<small>${esc(tr('{k} av {n}', { k: r.k, n: r.n }))}</small>` : ''}</td>`
      + `<td class="acts"><button class="btn" type="button" data-edit="${esc(t.id)}">${esc(tr('Ändra'))}</button><button class="btn" type="button" data-toggle="${esc(t.id)}">${esc(tr(off ? 'Aktivera' : 'Pausa'))}</button></td></tr>`;
  }).join('') || `<tr><td colspan="5">${esc(tr('Inga rutiner ännu – tryck Ny rutin.'))}</td></tr>`;
  const since = addD(now, -30), cnt = {};
  for (const id in done) for (const e of hist(id)) if (e.sid && new Date(e.at) >= since) cnt[e.sid] = (cnt[e.sid] || 0) + 1;
  $('#sbody').innerHTML = staff.slice().sort((a, b) => sv(a.name, b.name)).map((s) => `<tr><td><b>${esc(s.name)}</b><small>${esc(tr(s.role === 'admin' ? 'Admin' : 'Personal'))}${me?.id === s.id ? ' · ' + esc(tr('du')) : ''}</small></td><td class="num">${cnt[s.id] || 0}</td><td class="acts"><button class="btn" type="button" data-staff="${esc(s.id)}">${esc(tr('Ändra'))}</button></td></tr>`).join('');
  const log = tasks.flatMap((t) => hist(t.id).map((e) => ({ t, e, d: new Date(e.at) }))).sort((a, b) => b.d - a.d).slice(0, 20);
  $('#log').innerHTML = log.map(({ t, e, d }) => `<li><time>${esc(rel(d))}</time><span>${esc(t.title)}</span><b>${esc(nameOf(e))}</b></li>`).join('') || `<li class="empty">${esc(tr('Inget avbockat ännu.'))}</li>`;
  $('#zoneList').innerHTML = [...new Set([...ZONES, ...tasks.map((t) => t.zone).filter(Boolean)])].map((z) => `<option value="${esc(z)}">`).join('');
  if (document.activeElement !== $('#msgIn') && !$('#msgIn').dataset.dirty) $('#msgIn').value = board?.text || '';
}
// ---------- Prep ----------
const XICON = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>';
function prow(x) {
  const d = !!x.done, who = d ? x.done.by : x.by;
  const meta = d ? `${tr('Klar {h}', { h: hm(new Date(x.done.at)) })}${who ? ' · ' + who : ''}` : `${who ? who + ', ' : ''}${rel(new Date(x.at))}`;
  return `<li class="it pr${d ? ' done' : ''}${fresh.has('p' + x.id) ? ' new' : ''}">`
    + `<button class="ck" type="button" data-p${d ? 'undo' : 'done'}="${esc(x.id)}" aria-label="${esc(tr(d ? 'Ångra' : 'Klart'))}: ${esc(x.text)}"><i>${CHECK}</i></button>`
    + `<div class="pt"><b>${esc(x.text)}${x.qty ? `<span class="pq">${esc(x.qty)}</span>` : ''}</b><small>${esc(meta)}</small></div>`
    + `<button class="px" type="button" data-pdel="${esc(x.id)}" aria-label="${esc(tr('Ta bort'))}: ${esc(x.text)}">${XICON}</button></li>`;
}
function renderPrep() {
  const open = prep.filter((x) => !x.done).sort((a, b) => new Date(a.at) - new Date(b.at));
  const dn = prep.filter((x) => x.done).sort((a, b) => new Date(b.done.at) - new Date(a.done.at));
  $('#pTitle').textContent = open.length ? tr('{n} att preppa', { n: open.length }) : tr('Inget att preppa');
  $('#pSub').textContent = (dn.length ? tr('{n} klart idag', { n: dn.length }) + ' · ' : '') + tr('Alla kan lägga till, bocka av och ta bort.');
  $('#plist').innerHTML = open.map(prow).join('') || `<li class="empty">${esc(tr(dn.length ? 'Allt är preppat.' : 'Listan är tom. Skriv in det som ska preppas ovan.'))}</li>`;
  $('#pDoneH').hidden = $('#pdone').hidden = !dn.length; $('#pdone').innerHTML = dn.map(prow).join('');
  const has = prepItems.length > 0;
  $('#pPick').hidden = !has; $('#pAddBtn').classList.toggle('pri', !has); $('#pHint').hidden = has || !isAdmin();
  $('#pText').placeholder = tr(has ? 'Eller skriv något annat…' : 'Vad ska preppas? T.ex. Skär lök');
}
const piSorted = () => prepItems.slice().sort((a, b) => sv(a.category || '\uffff', b.category || '\uffff') || String(a.name).localeCompare(String(b.name), LOCALE, { numeric: true }));
const piCats = () => [...new Set(prepItems.map((x) => x.category).filter(Boolean))].sort(sv);
function renderPrepItemsAdmin() {
  $('#pibody').innerHTML = piSorted().map((x) => `<tr><td><b>${esc(x.name)}</b>${x.category || x.qty ? `<small>${esc([x.category, x.qty].filter(Boolean).join(' · '))}</small>` : ''}</td>`
    + `<td class="acts"><button class="btn" type="button" data-piedit="${esc(x.id)}">${esc(tr('Ändra'))}</button></td></tr>`).join('')
    || `<tr><td colspan="2">${esc(tr('Prep-listan är tom – tryck Ny prep.'))}</td></tr>`;
  $('#pcatList').innerHTML = piCats().map((c) => `<option value="${esc(c)}">`).join('');
}

// ---------- Temperaturer ----------
const KIND = { kyl: tr('Kyl'), frys: tr('Frys') };
const tf = (v, plus) => (v < 0 ? '−' : plus && v > 0 ? '+' : '') + Math.abs(v).toLocaleString(LOCALE, { maximumFractionDigits: 1 }) + ' °C';
const thist = (id) => Array.isArray(temps[id]) ? temps[id] : [];
const tlast = (id) => { const h = thist(id); return h[h.length - 1] || null; };
const limOf = (e, u) => typeof e?.lim === 'number' ? e.lim : u.max;
const over = (e, u) => !!e && e.v > limOf(e, u);
const isToday = (e) => !!e && +sod(new Date(e.at)) === +today();
const uSorted = () => units.slice().sort((a, b) => String(a.name).localeCompare(String(b.name), LOCALE, { numeric: true }));
const mayFix = (e) => !!e && (isAdmin() || (e.sid === me?.id && Date.now() - new Date(e.at) < 864e5));
const noteTxt = (e) => (e.noteBy ? tr('Åtgärd ({n})', { n: e.noteBy }) : tr('Åtgärd')) + ': ' + e.note;
const limTxt = (u) => tr('{k} · högst {v}', { k: KIND[u.kind] || KIND.kyl, v: tf(u.max, true) });
function tempSummary() {
  const list = uSorted(), left = list.filter((u) => !isToday(tlast(u.id))), bad = list.filter((u) => over(tlast(u.id), u));
  return { list, left, bad };
}
function uHead(u) {
  const e = tlast(u.id), d = e && new Date(e.at);
  const right = !e ? `<div class="tv none">${esc(tr('Ej kollad'))}<small>${esc(tr('Aldrig mätt'))}</small></div>`
    : !isToday(e) ? `<div class="tv none">${esc(tr('Ej kollad idag'))}<small>${esc(tr('Senast {v}, {d}', { v: tf(e.v), d: rel(d) }))}</small></div>`
    : `<div class="tv ${over(e, u) ? 'bad' : 'ok'}">${esc(tf(e.v))}<small>${esc(hm(d))}${nameOf(e) ? ' · ' + esc(nameOf(e)) : ''}</small></div>`;
  return `<div class="tn"><b>${esc(u.name)}</b><small>${esc(limTxt(u))}</small></div>${right}`;
}
function uExtra(u) {
  const e = tlast(u.id);
  if (!over(e, u)) return e?.note && isToday(e) ? `<p class="tnote">${esc(noteTxt(e))}</p>` : '';
  const warn = `<p class="tnote bad">${esc(tr('Över gränsen {v}', { v: tf(limOf(e, u), true) }) + (isToday(e) ? '' : ' ' + tr('vid senaste mätningen'))
    + ' – ' + tr(e.note ? 'mät igen.' : 'mät igen och säg till ansvarig.'))}</p>`;
  return warn + (e.note ? `<p class="tnote">${esc(noteTxt(e))}</p>` : mayFix(e) ? `<button class="btn tfix" type="button" data-note="${esc(u.id)}" data-rid="${esc(e.id)}">${esc(tr('Skriv åtgärd'))}</button>` : '');
}
let tKey = '';
function renderTemp() {
  const { list, left, bad } = tempSummary(), ul = $('#tlist');
  $('#tTitle').textContent = !list.length ? tr('Temperaturer') : left.length ? tr('{n} kvar att kolla idag', { n: left.length }) : tr('Allt kollat idag');
  $('#tSub').textContent = !list.length ? '' : tr('{a} av {b} kollade idag', { a: list.length - left.length, b: list.length }) + (bad.length ? ' · ' + tr('{n} över gränsen', { n: bad.length }) : '')
    + ' · ' + tr('Varje kyl och frys mäts en gång om dagen.');
  // Bygg bara om formulären när kylarna ändras, så att det man håller på att skriva inte försvinner vid live-uppdateringar.
  const key = list.map((u) => [u.id, u.name, u.kind, u.max].join('~')).join('|') + '#' + isAdmin();
  if (key !== tKey) {
    const keep = {};
    for (const f of ul.querySelectorAll('form[data-unit]')) keep[f.dataset.unit] = [f.elements.v.value, f.querySelector('.sign').dataset.s];
    ul.innerHTML = list.map((u) => {
      const neg = keep[u.id] ? keep[u.id][1] === '-' : u.kind === 'frys' || u.max < 0;
      return `<li class="tu" data-u="${esc(u.id)}"><div class="tuh"></div><div class="tx"></div>`
        + `<form class="tf" data-unit="${esc(u.id)}" novalidate>${signBtn(neg)}`
        + `<input name="v" inputmode="decimal" autocomplete="off" maxlength="6" placeholder="${esc(tr('Temperatur'))}" aria-label="${esc(tr('Temperatur i {n}', { n: u.name }))}" value="${esc(keep[u.id]?.[0] || '')}">`
        + `<span class="deg" aria-hidden="true">°C</span><button class="btn pri">${esc(tr('Spara'))}</button></form></li>`;
    }).join('') || `<li class="empty">${esc(tr('Inga kylar eller frysar är upplagda än.') + (isAdmin() ? ' ' + tr('Lägg till dem under Admin.') : ''))}</li>`;
    tKey = key;
  }
  for (const li of ul.querySelectorAll('li[data-u]')) {
    const u = units.find((x) => x.id === li.dataset.u); if (!u) continue;
    const e = tlast(u.id), f = li.querySelector('form'), typing = f.elements.v.value || document.activeElement === f.elements.v;
    const closed = isToday(e) && !over(e, u) && !reopen.has(u.id) && !typing; // kollad idag och OK: inget mer att göra
    li.classList.toggle('closed', closed);
    li.querySelector('.tuh').innerHTML = uHead(u);
    li.querySelector('.tx').innerHTML = uExtra(u) + (closed ? `<button class="btn again" type="button" data-again="${esc(u.id)}">${esc(tr('Mät igen'))}</button>` : '');
  }
  const log = list.flatMap((u) => thist(u.id).map((e) => ({ u, e, d: new Date(e.at) }))).sort((a, b) => b.d - a.d).slice(0, 25);
  $('#tlogH').hidden = $('#tlog').hidden = !log.length;
  $('#tlog').innerHTML = log.map(({ u, e, d }) => `<li><time>${esc(rel(d))}</time><span>${esc(u.name)} · <em class="${over(e, u) ? 'bad' : ''}">${esc(tf(e.v))}</em>`
    + `${e.note ? `<small>${esc(noteTxt(e))}</small>` : ''}</span><b>${esc(nameOf(e))}</b></li>`).join('');
}
const signBtn = (neg) => `<button type="button" class="sign" data-s="${neg ? '-' : '+'}" aria-label="${esc(tr(neg ? 'Minusgrader – tryck för att byta' : 'Plusgrader – tryck för att byta'))}">${neg ? '−' : '+'}</button>`;
function renderNudge() {
  const { list, left, bad } = tempSummary(), n = $('#tNudge');
  n.hidden = !list.length || (!left.length && !bad.length); n.classList.toggle('bad', !!bad.length);
  $('#tNudgeT').textContent = bad.length ? tr('{u}: över gränsen – mät igen', { u: bad.map((u) => u.name).join(', ') }) + (left.length ? ' · ' + tr('{n} kvar att kolla', { n: left.length }) : '')
    : tr('Temperaturer: {a} av {b} kvar att kolla idag', { a: left.length, b: list.length });
}
function uRate(u) { // hur många av de senaste 30 dagarna (före idag) kylen kollades
  let n = 0, k = 0; const now = today(), c = u.created ? sod(new Date(u.created)) : null;
  const days = new Set(thist(u.id).map((e) => ymd(new Date(e.at))));
  for (let i = 30; i >= 1; i--) { const d = addD(now, -i); if (c && d < c) continue; n++; if (days.has(ymd(d))) k++; }
  return { n, k };
}
function renderUnitsAdmin() {
  $('#ubody').innerHTML = uSorted().map((u) => {
    const e = tlast(u.id), r = uRate(u);
    return `<tr><td><b>${esc(u.name)}</b><small>${esc(limTxt(u))}</small></td>`
      + `<td>${e ? `<span class="${over(e, u) ? 'fl' : ''}">${esc(tf(e.v))}</span><small>${esc(rel(new Date(e.at)))}${nameOf(e) ? ' · ' + esc(nameOf(e)) : ''}</small>` : esc(tr('Aldrig'))}</td>`
      + `<td class="num">${r.n ? Math.round(r.k / r.n * 100) + ' %' : '–'}${r.n ? `<small>${esc(tr('{k} av {n} dagar', { k: r.k, n: r.n }))}</small>` : ''}</td>`
      + `<td class="acts"><button class="btn" type="button" data-uedit="${esc(u.id)}">${esc(tr('Ändra'))}</button></td></tr>`;
  }).join('') || `<tr><td colspan="4">${esc(tr('Inga kylar eller frysar ännu – tryck Ny kyl/frys.'))}</td></tr>`;
}

function render() {
  if (me) { renderIdag(); renderNudge(); renderPrep(); renderRutiner(); renderTemp(); if (isAdmin()) { renderUnitsAdmin(); renderPrepItemsAdmin(); } renderAdmin(); }
  renderPush();
  $('#warn').hidden = !(me && isAdmin() && noVolume); $('#warnReset').hidden = !(me && isAdmin() && resetVar);
  $('#who').hidden = !me; $('#whoName').textContent = me?.name || ''; $('#navAdmin').hidden = !isAdmin(); $('#navTemp').hidden = !FEAT.temp || !(units.length || isAdmin()); $('#navPrep').hidden = !FEAT.prep; $('#nav').hidden = !me;
}
function route() {
  if (!ready) { for (const k of VIEWS) $('#v-' + k).hidden = true; return; }
  let v = location.hash.slice(1);
  if (!['idag', 'prep', 'rutiner', 'temp', 'admin'].includes(v) || (v === 'temp' && !FEAT.temp) || (v === 'prep' && !FEAT.prep)) v = 'idag';
  if (!me) v = setupMode ? 'setup' : 'login';
  else if (v === 'admin' && !isAdmin()) v = 'idag';
  for (const k of VIEWS) $('#v-' + k).hidden = k !== v;
  for (const a of $('#nav').children) a.dataset.v === v ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current');
}
addEventListener('hashchange', () => { route(); scrollTo(0, 0); });

let tT;
function toast(msg, act, fn, ms) {
  const el = $('#toast'); el.replaceChildren();
  const s = document.createElement('span'); s.textContent = msg; el.append(s);
  if (fn) { const b = document.createElement('button'); b.className = 'btn'; b.type = 'button'; b.textContent = act; b.onclick = () => { el.classList.remove('on'); fn(); }; el.append(b); }
  el.classList.add('on'); clearTimeout(tT); tT = setTimeout(() => el.classList.remove('on'), ms || (fn ? 7000 : 3500));
}

// ---------- Inloggning ----------
function drawDots() { [...$('#dots').children].forEach((d, i) => d.classList.toggle('on', i < pin.length)); }
function press(k) {
  if (pinBusy) return;
  if (k === 'clear') pin = ''; else if (k === 'del') pin = pin.slice(0, -1); else if (pin.length < 4) pin += k;
  $('#perr').textContent = ''; drawDots();
  if (pin.length === 4) submitPin();
}
async function submitPin() {
  pinBusy = true; $('#dots').classList.add('busy');
  try {
    const r = await api('POST', '/api/login', { code: pin });
    me = r.me; setupMode = false;
    if (location.hash !== '#idag') history.replaceState(null, '', '#idag');
    await load(); listen(); syncPush(); toast(tr('Inloggad som {n}', { n: me.name }));
  } catch (e) {
    const d = $('#dots'); d.classList.remove('bad'); void d.offsetWidth; d.classList.add('bad');
    $('#perr').textContent = e.message;
  } finally { pin = ''; drawDots(); pinBusy = false; $('#dots').classList.remove('busy'); }
}
$('#pad').addEventListener('click', (e) => { const b = e.target.closest('button[data-k]'); if (b) press(b.dataset.k); });
document.addEventListener('keydown', (e) => {
  if ($('#v-login').hidden || e.target.closest('input,textarea,select,dialog')) return;
  if (/^\d$/.test(e.key)) press(e.key); else if (e.key === 'Backspace') press('del');
});
$('#setupForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const r = await api('POST', '/api/setup', { name: $('#suName').value, code: $('#suCode').value.trim() });
    me = r.me; setupMode = false; await load(); listen(); syncPush();
    location.hash = '#admin'; toast(tr('Klart! Lägg nu upp personalen.'));
  } catch (err) { $('#suErr').textContent = err.message; $('#suErr').hidden = false; }
});
$('#logout').onclick = async () => {
  try { const sub = await swReg?.pushManager.getSubscription(); if (sub) await api('POST', '/api/push/unsubscribe', { endpoint: sub.endpoint }); } catch {}
  try { await api('POST', '/api/logout'); } catch {}
  signedOut(tr('Du är utloggad'));
};

// ---------- Avbockning ----------
async function markDone(id) {
  if (busy.has(id) || !me) return;
  busy.add(id); fresh.add(id); setTimeout(() => fresh.delete(id), 1200);
  (done[id] || (done[id] = [])).push({ at: new Date().toISOString(), sid: me.id, by: me.name }); render();
  await act('POST', `/api/tasks/${encodeURIComponent(id)}/done`);
  busy.delete(id);
}
async function undo(id) {
  if (busy.has(id) || !me) return;
  busy.add(id); hist(id).pop(); render();
  await act('POST', `/api/tasks/${encodeURIComponent(id)}/undo`);
  busy.delete(id);
}

async function markAll() { // dagens rutiner (inte försenade) i ett tryck – kan ångras
  if (!me || busy.has('all')) return;
  const now = today(), ids = active().map((t) => ({ t, ...status(t, now) })).filter((r) => r.s === 'today').map((r) => r.t.id);
  if (!ids.length) return;
  busy.add('all');
  const at = new Date().toISOString();
  for (const id of ids) { (done[id] || (done[id] = [])).push({ at, sid: me.id, by: me.name }); fresh.add(id); setTimeout(() => fresh.delete(id), 1200); }
  render();
  try {
    const r = await api('POST', '/api/tasks/done', { ids });
    toast(trn(r.done, '{n} rutin är avbockad', '{n} rutiner är avbockade'), tr('Ångra'),
      () => act('POST', '/api/tasks/undo', { ids, at: r.at }, tr('Avbockningarna är ångrade')), 8000);
  } catch (e) { if (e.status !== 401) toast(e.message); }
  finally { busy.delete('all'); load(); }
}

$('#allBtn').onclick = markAll;
$('#qForm').addEventListener('submit', async (e) => { // extra uppgift för idag – alla kan lägga till
  e.preventDefault();
  const title = $('#qText').value.trim();
  if (!title) { toast(tr('Skriv vad som ska göras.')); $('#qText').focus(); return; }
  if ($('#qForm').dataset.busy) return; $('#qForm').dataset.busy = '1';
  try {
    const r = await api('POST', '/api/tasks/quick', { title, date: ymd(today()) });
    $('#qText').value = ''; tasks.push(r.task); fresh.add(r.task.id); setTimeout(() => fresh.delete(r.task.id), 1200); render();
  } catch (err) { if (err.status !== 401) toast(err.message); }
  finally { delete $('#qForm').dataset.busy; load(); }
});

// ---------- Rutiner (admin) ----------
const dlg = $('#dlg'), sdlg = $('#sdlg');
const show = (d) => d.showModal ? d.showModal() : d.setAttribute('open', '');
const hide = (d) => d.close ? d.close() : d.removeAttribute('open');
$('#fDays').innerHTML = [1, 2, 3, 4, 5, 6, 0].map((i) => `<label><input type="checkbox" value="${i}"><span>${cap(DS[i])}</span></label>`).join('');
function freqUI() { const f = $('#fFreq').value; $('#fDaysW').hidden = f !== 'weekly'; $('#fMdW').hidden = f !== 'monthly'; $('#fDateW').hidden = f !== 'once'; }
$('#fFreq').addEventListener('change', freqUI);
function openForm(id) {
  const t = id ? tasks.find((x) => x.id === id) : null; editing = t ? t.id : null;
  $('#fTitle').textContent = tr(t ? 'Ändra rutin' : 'Ny rutin'); $('#fName').value = t?.title || ''; $('#fZone').value = t?.zone || '';
  $('#fFreq').value = t?.freq || 'weekly'; const ds = t?.days || [new Date().getDay()];
  for (const c of $('#fDays').querySelectorAll('input')) c.checked = ds.includes(+c.value);
  $('#fMd').value = t?.monthday || 1; $('#fDate').value = t?.date || ymd(today()); $('#fHow').value = t?.how || ''; $('#fGear').value = t?.gear || '';
  $('#fAct').checked = t ? t.active !== false : true; $('#fErr').hidden = true; $('#fDel').hidden = !t; freqUI(); show(dlg); $('#fName').focus();
}
$('#fCancel').onclick = () => hide(dlg);
$('#newBtn').onclick = () => openForm(null);
$('#f').addEventListener('submit', async (e) => {
  e.preventDefault();
  const data = { title: $('#fName').value, zone: $('#fZone').value, freq: $('#fFreq').value,
    days: [...$('#fDays').querySelectorAll('input:checked')].map((c) => +c.value), monthday: $('#fMd').value, date: $('#fDate').value,
    how: $('#fHow').value, gear: $('#fGear').value, active: $('#fAct').checked };
  try {
    await api(editing ? 'PUT' : 'POST', editing ? `/api/tasks/${encodeURIComponent(editing)}` : '/api/tasks', data);
    hide(dlg); toast(tr(editing ? 'Rutinen är uppdaterad' : 'Rutinen är tillagd')); load();
  } catch (err) { if (err.status !== 401) { $('#fErr').textContent = err.message; $('#fErr').hidden = false; } }
});
$('#fDel').onclick = async () => {
  const id = editing, t = tasks.find((x) => x.id === id); if (!t) return; hide(dlg);
  if (await act('DELETE', `/api/tasks/${encodeURIComponent(id)}`))
    toast(tr('”{n}” raderades', { n: t.title }), tr('Ångra'), () => act('POST', `/api/tasks/${encodeURIComponent(id)}/restore`, undefined, tr('Rutinen är återställd')));
};

// ---------- Importera rutiner (admin) ----------
const idlg = $('#idlg');
let parsed = [];
const tKeyOf = (t) => `${t.title}|${t.zone}`.toLowerCase();
function preview() {
  const r = window.parseRoutines($('#iText').value, { defaultZone: tr('Veckorutiner') }), have = new Set(tasks.map(tKeyOf));
  parsed = r.tasks; const newOnes = parsed.filter((t) => !have.has(tKeyOf(t)));
  const zones = [...new Set(parsed.map((t) => t.zone))];
  $('#iPrev').hidden = !parsed.length && !r.ignored.length;
  $('#iText').rows = $('#iPrev').hidden ? 9 : 3; // gör plats för förhandsvisningen så att knappen syns
  $('#iPrev').innerHTML = (parsed.length ? `<p>${esc(trn(parsed.length, '{n} rutin hittades', '{n} rutiner hittades')
      + (parsed.length - newOnes.length ? ' – ' + tr('{n} finns redan och hoppas över', { n: parsed.length - newOnes.length }) : ''))}</p>` : '')
    + zones.map((z) => `<div class="izh">${esc(z)}</div><ul>${parsed.filter((t) => t.zone === z).map((t) => `<li class="${have.has(tKeyOf(t)) ? 'dup' : ''}">`
      + `<b>${esc(t.title)}</b><small>${esc(when(t))}${have.has(tKeyOf(t)) ? ' · ' + esc(tr('finns redan')) : ''}</small>${t.how ? `<small>${esc(t.how)}</small>` : ''}</li>`).join('')}</ul>`).join('')
    + (r.ignored.length ? `<p class="warn">${esc(tr('Hoppas över (står före första veckodagen):'))} ${esc(r.ignored.join(' / '))}</p>` : '');
  $('#iGo').disabled = !newOnes.length;
  $('#iGo').textContent = newOnes.length ? trn(newOnes.length, 'Importera {n} rutin', 'Importera {n} rutiner') : tr('Importera');
}
$('#impBtn').onclick = () => { $('#iText').value = ''; $('#iErr').hidden = true; preview(); show(idlg); $('#iText').focus(); };
$('#iCancel').onclick = () => hide(idlg);
$('#iText').addEventListener('input', preview);
$('#if').addEventListener('submit', async (e) => {
  e.preventDefault(); if (!parsed.length) return;
  $('#iGo').disabled = true;
  try {
    const r = await api('POST', '/api/tasks/import', { tasks: parsed });
    hide(idlg); load();
    toast(trn(r.created, '{n} rutin är importerad', '{n} rutiner är importerade') + (r.skipped ? ' ' + tr('({n} fanns redan)', { n: r.skipped }) : ''), undefined, undefined, 6000);
  } catch (err) { if (err.status !== 401) { $('#iErr').textContent = err.message; $('#iErr').hidden = false; } preview(); }
});

// ---------- Personal (admin) ----------
function openStaff(id) {
  const s = id ? staff.find((x) => x.id === id) : null; editingS = s ? s.id : null; delArmed = false;
  $('#sTitle').textContent = tr(s ? 'Ändra person' : 'Ny person'); $('#sName').value = s?.name || ''; $('#sPin').value = '';
  $('#sPinL').textContent = tr(s ? 'Ny kod, 4 siffror (lämna tomt för att behålla)' : 'Kod, 4 siffror');
  $('#sRole').value = s?.role || 'staff'; $('#sErr').hidden = true; $('#sDel').hidden = !s; $('#sDel').textContent = tr('Ta bort');
  show(sdlg); $('#sName').focus();
  if (!s) randomCode();
}
async function randomCode() { try { $('#sPin').value = (await api('GET', '/api/staff/new-code')).code; } catch (e) { if (e.status !== 401) toast(e.message); } }
$('#sRand').onclick = randomCode;
$('#sCancel').onclick = () => hide(sdlg);
$('#newStaff').onclick = () => openStaff(null);
$('#copyLink').onclick = async () => { // appens adress, att skicka till personalen
  const url = location.origin + '/';
  let ok = false;
  try { await navigator.clipboard.writeText(url); ok = true; }
  catch { // reserv för webbläsare utan urklippsstöd
    const ta = document.createElement('textarea'); ta.value = url; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;opacity:0';
    document.body.append(ta); ta.select(); try { ok = document.execCommand('copy'); } catch {} ta.remove();
  }
  toast(tr(ok ? 'Länken är kopierad: {u}' : 'Kunde inte kopiera. Länken är: {u}', { u: url }), undefined, undefined, ok ? 5000 : 15000);
};
$('#sf').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('#sName').value.trim(), code = $('#sPin').value.trim(), data = { name, role: $('#sRole').value };
  if (code || !editingS) data.code = code;
  try {
    await api(editingS ? 'PUT' : 'POST', editingS ? `/api/staff/${encodeURIComponent(editingS)}` : '/api/staff', data);
    hide(sdlg); load();
    toast(code ? tr('Sparat. {n} loggar in med koden {c}.', { n: name, c: code }) : tr('Sparat.'), undefined, undefined, code ? 15000 : 3500);
  } catch (err) { if (err.status !== 401) { $('#sErr').textContent = err.message; $('#sErr').hidden = false; } }
});
$('#sDel').onclick = async () => {
  const s = staff.find((x) => x.id === editingS); if (!s) return;
  if (!delArmed) { delArmed = true; $('#sDel').textContent = tr('Tryck igen för att ta bort'); return; }
  try { await api('DELETE', `/api/staff/${encodeURIComponent(s.id)}`); hide(sdlg); toast(tr('{n} är borttagen', { n: s.name })); load(); }
  catch (err) { if (err.status !== 401) { $('#sErr').textContent = err.message; $('#sErr').hidden = false; } }
};

// ---------- Meddelande (admin) ----------
$('#msgIn').addEventListener('input', (e) => { e.target.dataset.dirty = '1'; });
$('#msgForm').addEventListener('submit', async (e) => {
  e.preventDefault(); const text = $('#msgIn').value.trim();
  const notify = !!text && $('#msgPush').checked;
  const r = await act('PUT', '/api/board', { text, notify });
  if (!r) return;
  delete $('#msgIn').dataset.dirty;
  toast(!text ? tr('Meddelandet är borttaget') : tr('Meddelandet visas nu för alla') + (r.push?.sent ? ' · ' + trn(r.push.sent, 'skickat som notis till {n} enhet', 'skickat som notis till {n} enheter') : ''), undefined, undefined, 6000);
});
$('#msgClear').onclick = async () => {
  $('#msgIn').value = '';
  if (await act('PUT', '/api/board', { text: '' }, tr('Meddelandet är borttaget'))) delete $('#msgIn').dataset.dirty;
};

// ---------- Prep: händelser ----------
const pUrl = (id, a) => `/api/prep/${encodeURIComponent(id)}` + (a ? '/' + a : '');
$('#pForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('#pText').value.trim(), qty = $('#pQty').value.trim();
  if (!text) { toast(tr('Skriv vad som ska preppas.')); $('#pText').focus(); return; }
  if ($('#pForm').dataset.busy) return; $('#pForm').dataset.busy = '1';
  try {
    const r = await api('POST', '/api/prep', { text, qty });
    $('#pText').value = ''; $('#pQty').value = ''; $('#pText').focus();
    fresh.add('p' + r.item.id); setTimeout(() => fresh.delete('p' + r.item.id), 1200);
    prep.push(r.item); render();
  } catch (err) { if (err.status !== 401) toast(err.message); }
  finally { delete $('#pForm').dataset.busy; load(); }
});
$('#v-prep').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-pdone],button[data-pundo],button[data-pdel]'); if (!b || !me) return;
  const d = b.dataset, id = d.pdone || d.pundo || d.pdel, x = prep.find((y) => y.id === id); if (!x || busy.has('p' + id)) return;
  busy.add('p' + id);
  if (d.pdone) { x.done = { at: new Date().toISOString(), sid: me.id, by: me.name }; fresh.add('p' + id); setTimeout(() => fresh.delete('p' + id), 1200); render(); await act('POST', pUrl(id, 'done')); }
  else if (d.pundo) { delete x.done; render(); await act('POST', pUrl(id, 'undo')); }
  else {
    prep = prep.filter((y) => y !== x); render();
    if (await act('DELETE', pUrl(id))) toast(tr('”{n}” är borttagen', { n: x.text }), tr('Ångra'), () => act('POST', pUrl(id, 'restore'), undefined, tr('Tillbaka på listan')));
  }
  busy.delete('p' + id);
});

// Välj från prep-listan
const pkdlg = $('#pkdlg');
function openPick() {
  const onList = new Set(prep.filter((x) => !x.done).map((x) => x.text.toLowerCase())), cats = piCats().length > 0;
  let html = '', last = null;
  for (const x of piSorted()) {
    const c = x.category || tr('Övrigt');
    if (cats && c !== last) { html += `${last === null ? '' : '</div>'}<div class="pkgrp" data-g="${esc(c)}"><div class="pkg">${esc(c)}</div>`; last = c; }
    html += `<div class="pkr" data-n="${esc(x.name.toLowerCase())}" data-g="${esc(c)}"><label><input type="checkbox" value="${esc(x.id)}"><span><b>${esc(x.name)}</b>`
      + `${onList.has(x.name.toLowerCase()) ? `<small>${esc(tr('Finns redan på listan'))}</small>` : ''}</span></label>`
      + `<input class="pkq" maxlength="30" autocomplete="off" placeholder="${esc(tr('Mängd'))}" aria-label="${esc(tr('Mängd för {n}', { n: x.name }))}" value="${esc(x.qty || '')}"></div>`;
  }
  $('#pkList').innerHTML = html + (cats ? '</div>' : '') + `<p class="empty" hidden>${esc(tr('Inget matchar sökningen.'))}</p>`;
  $('#pkSearch').value = ''; pkCount(); show(pkdlg); $('#pkList').scrollTop = 0;
}
function pkCount() {
  const n = $('#pkList').querySelectorAll('input[type=checkbox]:checked').length;
  $('#pkAdd').disabled = !n; $('#pkAdd').textContent = n ? tr('Lägg till {n}', { n }) : tr('Lägg till');
  for (const r of $('#pkList').querySelectorAll('.pkr')) r.classList.toggle('on', r.querySelector('input[type=checkbox]').checked);
}
$('#pPick').onclick = openPick;
$('#pkCancel').onclick = () => hide(pkdlg);
$('#pkList').addEventListener('change', pkCount);
$('#pkList').addEventListener('input', (e) => { if (e.target.classList.contains('pkq')) { e.target.closest('.pkr').querySelector('input[type=checkbox]').checked = true; pkCount(); } });
$('#pkSearch').addEventListener('input', () => {
  const q = $('#pkSearch').value.trim().toLowerCase(), seen = new Set();
  for (const r of $('#pkList').querySelectorAll('.pkr')) { const m = !q || r.dataset.n.includes(q); r.hidden = !m; if (m) seen.add(r.dataset.g); }
  for (const g of $('#pkList').querySelectorAll('.pkgrp')) g.hidden = !seen.has(g.dataset.g);
  $('#pkList .empty').hidden = !!seen.size;
});
$('#pkSearch').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
$('#pkf').addEventListener('submit', async (e) => {
  e.preventDefault();
  const items = [...$('#pkList').querySelectorAll('.pkr')].filter((r) => r.querySelector('input[type=checkbox]').checked).map((r) => {
    const x = prepItems.find((y) => y.id === r.querySelector('input[type=checkbox]').value);
    return x && { text: x.name, qty: r.querySelector('.pkq').value.trim() };
  }).filter(Boolean);
  if (!items.length) return;
  $('#pkAdd').disabled = true;
  try {
    const r = await api('POST', '/api/prep', { items });
    hide(pkdlg);
    for (const x of r.items) { fresh.add('p' + x.id); setTimeout(() => fresh.delete('p' + x.id), 1200); }
    prep.push(...r.items); render();
    toast(r.items.length === 1 ? tr('”{n}” är tillagd', { n: r.items[0].text }) : tr('{n} saker är tillagda', { n: r.items.length }));
  } catch (err) { if (err.status !== 401) toast(err.message); pkCount(); }
  finally { load(); }
});

// ---------- Prep-listan (admin) ----------
const pidlg = $('#pidlg');
function openPI(id) {
  const x = id ? prepItems.find((y) => y.id === id) : null; editingPI = x ? x.id : null;
  $('#piTitle').textContent = tr(x ? 'Ändra prep' : 'Ny prep');
  $('#piNamesW').hidden = !!x; $('#piNameW').hidden = !x; $('#piNames').value = ''; $('#piName').value = x?.name || '';
  $('#piCat').value = x?.category || ''; $('#piQty').value = x?.qty || ''; $('#piErr').hidden = true; $('#piDel').hidden = !x;
  show(pidlg); (x ? $('#piName') : $('#piNames')).focus();
}
$('#newPI').onclick = () => openPI(null);
$('#piCancel').onclick = () => hide(pidlg);
$('#pif').addEventListener('submit', async (e) => {
  e.preventDefault();
  const base = { category: $('#piCat').value, qty: $('#piQty').value };
  try {
    if (editingPI) { await api('PUT', `/api/prep-items/${encodeURIComponent(editingPI)}`, { ...base, name: $('#piName').value }); hide(pidlg); toast(tr('Sparat')); }
    else {
      const names = $('#piNames').value.split('\n').map((n) => n.trim()).filter(Boolean);
      if (!names.length) throw new ApiError(400, tr('Skriv minst ett namn.'));
      const r = await api('POST', '/api/prep-items', { ...base, names });
      hide(pidlg);
      toast((r.items.length === 1 ? tr('”{n}” är tillagd', { n: r.items[0].name }) : tr('{n} prep är tillagda', { n: r.items.length })) + (r.skipped ? ' ' + tr('({n} fanns redan)', { n: r.skipped }) : ''));
    }
    load();
  } catch (err) { if (err.status !== 401) { $('#piErr').textContent = err.message; $('#piErr').hidden = false; } }
});
$('#piDel').onclick = async () => {
  const id = editingPI, x = prepItems.find((y) => y.id === id); if (!x) return; hide(pidlg);
  if (await act('DELETE', `/api/prep-items/${encodeURIComponent(id)}`))
    toast(tr('”{n}” är borttagen ur prep-listan', { n: x.name }), tr('Ångra'), () => act('POST', `/api/prep-items/${encodeURIComponent(id)}/restore`, undefined, tr('Tillbaka i prep-listan')));
};

// ---------- Temperaturer: mätning ----------
const tUrl = (uid, rid) => `/api/units/${encodeURIComponent(uid)}/temps` + (rid ? '/' + encodeURIComponent(rid) : '');
function readT(f) { // "4,5" → 4.5; minusknappen gäller om man inte själv skrivit + eller −
  let s = f.elements.v.value.replace(/[\s°cC]/g, '').replace(',', '.').replace('−', '-');
  if (!s) return null;
  let neg = f.querySelector('.sign').dataset.s === '-';
  if (/^[-+]/.test(s)) { neg = s[0] === '-'; s = s.slice(1); }
  if (!/^\d{1,2}(\.\d*)?$/.test(s)) return NaN;
  const v = Math.round(parseFloat(s) * 10) / 10;
  return neg && v ? -v : v;
}
$('#tlist').addEventListener('click', (e) => {
  const a = e.target.closest('[data-again]');
  if (a) { const id = a.dataset.again; reopen.add(id); renderTemp(); $(`#tlist form[data-unit="${CSS.escape(id)}"] input`)?.focus(); return; }
  const b = e.target.closest('.sign'); if (!b) return;
  const neg = b.dataset.s !== '-'; b.outerHTML = signBtn(neg);
});
$('#tlist').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target.closest('form[data-unit]'), u = f && units.find((x) => x.id === f.dataset.unit);
  if (!u || f.dataset.busy) return;
  const v = readT(f);
  if (v === null || Number.isNaN(v)) { toast(v === null ? tr('Skriv temperaturen för {n} först.', { n: u.name }) : tr('Skriv temperaturen med siffror, t.ex. 4,5')); f.elements.v.focus(); return; }
  f.dataset.busy = '1';
  try {
    const r = await api('POST', tUrl(u.id), { v });
    f.elements.v.value = ''; if (f.contains(document.activeElement)) document.activeElement.blur(); reopen.delete(u.id);
    (temps[u.id] || (temps[u.id] = [])).push(r.reading); render();
    if (over(r.reading, u)) openFix(u.id, r.reading.id, true);
    else toast(tr('Sparat: {v} i {n}', { v: tf(r.reading.v), n: u.name }), tr('Ångra'), () => act('DELETE', tUrl(u.id, r.reading.id), undefined, tr('Mätningen är borttagen')));
  } catch (err) { if (err.status !== 401) toast(err.message); }
  finally { delete f.dataset.busy; load(); }
});

// Åtgärd när temperaturen är över gränsen
const tdlg = $('#tdlg');
function openFix(uid, rid, justNow) {
  const u = units.find((x) => x.id === uid), e = thist(uid).find((x) => x.id === rid); if (!u || !e) return;
  fixing = { uid, rid };
  $('#tdTitle').textContent = tr('För varmt i {n}', { n: u.name });
  $('#tdText').textContent = tr('{v} är över gränsen {l}. Skriv vad du har gjort – det sparas i temperaturloggen.', { v: tf(e.v), l: tf(limOf(e, u), true) });
  $('#tdNote').value = e.note || ''; $('#tdErr').hidden = true; $('#tdUndo').hidden = !justNow;
  show(tdlg); $('#tdNote').focus();
}
$('#tdLater').onclick = () => { hide(tdlg); toast(tr('Mätningen är sparad. Skriv åtgärden senare under Temp.')); };
$('#tdf').addEventListener('submit', async (e) => {
  e.preventDefault(); if (!fixing) return;
  const note = $('#tdNote').value.trim();
  if (!note) { $('#tdErr').textContent = tr('Skriv vad du har gjort, eller tryck Senare.'); $('#tdErr').hidden = false; return; }
  try { await api('PUT', tUrl(fixing.uid, fixing.rid), { note }); hide(tdlg); toast(tr('Åtgärden är sparad')); load(); }
  catch (err) { if (err.status !== 401) { $('#tdErr').textContent = err.message; $('#tdErr').hidden = false; } }
});
$('#tdUndo').onclick = async () => {
  if (!fixing) return; hide(tdlg);
  await act('DELETE', tUrl(fixing.uid, fixing.rid), undefined, tr('Mätningen är borttagen – skriv in rätt värde'));
};

// ---------- Kylar och frysar (admin) ----------
const udlg = $('#udlg');
function openUnit(id) {
  const u = id ? units.find((x) => x.id === id) : null; editingU = u ? u.id : null;
  $('#uTitle').textContent = tr(u ? 'Ändra kyl/frys' : 'Ny kyl/frys'); $('#uName').value = u?.name || '';
  $('#uKind').value = u?.kind || 'kyl'; $('#uMax').value = u ? u.max : 8; delete $('#uMax').dataset.dirty;
  $('#uErr').hidden = true; $('#uDel').hidden = !u; show(udlg); $('#uName').focus();
}
$('#newUnit').onclick = () => openUnit(null);
$('#uCancel').onclick = () => hide(udlg);
$('#uMax').addEventListener('input', (e) => { e.target.dataset.dirty = '1'; });
$('#uKind').addEventListener('change', () => { if (!$('#uMax').dataset.dirty) $('#uMax').value = $('#uKind').value === 'frys' ? -18 : 8; });
$('#uf').addEventListener('submit', async (e) => {
  e.preventDefault();
  const data = { name: $('#uName').value, kind: $('#uKind').value, max: $('#uMax').value };
  try {
    await api(editingU ? 'PUT' : 'POST', editingU ? `/api/units/${encodeURIComponent(editingU)}` : '/api/units', data);
    hide(udlg); toast(editingU ? tr('Sparat') : tr('{n} är tillagd – den syns nu under Temp', { n: data.name.trim() })); load();
  } catch (err) { if (err.status !== 401) { $('#uErr').textContent = err.message; $('#uErr').hidden = false; } }
});
$('#uDel').onclick = async () => {
  const id = editingU, u = units.find((x) => x.id === id); if (!u) return; hide(udlg);
  if (await act('DELETE', `/api/units/${encodeURIComponent(id)}`))
    toast(tr('”{n}” är borttagen', { n: u.name }), tr('Ångra'), () => act('POST', `/api/units/${encodeURIComponent(id)}/restore`, undefined, tr('Kylen/frysen är tillbaka')));
};

// ---------- Notiser ----------
// Fungerar i Chrome/Edge/Firefox/Samsung och i Safari på iPhone (iOS 16.4+) när appen ligger på hemskärmen.
const PUSH_OK = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const STANDALONE = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
let swReg = null, pushState = 'na'; // na | install | ask | denied | on
const keyBytes = (k) => Uint8Array.from(atob(k.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - k.length % 4) % 4)), (c) => c.charCodeAt(0));
const sameKey = (sub, key) => { const a = sub?.options?.applicationServerKey; return !a || btoa(String.fromCharCode(...new Uint8Array(a))) === btoa(String.fromCharCode(...keyBytes(key))); };
async function initPush() {
  if (!PUSH_OK) { pushState = IOS && !STANDALONE ? 'install' : 'na'; return; }
  try { swReg = await navigator.serviceWorker.register('/sw.js'); } catch { pushState = 'na'; return; }
  pushState = Notification.permission === 'denied' ? 'denied' : Notification.permission === 'granted' ? 'on' : 'ask';
}
async function getSub(create) { // hämtar telefonens prenumeration – skapar en om det behövs (kräver att notiser är tillåtna)
  await navigator.serviceWorker.ready;
  const { key } = await api('GET', '/api/push/key');
  let sub = await swReg.pushManager.getSubscription();
  if (sub && !sameKey(sub, key)) { await sub.unsubscribe(); sub = null; }
  if (!sub && create) sub = await swReg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
  return sub;
}
async function syncPush() { // koppla den här telefonen till den som är inloggad
  if (!me || !swReg || Notification.permission !== 'granted') return;
  try { const sub = await getSub(true); if (sub) { await api('POST', '/api/push/subscribe', sub.toJSON()); pushState = 'on'; } } catch { pushState = 'ask'; }
  renderPush();
}
async function enablePush() {
  if (pushState === 'install' || pushState === 'denied') { localStorage.setItem('pushSeen-' + pushState, '1'); renderPush(); return; }
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { pushState = perm === 'denied' ? 'denied' : 'ask'; renderPush(); return; }
    const sub = await getSub(true);
    await api('POST', '/api/push/subscribe', sub.toJSON());
    pushState = 'on'; renderPush(); toast(tr('Notiser är påslagna'));
    api('POST', '/api/push/test').catch(() => {});
  } catch (e) { if (e.status !== 401) toast(tr('Det gick inte att slå på notiser: {e}', { e: e.message || e.name })); }
}
function renderPush() {
  const show = me && (pushState === 'ask' || pushState === 'install' || pushState === 'denied') && !localStorage.getItem('pushSeen-' + pushState);
  $('#pushCard').hidden = !show;
  if (show) {
    $('#pushText').textContent = pushState === 'ask' ? tr('Få en notis i telefonen när det kommer ett nytt meddelande.')
      : pushState === 'install' ? tr('Vill du få notiser? Lägg appen på hemskärmen (Dela → Lägg till på hemskärmen) och öppna den därifrån.')
      : tr('Notiser är avstängda för appen. Du kan slå på dem i telefonens inställningar.');
    $('#pushOn').hidden = pushState !== 'ask'; $('#pushLater').textContent = pushState === 'ask' ? tr('Inte nu') : tr('OK');
  }
  $('#msgPushL').textContent = !pushPeople ? tr('Skicka även som notis (ingen har slagit på notiser än)')
    : trn(pushPeople, 'Skicka även som notis ({n} person har notiser på)', 'Skicka även som notis ({n} personer har notiser på)');
}
$('#pushOn').onclick = enablePush;
$('#pushLater').onclick = () => { localStorage.setItem('pushSeen-' + pushState, '1'); renderPush(); };

// ---------- Gemensamma händelser ----------
document.addEventListener('toggle', (e) => { const k = e.target.dataset?.o; if (k) e.target.open ? openSet.add(k) : openSet.delete(k); }, true);
document.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-qdel],button[data-done],button[data-undo],button[data-edit],button[data-toggle],button[data-staff],button[data-uedit],button[data-note],button[data-piedit]'); if (!b) return;
  const d = b.dataset;
  if (d.qdel) { const t = tasks.find((x) => x.id === d.qdel); if (t) act('DELETE', `/api/tasks/${encodeURIComponent(t.id)}`).then((ok) => ok
    && toast(tr('”{n}” är borttagen', { n: t.title }), tr('Ångra'), () => act('POST', `/api/tasks/${encodeURIComponent(t.id)}/restore`, undefined, tr('Uppgiften är tillbaka')))); return; }
  if (d.done) markDone(d.done); else if (d.undo) undo(d.undo); else if (d.edit) openForm(d.edit); else if (d.staff) openStaff(d.staff);
  else if (d.uedit) openUnit(d.uedit); else if (d.piedit) openPI(d.piedit); else if (d.note) openFix(d.note, d.rid, false);
  else { const t = tasks.find((x) => x.id === d.toggle); if (t) act('PUT', `/api/tasks/${encodeURIComponent(t.id)}`, { active: t.active === false }, tr(t.active === false ? 'Rutinen är aktiv igen' : 'Rutinen är pausad')); }
});
new MutationObserver(() => {
  for (const c of document.querySelectorAll('.stack td:not([data-l])')) {
    let i = 0, p = c; while ((p = p.previousElementSibling)) i += p.colSpan;
    c.dataset.l = c.closest('table').rows[0].cells[i]?.textContent || '';
  }
}).observe(document.body, { childList: true, subtree: true });
let dayKey = ymd(today());
setInterval(() => { const k = ymd(today()); if (k !== dayKey) { dayKey = k; render(); } }, 60000);

(async function boot() {
  try { const r = await api('GET', '/api/me'); me = r.me; setupMode = r.setup; setStatus(''); }
  catch (e) { setStatus(e.message); }
  ready = true;
  await initPush();
  if (me) { await load(); listen(); syncPush(); } else { render(); route(); }
})();
})();
