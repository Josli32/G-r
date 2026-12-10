'use strict';
// Språk: alla texter i appen ska ha en engelsk översättning, och APP_LANG=en ska ge engelska överallt.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const EN = require('../public/i18n-en.js');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

// Alla strängar inom tr(...)/trn(...) i appen, och inom HttpError(...)/tr(...) i servern
function callKeys(src, names) {
  const keys = new Set(), re = new RegExp(`\\b(?:${names.join('|')})\\(`, 'g'); let m;
  while ((m = re.exec(src))) {
    let i = m.index + m[0].length, depth = 1, q = null; const start = i;
    for (; i < src.length && depth; i++) {
      const c = src[i];
      if (q) { if (c === '\\') i++; else if (c === q) q = null; continue; }
      if (c === "'" || c === '`' || c === '"') q = c; else if (c === '(') depth++; else if (c === ')') depth--;
    }
    for (const k of src.slice(start, i - 1).matchAll(/'((?:[^'\\]|\\.)*)'/g)) keys.add(k[1]);
  }
  return keys;
}
const NOT_TEXT = new Set([', ', 'admin', 'frys', 'number']);

test('varje svensk text har en engelsk översättning', () => {
  const html = read('public/index.html') + read('public/manifest.webmanifest');
  const keys = new Set([
    ...[...html.matchAll(/\{\{([\s\S]*?)\}\}/g)].map((m) => m[1]),
    ...callKeys(read('public/app.js'), ['tr', 'trn']),
    ...callKeys(read('server.js'), ['HttpError', 'tr']),
    ...[...read('server.js').matchAll(/\[('[^\]]+')\]\.map\(tr\)/g)].flatMap((m) => [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1])),
  ].filter((k) => /[a-zåäö]/i.test(k) && !NOT_TEXT.has(k)));
  const missing = [...keys].filter((k) => typeof EN[k] !== 'string');
  assert.deepEqual(missing, [], 'saknar översättning');
  assert.ok(keys.size > 250);
  for (const [k, v] of Object.entries(EN)) {
    if (Array.isArray(v)) continue;
    for (const ph of k.match(/\{\w+\}/g) || []) assert.ok(v.includes(ph), `${ph} saknas i översättningen av "${k}"`);
    for (const ph of k.match(/__\w+__/g) || []) assert.ok(v.includes(ph), `${ph} saknas i översättningen av "${k}"`);
  }
  for (const a of ['__DS', '__DL', '__MS', '__ML']) assert.equal(EN[a].length, a.endsWith('S') && a !== '__MS' && a !== '__ML' ? 7 : (a.startsWith('__M') ? 12 : 7));
});

const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
async function start(env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gor-lang-')), port = await freePort(), url = `http://127.0.0.1:${port}`;
  const proc = spawn(process.execPath, [path.join(root, 'server.js')], { env: { ...process.env, PORT: String(port), DATA_DIR: dir, ...env }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(url + '/healthz')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  let cookie = '';
  const call = async (method, u, body) => {
    const r = await fetch(url + u, { method, headers: { 'X-KS': '1', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch {} return { status: r.status, json, text };
  };
  return { call, stop: () => { proc.kill(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('APP_LANG=en: sidan, felmeddelanden och historikfilen på engelska', async () => {
  const s = await start({ APP_LANG: 'en', APP_NAME: 'Gör Service', DISABLE: 'temp,prep' });
  try {
    const html = (await s.call('GET', '/')).text;
    assert.match(html, /<html lang="en">/);
    assert.equal(html.includes('{{'), false);
    for (const t of ['Sign in', 'Enter your four-digit code.', 'Forgot your code? Ask Joseph.', 'Welcome to Gör Service', 'New task for today…', 'Download history'])
      assert.ok(html.includes(t), t);
    for (const sv of ['Logga in', 'Glömt koden', 'Ladda ner historik', 'Hämtar']) assert.equal(html.includes(sv), false, sv);
    const man = JSON.parse((await s.call('GET', '/manifest.webmanifest')).text);
    assert.deepEqual([man.lang, man.name], ['en', 'Gör Service']);

    assert.equal((await s.call('POST', '/api/setup', { name: 'Joseph', code: '12' })).json.error, 'The code must be exactly 4 digits.');
    assert.equal((await s.call('POST', '/api/setup', { name: 'Joseph', code: '1357' })).status, 200);
    assert.equal((await s.call('POST', '/api/tasks', { title: 'Wipe menus', freq: 'daily' })).json.task.zone, 'Other');
    assert.equal((await s.call('POST', '/api/tasks', { title: 'X', freq: 'weekly', days: [] })).json.error, 'Choose at least one weekday.');
    const csv = (await s.call('GET', '/api/export.csv')).text;
    assert.match(csv.replace(/^\uFEFF/, ''), /^Date;Time;Routine;Area;Done by/);
  } finally { s.stop(); }
});

test('utan APP_LANG är allt på svenska som förut', async () => {
  const s = await start({});
  try {
    const html = (await s.call('GET', '/')).text;
    assert.match(html, /<html lang="sv">/);
    assert.equal(html.includes('{{'), false);
    for (const t of ['Logga in', 'Glömt koden? Fråga Joseph.', 'Välkommen till Gör', 'Ladda ner historik']) assert.ok(html.includes(t), t);
    assert.equal((await s.call('POST', '/api/setup', { name: 'Joseph', code: '12' })).json.error, 'Koden ska vara exakt 4 siffror.');
  } finally { s.stop(); }
});
