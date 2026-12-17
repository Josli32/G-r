'use strict';
// Gör – fristående server. Inga beroenden: kräver bara Node.js 20 eller senare.
// Data sparas i DATA_DIR/db.json (med dagliga säkerhetskopior i DATA_DIR/backups).

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT) || 3000;
// På Railway sparas datan på volymen som är kopplad till tjänsten, vilken sökväg den än har fått.
const ON_RAILWAY = Boolean(process.env.RAILWAY_PROJECT_ID || process.env.RAILWAY_SERVICE_ID || process.env.RAILWAY_ENVIRONMENT_ID);
const VOLUME = process.env.RAILWAY_VOLUME_MOUNT_PATH || '';
const NO_VOLUME = ON_RAILWAY && !VOLUME; // allt försvinner vid nästa omstart – varna admin
const DATA_DIR = path.resolve(VOLUME || process.env.DATA_DIR || path.join(__dirname, 'data'));
const PUBLIC_DIR = path.join(__dirname, 'public');
const SESSION_DAYS = Number(process.env.SESSION_DAYS) || 180;
// Samma kod kan köras som flera appar, t.ex. en för köket och en för service:
//   APP_NAME=Gör Service   – namnet som visas i appen
//   DISABLE=temp,prep      – delar som är avstängda (temp = temperaturer, prep = preplistan)
const APP_NAME = String(process.env.APP_NAME || '').replace(/\s+/g, ' ').trim().slice(0, 40) || 'Gör';
const OFF = new Set(String(process.env.DISABLE || '').toLowerCase().split(/[\s,;]+/).filter(Boolean));
const FEATURES = { temp: !OFF.has('temp'), prep: !OFF.has('prep') };
// APP_LANG=en visar appen på engelska. Texterna är skrivna på svenska och slås upp i public/i18n-en.js.
const LANG = /^en/i.test(String(process.env.APP_LANG || '').trim()) ? 'en' : 'sv';
const EN = require('./public/i18n-en.js');
const tr = (s) => (LANG === 'en' && typeof EN[s] === 'string' && EN[s]) || s;
const HISTORY_CAP = 400;          // max sparade avbockningar per rutin
const STATE_HISTORY_DAYS = 40;    // hur långt bak appen hämtar historik (CSV-exporten tar allt)
const BACKUP_DAYS = 30;
const PREP_CAP = 300;             // max antal saker på preplistan
const PREP_ITEMS_CAP = 500;       // max antal förval i prep-listan (admin)
const TEMP_CAP = 1000;            // max sparade temperaturmätningar per kyl/frys
const KINDS = { kyl: 8, frys: -18 }; // standardgräns: högsta tillåtna temperatur i °C

fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_FILE = path.join(DATA_DIR, 'db.json');
const KEY_FILE = path.join(DATA_DIR, 'secret.key');

// ---------- Hemlig nyckel för kodhashning ----------
let SECRET = process.env.SECRET || '';
if (!SECRET) {
  try { SECRET = fs.readFileSync(KEY_FILE, 'utf8').trim(); }
  catch { SECRET = crypto.randomBytes(32).toString('hex'); fs.writeFileSync(KEY_FILE, SECRET, { mode: 0o600 }); }
}
const codeHash = (code) => crypto.createHmac('sha256', SECRET).update('code:' + code).digest('hex');
const tokenHash = (t) => crypto.createHash('sha256').update(t).digest('hex');
const newId = () => crypto.randomBytes(6).toString('base64url');

// ---------- Databas (en JSON-fil) ----------
const emptyDb = () => ({ version: 1, staff: [], tasks: [], done: {}, units: [], temps: {}, prep: [], prepItems: [], pushSubs: [], board: { text: '', at: null, by: '' }, sessions: {} });
let db;
try { db = { ...emptyDb(), ...JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) }; }
catch (e) {
  if (e.code !== 'ENOENT') { console.error(`Kunde inte läsa ${DB_FILE}: ${e.message}. Startar inte, så att inget skrivs över.`); process.exit(1); }
  db = emptyDb();
}

const localDay = (d) => d.toLocaleDateString('sv-SE'); // ÅÅÅÅ-MM-DD i serverns tidszon (TZ)
const doneBeforeToday = (x) => !!x.done && localDay(new Date(x.done.at)) < localDay(new Date()); // avbockad prep försvinner nästa dag
let rev = 0;

function persist() {
  const now = Date.now();
  for (const [k, s] of Object.entries(db.sessions)) if (s.exp < now) delete db.sessions[k];
  const purgeBefore = now - 14 * 864e5;
  db.tasks = db.tasks.filter((t) => !t.deletedAt || Date.parse(t.deletedAt) > purgeBefore);
  db.prepItems = db.prepItems.filter((x) => !x.deletedAt || Date.parse(x.deletedAt) > purgeBefore);
  db.prep = db.prep.filter((x) => !(x.deletedAt && now - Date.parse(x.deletedAt) > 864e5) && !doneBeforeToday(x));
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, DB_FILE);
  backup();
}
function commit() { persist(); rev++; broadcast(); }

function backup() {
  const dir = path.join(DATA_DIR, 'backups');
  const file = path.join(dir, `db-${localDay(new Date())}.json`);
  if (fs.existsSync(file)) return;
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(DB_FILE, file);
  const all = fs.readdirSync(dir).filter((n) => /^db-\d{4}-\d{2}-\d{2}\.json$/.test(n)).sort();
  for (const n of all.slice(0, -BACKUP_DAYS)) fs.unlinkSync(path.join(dir, n));
}

// ---------- Live-uppdateringar (Server-Sent Events) ----------
const clients = new Set();
function broadcast() { for (const c of clients) c.write(`event: change\ndata: ${rev}\n\n`); }
setInterval(() => { for (const c of clients) c.write(': ping\n\n'); }, 25000).unref();

// ---------- Hjälpare ----------
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const str = (v, max) => String(v ?? '').trim().slice(0, max);
const oneLine = (v, max) => str(String(v ?? '').replace(/\s+/g, ' '), max);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
async function readJson(req) {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > 100_000) throw new HttpError(413, 'För stor förfrågan.'); chunks.push(c); }
  if (!chunks.length) return {};
  try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8')); return v && typeof v === 'object' ? v : {}; }
  catch { throw new HttpError(400, 'Ogiltig förfrågan.'); }
}
const parseCookies = (h) => Object.fromEntries((h || '').split(';').map((s) => s.trim()).filter(Boolean)
  .map((s) => { const i = s.indexOf('='); return [s.slice(0, i), decodeURIComponent(s.slice(i + 1))]; }));
const isHttps = (req) => req.socket.encrypted || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
const clientIp = (req) => String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '?';

function setSessionCookie(req, res, token, maxAgeSec) {
  const secure = process.env.COOKIE_SECURE === '1' || (process.env.COOKIE_SECURE !== '0' && isHttps(req));
  res.setHeader('Set-Cookie', `ks_sess=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`);
}
function startSession(req, res, sid) {
  const token = crypto.randomBytes(32).toString('base64url');
  db.sessions[tokenHash(token)] = { sid, exp: Date.now() + SESSION_DAYS * 864e5 };
  setSessionCookie(req, res, token, SESSION_DAYS * 86400);
}
function currentUser(req) {
  const t = parseCookies(req.headers.cookie).ks_sess;
  if (!t) return null;
  const key = tokenHash(t), s = db.sessions[key];
  if (!s || s.exp < Date.now()) return null;
  const user = db.staff.find((u) => u.id === s.sid);
  if (!user) return null;
  if (s.exp - Date.now() < (SESSION_DAYS / 2) * 864e5) { s.exp = Date.now() + SESSION_DAYS * 864e5; persist(); } // förläng aktiva sessioner
  return { user, key };
}
function dropSessions(sid, exceptKey) {
  for (const [k, s] of Object.entries(db.sessions)) if (s.sid === sid && k !== exceptKey) delete db.sessions[k];
}
const publicUser = (u) => ({ id: u.id, name: u.name, role: u.role });

// ---------- Skydd mot gissning av koder ----------
const ipFails = new Map(); let globalFails = [];
const IP_WINDOW = 15 * 60e3, IP_MAX = 10, GLOBAL_WINDOW = 60 * 60e3, GLOBAL_MAX = 200;
function loginBlocked(ip) {
  const now = Date.now();
  globalFails = globalFails.filter((t) => now - t < GLOBAL_WINDOW);
  if (globalFails.length >= GLOBAL_MAX) return tr('Inloggningen är tillfälligt spärrad efter för många felaktiga försök. Försök igen om en stund.');
  const f = (ipFails.get(ip) || []).filter((t) => now - t < IP_WINDOW);
  if (f.length) ipFails.set(ip, f); else ipFails.delete(ip);
  if (f.length >= IP_MAX) return tr('För många felaktiga försök. Vänta 15 minuter och försök igen.');
  return null;
}
function loginFailed(ip) { const now = Date.now(); globalFails.push(now); ipFails.set(ip, [...(ipFails.get(ip) || []), now]); }
setInterval(() => { const now = Date.now(); for (const [ip, f] of ipFails) if (f.every((t) => now - t >= IP_WINDOW)) ipFails.delete(ip); }, 10 * 60e3).unref();

// ---------- Validering ----------
const FREQS = ['daily', 'weekly', 'monthly', 'once'];
function cleanTask(b, old) {
  const t = { ...(old || { active: true }) };
  if ('title' in b) t.title = str(b.title, 80);
  if ('zone' in b) t.zone = str(b.zone, 40) || tr('Övrigt');
  if ('freq' in b) { if (!FREQS.includes(b.freq)) throw new HttpError(400, 'Ogiltig frekvens.'); t.freq = b.freq; }
  if ('days' in b) t.days = [...new Set((Array.isArray(b.days) ? b.days : []).map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6))];
  if ('monthday' in b) t.monthday = Math.min(31, Math.max(1, parseInt(b.monthday, 10) || 1));
  if ('date' in b) t.date = /^\d{4}-\d{2}-\d{2}$/.test(String(b.date)) ? String(b.date) : '';
  if ('how' in b) t.how = str(b.how, 2000);
  if ('gear' in b) t.gear = str(b.gear, 200);
  if ('active' in b) t.active = !!b.active;
  t.zone = t.zone || tr('Övrigt'); t.freq = t.freq || 'weekly'; t.days = t.days || []; t.monthday = t.monthday || 1; t.date = t.date || '';
  if (!t.title) throw new HttpError(400, 'Rutinen behöver ett namn.');
  if (t.freq === 'weekly' && !t.days.length) throw new HttpError(400, 'Välj minst en veckodag.');
  if (t.freq === 'once' && !t.date) throw new HttpError(400, 'Välj ett datum.');
  return t;
}
const temp = (v) => { // "4,5", "-18", "−18" → tal med en decimal, annars NaN
  const s = String(v ?? '').trim().replace(',', '.').replace('−', '-'), n = Number(s);
  return s && Number.isFinite(n) ? Math.round(n * 10) / 10 : NaN;
};
function cleanUnit(b, old) {
  const u = { ...(old || {}) };
  if ('name' in b) u.name = str(b.name, 40);
  if ('kind' in b) { if (!Object.hasOwn(KINDS, b.kind)) throw new HttpError(400, 'Välj kyl eller frys.'); u.kind = b.kind; }
  u.kind = u.kind || 'kyl';
  if ('max' in b && String(b.max ?? '').trim() !== '') {
    const m = temp(b.max);
    if (!(m >= -40 && m <= 20)) throw new HttpError(400, 'Gränsen ska vara mellan −40 och +20 °C.');
    u.max = m;
  }
  if (typeof u.max !== 'number') u.max = KINDS[u.kind];
  if (!u.name) throw new HttpError(400, 'Skriv ett namn, t.ex. Kyl 1.');
  return u;
}
function checkCode(code, exceptId) {
  if (!/^\d{4}$/.test(String(code))) throw new HttpError(400, 'Koden ska vara exakt 4 siffror.');
  const h = codeHash(code);
  if (db.staff.some((u) => u.codeHash === h && u.id !== exceptId)) throw new HttpError(409, 'Den koden används redan av någon annan. Välj en annan eller tryck Slumpa.');
  return h;
}
function freeCode() {
  const used = new Set(db.staff.map((u) => u.codeHash));
  for (let i = 0; i < 500; i++) { const c = String(crypto.randomInt(0, 10000)).padStart(4, '0'); if (!/^(\d)\1{3}$/.test(c) && !used.has(codeHash(c))) return c; }
  throw new HttpError(500, 'Hittade ingen ledig kod.');
}

function stateFor(user) {
  const since = Date.now() - STATE_HISTORY_DAYS * 864e5;
  const tday = localDay(new Date());
  const finishedQuick = (t) => { const h = db.done[t.id], last = h && h[h.length - 1]; return !!t.quick && !!last && localDay(new Date(last.at)) < tday; };
  const tasks = db.tasks.filter((t) => !t.deletedAt && !finishedQuick(t)); // extra uppgifter försvinner dagen efter att de gjorts
  const done = {};
  for (const t of tasks) {
    const h = db.done[t.id] || [];
    const recent = h.filter((e) => Date.parse(e.at) >= since);
    if (h.length && !recent.length) recent.push(h[h.length - 1]);
    if (recent.length) done[t.id] = recent;
  }
  const units = db.units.filter((u) => !u.deletedAt);
  const temps = {};
  for (const u of units) {
    const h = db.temps[u.id] || [];
    const recent = h.filter((e) => Date.parse(e.at) >= since);
    if (h.length && !recent.length) recent.push(h[h.length - 1]);
    if (recent.length) temps[u.id] = recent;
  }
  const prep = db.prep.filter((x) => !x.deletedAt && !doneBeforeToday(x));
  const prepItems = db.prepItems.filter((x) => !x.deletedAt);
  return { me: publicUser(user), staff: db.staff.map(publicUser), tasks, done, board: db.board,
    units: FEATURES.temp ? units : [], temps: FEATURES.temp ? temps : {},
    prep: FEATURES.prep ? prep : [], prepItems: FEATURES.prep ? prepItems : [], now: new Date().toISOString(),
    ...(NO_VOLUME && user.role === 'admin' ? { noVolume: true } : {}),
    ...(ADMIN_RESET && user.role === 'admin' ? { resetVar: true } : {}),
    ...(user.role === 'admin' ? { pushPeople: pushPeople(user.id) } : {}) };
}

const csvCell = (v) => {
  if (typeof v === 'number') return String(v).replace('.', ','); // tal med decimalkomma, som svenska Excel vill ha
  let s = String(v ?? ''); if (/^[=+\-@]/.test(s)) s = "'" + s;
  return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const toCsv = (rows) => '\ufeff' + rows.map((r) => r.map(csvCell).join(';')).join('\r\n') + '\r\n';
const clock = (d) => d.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' });

function csvExport() {
  const titles = Object.fromEntries(db.tasks.map((t) => [t.id, t]));
  const rows = [];
  for (const [id, h] of Object.entries(db.done)) for (const e of h) {
    const d = new Date(e.at), t = titles[id] || {};
    rows.push([d, [localDay(d), clock(d), t.title || tr('(raderad rutin)'), t.zone || '', e.by || '']]);
  }
  rows.sort((a, b) => b[0] - a[0]);
  return toCsv([['Datum', 'Tid', 'Rutin', 'Zon', 'Utförd av'].map(tr), ...rows.map((r) => r[1])]);
}
function tempCsvExport() {
  const byId = Object.fromEntries(db.units.map((u) => [u.id, u]));
  const rows = [];
  for (const [id, h] of Object.entries(db.temps)) for (const e of h) {
    const d = new Date(e.at), u = byId[id] || {}, lim = typeof e.lim === 'number' ? e.lim : u.max;
    rows.push([d, [localDay(d), clock(d), u.name || tr('(borttagen)'), tr(u.kind === 'frys' ? 'Frys' : 'Kyl'), e.v, lim ?? '',
      tr(typeof lim === 'number' && e.v > lim ? 'Ja' : 'Nej'), e.note || '', e.by || '']]);
  }
  rows.sort((a, b) => b[0] - a[0]);
  return toCsv([['Datum', 'Tid', 'Kyl/frys', 'Typ', 'Temperatur (°C)', 'Gräns (°C)', 'Över gränsen', 'Åtgärd', 'Kontrollerad av'].map(tr), ...rows.map((r) => r[1])]);
}

// ---------- Notiser (Web Push, RFC 8291/8292) – utan externa beroenden ----------
// Appen har egna VAPID-nycklar (data/vapid.json). Webbläsaren ger en adress hos sin push-tjänst (Google, Apple,
// Mozilla, Microsoft); dit skickar vi ett krypterat meddelande som bara den telefonen kan läsa.
const b64u = (b) => Buffer.from(b).toString('base64url');
const unb64u = (s) => Buffer.from(String(s || ''), 'base64url');
const VAPID = (() => {
  const f = path.join(DATA_DIR, 'vapid.json');
  try { const v = JSON.parse(fs.readFileSync(f, 'utf8')); if (v.publicKey && v.privateJwk) return v; } catch {}
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pub = publicKey.export({ format: 'jwk' });
  const v = { publicKey: b64u(Buffer.concat([Buffer.from([4]), unb64u(pub.x), unb64u(pub.y)])), privateJwk: privateKey.export({ format: 'jwk' }) };
  fs.writeFileSync(f, JSON.stringify(v), { mode: 0o600 });
  return v;
})();
const VAPID_KEY = crypto.createPrivateKey({ key: VAPID.privateJwk, format: 'jwk' });
const PUSH_HOSTS = /(^|\.)(googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)$/i;
function pushEndpointOk(u) {
  try {
    const x = new URL(u);
    if (process.env.PUSH_TEST_ENDPOINTS === '1' && x.protocol === 'http:' && x.hostname === '127.0.0.1') return true; // bara för testerna
    return x.protocol === 'https:' && PUSH_HOSTS.test(x.hostname);
  } catch { return false; }
}
function vapidHeader(endpoint) {
  const h = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const c = b64u(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: db.pushSubject || 'mailto:push@example.invalid' }));
  const sig = crypto.sign('sha256', Buffer.from(`${h}.${c}`), { key: VAPID_KEY, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${h}.${c}.${b64u(sig)}, k=${VAPID.publicKey}`;
}
function encryptPush(sub, text) { // aes128gcm enligt RFC 8291
  const uaPublic = unb64u(sub.keys.p256dh), auth = unb64u(sub.keys.auth);
  const ecdh = crypto.createECDH('prime256v1'), asPublic = ecdh.generateKeys(), shared = ecdh.computeSecret(uaPublic);
  const salt = crypto.randomBytes(16);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, auth, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([c.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const head = Buffer.alloc(21); salt.copy(head); head.writeUInt32BE(4096, 16); head[20] = asPublic.length;
  return Buffer.concat([head, asPublic, body]);
}
async function pushOne(sub, msg) {
  const res = await fetch(sub.endpoint, { method: 'POST', signal: AbortSignal.timeout(10000),
    headers: { TTL: '86400', Urgency: 'high', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', Authorization: vapidHeader(sub.endpoint) },
    body: encryptPush(sub, JSON.stringify(msg)) });
  const text = await res.text().catch(() => '');
  if (res.status === 404 || res.status === 410) return 'gone'; // telefonen har stängt av notiser eller tagit bort appen
  if (!res.ok) { console.error(`Notis misslyckades (${res.status}, ${new URL(sub.endpoint).host}): ${text.slice(0, 200)}`); return 'fail'; }
  return 'ok';
}
async function pushMany(subs, msg) {
  const results = await Promise.all(subs.map((s) => pushOne(s, msg).catch((e) => { console.error('Notis misslyckades:', e.message); return 'fail'; })));
  const gone = new Set(subs.filter((_, i) => results[i] === 'gone').map((s) => s.endpoint));
  if (gone.size) { db.pushSubs = db.pushSubs.filter((s) => !gone.has(s.endpoint)); commit(); }
  return { sent: results.filter((r) => r === 'ok').length, failed: results.filter((r) => r === 'fail').length };
}
const pushPeople = (exceptSid) => new Set(db.pushSubs.filter((s) => s.sid !== exceptSid).map((s) => s.sid)).size;

// ---------- API ----------
async function api(req, res, url) {
  const method = req.method, p = url.pathname;
  if (method !== 'GET' && req.headers['x-ks'] !== '1') throw new HttpError(403, 'Otillåten förfrågan.');
  if ((!FEATURES.temp && /^\/api\/(units|temps)\b/.test(p)) || (!FEATURES.prep && /^\/api\/prep\b/.test(p))) throw new HttpError(404, 'Den delen är avstängd i den här appen.');

  if (p === '/api/me' && method === 'GET') {
    const a = currentUser(req);
    return sendJson(res, 200, { me: a ? publicUser(a.user) : null, setup: db.staff.length === 0 });
  }
  if (p === '/api/setup' && method === 'POST') {
    if (db.staff.length) throw new HttpError(409, 'Appen är redan uppsatt.');
    const b = await readJson(req), name = str(b.name, 40);
    if (!name) throw new HttpError(400, 'Skriv ditt namn.');
    const user = { id: newId(), name, role: 'admin', codeHash: checkCode(b.code), created: new Date().toISOString() };
    db.staff.push(user); startSession(req, res, user.id); commit();
    return sendJson(res, 200, { me: publicUser(user) });
  }
  if (p === '/api/login' && method === 'POST') {
    const ip = clientIp(req), blocked = loginBlocked(ip);
    if (blocked) throw new HttpError(429, blocked);
    const b = await readJson(req), code = String(b.code ?? '');
    const user = /^\d{4}$/.test(code) && db.staff.find((u) => u.codeHash === codeHash(code));
    if (!user) { loginFailed(ip); await sleep(700); throw new HttpError(401, 'Fel kod, försök igen.'); }
    startSession(req, res, user.id); persist();
    return sendJson(res, 200, { me: publicUser(user) });
  }
  if (p === '/api/logout' && method === 'POST') {
    const t = parseCookies(req.headers.cookie).ks_sess;
    if (t && db.sessions[tokenHash(t)]) { delete db.sessions[tokenHash(t)]; persist(); }
    setSessionCookie(req, res, '', 0);
    return sendJson(res, 200, { ok: true });
  }

  const a = currentUser(req);
  if (!a) throw new HttpError(401, 'Du är inte inloggad.');
  const me = a.user, isAdmin = me.role === 'admin';
  const needAdmin = () => { if (!isAdmin) throw new HttpError(403, 'Bara admin kan göra det här.'); };

  if (p === '/api/state' && method === 'GET') return sendJson(res, 200, stateFor(me));

  if (p === '/api/events' && method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(`retry: 5000\nevent: change\ndata: ${rev}\n\n`);
    clients.add(res); req.on('close', () => clients.delete(res));
    return;
  }

  let m;
  if ((m = p.match(/^\/api\/tasks\/([\w-]+)\/(done|undo|restore)$/)) && method === 'POST') {
    const [, id, action] = m, task = db.tasks.find((t) => t.id === id);
    if (!task || (action !== 'restore' && task.deletedAt)) throw new HttpError(404, 'Rutinen finns inte längre.');
    if (action === 'done') {
      const h = db.done[id] || (db.done[id] = []);
      h.push({ at: new Date().toISOString(), sid: me.id, by: me.name });
      if (h.length > HISTORY_CAP) h.splice(0, h.length - HISTORY_CAP);
    } else if (action === 'undo') {
      const h = db.done[id] || [], last = h[h.length - 1];
      if (!last || Date.now() - Date.parse(last.at) > 24 * 36e5) throw new HttpError(400, 'Det finns inget att ångra.');
      if (last.sid !== me.id && !isAdmin) throw new HttpError(403, 'Bara den som bockade av (eller admin) kan ångra.');
      h.pop();
    } else { if (!(task.quick && task.addedSid === me.id)) needAdmin(); delete task.deletedAt; }
    commit(); return sendJson(res, 200, { ok: true });
  }
  if (p === '/api/tasks' && method === 'POST') {
    needAdmin();
    const now = new Date().toISOString(), t = { ...cleanTask(await readJson(req)), id: newId(), created: now, updated: now };
    db.tasks.push(t); commit(); return sendJson(res, 200, { task: t });
  }
  if (p === '/api/tasks/quick' && method === 'POST') { // vem som helst lägger till en extra uppgift för idag
    const b = await readJson(req), title = oneLine(b.title, 80);
    if (!title) throw new HttpError(400, 'Skriv vad som ska göras.');
    if (db.tasks.filter((t) => t.quick && !t.deletedAt).length >= 2000) throw new HttpError(400, 'För många extra uppgifter.');
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(b.date)) ? String(b.date) : localDay(new Date());
    const now = new Date().toISOString();
    const t = { id: newId(), title, zone: 'Extra', freq: 'once', days: [], monthday: 1, date, how: '', gear: '', active: true,
      quick: true, addedBy: me.name, addedSid: me.id, created: now, updated: now };
    db.tasks.push(t); commit(); return sendJson(res, 200, { task: t });
  }
  if ((p === '/api/tasks/done' || p === '/api/tasks/undo') && method === 'POST') { // bocka av / ångra flera på en gång
    const b = await readJson(req), ids = Array.isArray(b.ids) ? [...new Set(b.ids.map(String))].slice(0, 300) : [];
    let n = 0;
    if (p === '/api/tasks/done') {
      const at = new Date().toISOString();
      for (const id of ids) {
        if (!db.tasks.some((t) => t.id === id && !t.deletedAt)) continue;
        const h = db.done[id] || (db.done[id] = []);
        h.push({ at, sid: me.id, by: me.name }); if (h.length > HISTORY_CAP) h.splice(0, h.length - HISTORY_CAP); n++;
      }
      if (!n) throw new HttpError(404, 'Rutinerna finns inte längre.');
      commit(); return sendJson(res, 200, { done: n, at });
    }
    for (const id of ids) { // ångrar bara avbockningar från samma tryck (b.at), och bara egna – eller alla om admin
      const h = db.done[id] || [], last = h[h.length - 1];
      if (!last || (b.at && last.at !== b.at) || Date.now() - Date.parse(last.at) > 24 * 36e5 || (last.sid !== me.id && !isAdmin)) continue;
      h.pop(); n++;
    }
    if (n) commit();
    return sendJson(res, 200, { undone: n });
  }
  if (p === '/api/tasks/import' && method === 'POST') { // många rutiner på en gång; sådana som redan finns (samma namn och zon) hoppas över
    needAdmin();
    const b = await readJson(req), list = Array.isArray(b.tasks) ? b.tasks.slice(0, 300) : [];
    if (!list.length) throw new HttpError(400, 'Hittade inga rutiner att importera.');
    const FIELDS = ['title', 'zone', 'freq', 'days', 'monthday', 'date', 'how', 'gear'];
    const clean = list.map((x) => cleanTask(Object.fromEntries(FIELDS.filter((k) => x && x[k] !== undefined).map((k) => [k, x[k]]))));
    const key = (t) => `${t.title}|${t.zone}`.toLowerCase(), have = new Set(db.tasks.filter((t) => !t.deletedAt).map(key));
    const now = new Date().toISOString(), created = [];
    for (const t of clean) { if (have.has(key(t))) continue; have.add(key(t)); created.push({ ...t, id: newId(), created: now, updated: now }); }
    if (created.length) { db.tasks.push(...created); commit(); }
    return sendJson(res, 200, { created: created.length, skipped: clean.length - created.length });
  }
  if ((m = p.match(/^\/api\/tasks\/([\w-]+)$/)) && (method === 'PUT' || method === 'DELETE')) {
    const i = db.tasks.findIndex((t) => t.id === m[1] && !t.deletedAt);
    if (!(method === 'DELETE' && i >= 0 && db.tasks[i].quick && db.tasks[i].addedSid === me.id)) needAdmin(); // egna extra uppgifter får man ta bort
    if (i < 0) throw new HttpError(404, 'Rutinen finns inte längre.');
    if (method === 'DELETE') db.tasks[i].deletedAt = new Date().toISOString();
    else db.tasks[i] = { ...cleanTask(await readJson(req), db.tasks[i]), updated: new Date().toISOString() };
    commit(); return sendJson(res, 200, { ok: true });
  }

  if (p === '/api/staff/new-code' && method === 'GET') { needAdmin(); return sendJson(res, 200, { code: freeCode() }); }
  if (p === '/api/staff' && method === 'POST') {
    needAdmin();
    const b = await readJson(req), name = str(b.name, 40);
    if (!name) throw new HttpError(400, 'Skriv ett namn.');
    const u = { id: newId(), name, role: b.role === 'admin' ? 'admin' : 'staff', codeHash: checkCode(b.code), created: new Date().toISOString() };
    db.staff.push(u); commit(); return sendJson(res, 200, { staff: publicUser(u) });
  }
  if ((m = p.match(/^\/api\/staff\/([\w-]+)$/)) && (method === 'PUT' || method === 'DELETE')) {
    needAdmin();
    const u = db.staff.find((x) => x.id === m[1]);
    if (!u) throw new HttpError(404, 'Personen finns inte längre.');
    const admins = db.staff.filter((x) => x.role === 'admin');
    if (method === 'DELETE') {
      if (u.role === 'admin' && admins.length === 1) throw new HttpError(400, 'Det måste finnas minst en admin.');
      db.staff = db.staff.filter((x) => x !== u); dropSessions(u.id); db.pushSubs = db.pushSubs.filter((s) => s.sid !== u.id);
    } else {
      const b = await readJson(req);
      const name = 'name' in b ? str(b.name, 40) : u.name, role = 'role' in b ? (b.role === 'admin' ? 'admin' : 'staff') : u.role;
      if (!name) throw new HttpError(400, 'Skriv ett namn.');
      if (u.role === 'admin' && role !== 'admin' && admins.length === 1) throw new HttpError(400, 'Det måste finnas minst en admin.');
      if (b.code) { u.codeHash = checkCode(b.code, u.id); dropSessions(u.id, u.id === me.id ? a.key : undefined); }
      u.name = name; u.role = role;
    }
    commit(); return sendJson(res, 200, { ok: true });
  }

  // Prep – en gemensam lista som alla kan lägga till i, bocka av och ta bort från
  if (p === '/api/prep' && method === 'POST') { // en sak ({ text, qty }) eller flera ({ items: [...] }) på en gång
    const b = await readJson(req);
    const list = (Array.isArray(b.items) ? b.items.slice(0, 100) : [b])
      .map((y) => ({ text: oneLine(y?.text, 80), qty: oneLine(y?.qty, 30) })).filter((y) => y.text);
    if (!list.length) throw new HttpError(400, 'Skriv vad som ska preppas.');
    if (db.prep.filter((x) => !x.deletedAt && !doneBeforeToday(x)).length + list.length > PREP_CAP) throw new HttpError(400, 'Preplistan är full. Ta bort sådant som är klart först.');
    const at = new Date().toISOString();
    const items = list.map(({ text, qty }) => ({ id: newId(), text, ...(qty ? { qty } : {}), at, sid: me.id, by: me.name }));
    db.prep.push(...items); commit(); return sendJson(res, 200, { item: items[0], items });
  }
  if ((m = p.match(/^\/api\/prep\/([\w-]+)(?:\/(done|undo|restore))?$/)) && ((method === 'POST' && m[2]) || (method === 'DELETE' && !m[2]))) {
    const x = db.prep.find((y) => y.id === m[1]), action = m[2] || 'delete';
    if (!x || (action !== 'restore' && x.deletedAt)) throw new HttpError(404, 'Det finns inte på listan längre.');
    if (action === 'done') x.done = { at: new Date().toISOString(), sid: me.id, by: me.name };
    else if (action === 'undo') delete x.done;
    else if (action === 'restore') delete x.deletedAt;
    else x.deletedAt = new Date().toISOString();
    commit(); return sendJson(res, 200, { ok: true });
  }

  // Prep-listan (förval som admin lägger upp och personalen väljer från)
  if (p === '/api/prep-items' && method === 'POST') {
    needAdmin();
    const b = await readJson(req), category = oneLine(b.category, 30), qty = oneLine(b.qty, 30);
    const names = (Array.isArray(b.names) ? b.names.slice(0, 200) : [b.name]).map((n) => oneLine(n, 60)).filter(Boolean);
    if (!names.length) throw new HttpError(400, 'Skriv ett namn.');
    const live = db.prepItems.filter((x) => !x.deletedAt), have = new Set(live.map((x) => x.name.toLowerCase()));
    const now = new Date().toISOString(), items = [];
    for (const name of names) {
      if (have.has(name.toLowerCase())) continue;
      have.add(name.toLowerCase());
      items.push({ id: newId(), name, ...(category ? { category } : {}), ...(qty ? { qty } : {}), created: now });
    }
    if (!items.length) throw new HttpError(409, names.length === 1 ? 'Den finns redan i prep-listan.' : 'Alla finns redan i prep-listan.');
    if (live.length + items.length > PREP_ITEMS_CAP) throw new HttpError(400, 'Prep-listan är full.');
    db.prepItems.push(...items); commit(); return sendJson(res, 200, { items, skipped: names.length - items.length });
  }
  if ((m = p.match(/^\/api\/prep-items\/([\w-]+)(\/restore)?$/)) && ((method === 'POST' && m[2]) || ((method === 'PUT' || method === 'DELETE') && !m[2]))) {
    needAdmin();
    const x = db.prepItems.find((y) => y.id === m[1] && (m[2] ? y.deletedAt : !y.deletedAt));
    if (!x) throw new HttpError(404, 'Den finns inte i prep-listan längre.');
    if (m[2]) delete x.deletedAt;
    else if (method === 'DELETE') x.deletedAt = new Date().toISOString();
    else {
      const b = await readJson(req), name = 'name' in b ? oneLine(b.name, 60) : x.name;
      if (!name) throw new HttpError(400, 'Skriv ett namn.');
      if (db.prepItems.some((y) => y !== x && !y.deletedAt && y.name.toLowerCase() === name.toLowerCase())) throw new HttpError(409, 'Det finns redan en prep med det namnet.');
      x.name = name;
      for (const k of ['category', 'qty']) if (k in b) { const v = oneLine(b[k], 30); if (v) x[k] = v; else delete x[k]; }
      x.updated = new Date().toISOString();
    }
    commit(); return sendJson(res, 200, { ok: true });
  }

  // Kylar och frysar
  if (p === '/api/units' && method === 'POST') {
    needAdmin();
    const now = new Date().toISOString(), u = { ...cleanUnit(await readJson(req)), id: newId(), created: now, updated: now };
    db.units.push(u); commit(); return sendJson(res, 200, { unit: u });
  }
  if ((m = p.match(/^\/api\/units\/([\w-]+)$/)) && (method === 'PUT' || method === 'DELETE')) {
    needAdmin();
    const u = db.units.find((x) => x.id === m[1] && !x.deletedAt);
    if (!u) throw new HttpError(404, 'Kylen/frysen finns inte längre.');
    if (method === 'DELETE') u.deletedAt = new Date().toISOString();
    else Object.assign(u, cleanUnit(await readJson(req), u), { updated: new Date().toISOString() });
    commit(); return sendJson(res, 200, { ok: true });
  }
  if ((m = p.match(/^\/api\/units\/([\w-]+)\/restore$/)) && method === 'POST') {
    needAdmin();
    const u = db.units.find((x) => x.id === m[1]);
    if (!u) throw new HttpError(404, 'Kylen/frysen finns inte längre.');
    delete u.deletedAt; commit(); return sendJson(res, 200, { ok: true });
  }
  if ((m = p.match(/^\/api\/units\/([\w-]+)\/temps$/)) && method === 'POST') {
    const u = db.units.find((x) => x.id === m[1] && !x.deletedAt);
    if (!u) throw new HttpError(404, 'Kylen/frysen finns inte längre.');
    const b = await readJson(req), v = temp(b.v), note = str(b.note, 300);
    if (!(v >= -60 && v <= 60)) throw new HttpError(400, 'Skriv en temperatur, t.ex. 4,5 eller −18.');
    const e = { id: newId(), at: new Date().toISOString(), sid: me.id, by: me.name, v, lim: u.max, ...(note ? { note } : {}) };
    const h = db.temps[u.id] || (db.temps[u.id] = []);
    h.push(e); if (h.length > TEMP_CAP) h.splice(0, h.length - TEMP_CAP);
    commit(); return sendJson(res, 200, { reading: e });
  }
  if ((m = p.match(/^\/api\/units\/([\w-]+)\/temps\/([\w-]+)$/)) && (method === 'PUT' || method === 'DELETE')) {
    const h = db.temps[m[1]] || [], i = h.findIndex((x) => x.id === m[2]), e = h[i];
    if (!e) throw new HttpError(404, 'Mätningen finns inte längre.');
    if (e.sid !== me.id && !isAdmin) throw new HttpError(403, 'Bara den som mätte (eller admin) kan ändra mätningen.');
    const old = Date.now() - Date.parse(e.at) > 24 * 36e5;
    if (method === 'DELETE') {
      if (old) throw new HttpError(400, 'Mätningar som är äldre än ett dygn kan inte tas bort.');
      h.splice(i, 1);
    } else {
      if (old && !isAdmin) throw new HttpError(400, 'Mätningen är äldre än ett dygn. Be admin skriva åtgärden.');
      const note = str((await readJson(req)).note, 300);
      if (note) { e.note = note; if (me.id !== e.sid) e.noteBy = me.name; else delete e.noteBy; } else { delete e.note; delete e.noteBy; }
    }
    commit(); return sendJson(res, 200, { ok: true });
  }
  if (p === '/api/temps.csv' && method === 'GET') {
    needAdmin();
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="gor-temperaturer-${localDay(new Date())}.csv"` });
    return res.end(tempCsvExport());
  }

  if (p === '/api/board' && method === 'PUT') {
    needAdmin();
    const b = await readJson(req);
    db.board = { text: str(b.text, 500), at: new Date().toISOString(), by: me.name };
    commit();
    let push = null; // skicka även som notis till alla andra som har slagit på notiser
    if (b.notify && db.board.text) push = await pushMany(db.pushSubs.filter((s) => s.sid !== me.id), { title: APP_NAME, body: `${me.name}: ${db.board.text}`, tag: 'board', url: '/#idag' });
    return sendJson(res, 200, { ok: true, push });
  }

  // Notiser
  if (p === '/api/push/key' && method === 'GET') return sendJson(res, 200, { key: VAPID.publicKey });
  if (p === '/api/push/subscribe' && method === 'POST') {
    const b = await readJson(req), endpoint = String(b.endpoint || ''), p256dh = String(b.keys?.p256dh || ''), auth = String(b.keys?.auth || '');
    if (endpoint.length > 1000 || !pushEndpointOk(endpoint) || unb64u(p256dh).length !== 65 || unb64u(auth).length !== 16) throw new HttpError(400, 'Notiser stöds inte i den här webbläsaren.');
    db.pushSubs = db.pushSubs.filter((s) => s.endpoint !== endpoint);
    db.pushSubs.push({ endpoint, keys: { p256dh, auth }, sid: me.id, created: new Date().toISOString() });
    const mine = db.pushSubs.filter((s) => s.sid === me.id);
    if (mine.length > 10) db.pushSubs = db.pushSubs.filter((s) => s !== mine[0]);
    if (db.pushSubs.length > 500) db.pushSubs.splice(0, db.pushSubs.length - 500);
    const host = String(req.headers.host || '');
    if (/^[\w.-]+(:\d+)?$/.test(host)) db.pushSubject = `${isHttps(req) ? 'https' : 'http'}://${host}`; // kontaktadress till push-tjänsterna = appens adress
    commit(); return sendJson(res, 200, { ok: true });
  }
  if (p === '/api/push/unsubscribe' && method === 'POST') {
    const endpoint = String((await readJson(req)).endpoint || '');
    db.pushSubs = db.pushSubs.filter((s) => !(s.endpoint === endpoint && s.sid === me.id));
    commit(); return sendJson(res, 200, { ok: true });
  }
  if (p === '/api/push/test' && method === 'POST') {
    const r = await pushMany(db.pushSubs.filter((s) => s.sid === me.id), { title: APP_NAME, body: tr('Notiser är påslagna. Så här ser de ut.'), tag: 'test', url: '/#idag' });
    return sendJson(res, 200, r);
  }
  if (p === '/api/export.csv' && method === 'GET') {
    needAdmin();
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="gor-historik-${localDay(new Date())}.csv"` });
    return res.end(csvExport());
  }
  throw new HttpError(404, 'Hittades inte.');
}

// ---------- Statiska filer ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8' };
const htmlEsc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const BODY_CLASS = [!FEATURES.temp && 'no-temp', !FEATURES.prep && 'no-prep'].filter(Boolean).join(' ');
function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(400); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Hittades inte.'); }
    const ext = path.extname(file);
    res.writeHead(200, { 'Content-Type': TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ['.woff2', '.png'].includes(ext) ? 'public, max-age=604800' : 'no-cache' });
    if (ext === '.html') buf = buf.toString('utf8').replace(/\{\{([\s\S]*?)\}\}/g, (_, k) => tr(k)) // {{text}} = text som översätts
      .replaceAll('__APP_NAME__', htmlEsc(APP_NAME)).replace('__BODY_CLASS__', BODY_CLASS).replace('__LANG__', LANG);
    else if (ext === '.webmanifest') buf = buf.toString('utf8').replace(/\{\{([\s\S]*?)\}\}/g, (_, k) => JSON.stringify(tr(k)).slice(1, -1))
      .replaceAll('__APP_NAME__', JSON.stringify(APP_NAME).slice(1, -1)).replace('__LANG__', LANG);
    res.end(buf);
  });
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  if (isHttps(req)) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    serveStatic(req, res, url);
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (status === 500) console.error(e);
    if (!res.headersSent) sendJson(res, status, { error: tr(status === 500 ? 'Något gick fel på servern.' : e.message) });
    else res.end();
  }
});
// ---------- Återställ admin-kod (ADMIN_RESET=Namn:1234) ----------
// För den som är utloggad överallt och har glömt sin kod. Sätts som variabel i Railway och används en gång per värde:
// personen får koden och blir admin (finns inget konto med namnet skapas ett). Ta sedan bort variabeln.
const ADMIN_RESET = String(process.env.ADMIN_RESET || '').trim();
function adminReset() {
  if (!ADMIN_RESET) return;
  const m = ADMIN_RESET.match(/^(.*?)[\s:=]+(\d{4})$/), name = m ? m[1].replace(/\s+/g, ' ').trim().slice(0, 40) : '';
  if (!m || !name) { console.error('ADMIN_RESET har fel format. Skriv till exempel: Joseph:4821'); return; }
  const fp = crypto.createHash('sha256').update(`${SECRET}|${name.toLowerCase()}|${m[2]}`).digest('hex'); // samma namn och kod används bara en gång
  if (db.adminReset === fp) { console.log('ADMIN_RESET är redan använd. Ta bort variabeln ADMIN_RESET i Railway.'); return; }
  const hash = codeHash(m[2]), user = db.staff.find((u) => u.name.toLowerCase() === name.toLowerCase());
  const other = db.staff.find((u) => u.codeHash === hash && u !== user);
  if (other) { console.error(`ADMIN_RESET: koden används redan av ${other.name}. Välj en annan kod.`); return; }
  if (user) { user.codeHash = hash; user.role = 'admin'; }
  else db.staff.push({ id: newId(), name, role: 'admin', codeHash: hash, created: new Date().toISOString() });
  db.adminReset = fp; persist();
  console.log(`ADMIN_RESET: ${user ? user.name : name} har fått den nya koden och är admin${user ? '' : ' (nytt konto)'}. Ta nu bort variabeln ADMIN_RESET i Railway.`);
}
adminReset();

server.listen(PORT, () => {
  console.log(`${APP_NAME} körs på port ${PORT} (data i ${DATA_DIR}, språk ${LANG})${OFF.size ? ` – avstängt: ${[...OFF].join(', ')}` : ''}`);
  if (NO_VOLUME) console.error('VARNING: ingen volym är kopplad till tjänsten i Railway. All data försvinner vid nästa omstart eller uppdatering. Lägg till en volym på tjänsten.');
});
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { for (const c of clients) c.end(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); });
