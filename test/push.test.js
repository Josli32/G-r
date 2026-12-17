'use strict';
// Notiser (Web Push): en låtsad push-tjänst tar emot det servern skickar, och testet läser det som en telefon skulle.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const { spawn } = require('node:child_process');

const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const b64u = (b) => Buffer.from(b).toString('base64url');

// En "telefon": egna nycklar, och dekryptering enligt RFC 8291 (aes128gcm)
function phone() {
  const ecdh = crypto.createECDH('prime256v1'), pub = ecdh.generateKeys(), auth = crypto.randomBytes(16);
  const decrypt = (body) => {
    const salt = body.subarray(0, 16), rs = body.readUInt32BE(16), idlen = body[20], asPublic = body.subarray(21, 21 + idlen);
    assert.equal(rs, 4096);
    const shared = ecdh.computeSecret(asPublic);
    const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, auth, Buffer.concat([Buffer.from('WebPush: info\0'), pub, asPublic]), 32));
    const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
    const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
    const data = body.subarray(21 + idlen), d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
    d.setAuthTag(data.subarray(data.length - 16));
    const plain = Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]);
    assert.equal(plain[plain.length - 1], 2, 'sista posten avslutas med 0x02');
    return JSON.parse(plain.subarray(0, -1).toString('utf8'));
  };
  return { keys: { p256dh: b64u(pub), auth: b64u(auth) }, decrypt };
}

test('notiser: prenumerera, skicka meddelande som notis, krypterat och signerat', async () => {
  // Låtsad push-tjänst: /ok/* svarar 201, /gone/* svarar 410
  const got = [];
  const ps = http.createServer((req, res) => {
    const chunks = []; req.on('data', (c) => chunks.push(c));
    req.on('end', () => { got.push({ url: req.url, headers: req.headers, body: Buffer.concat(chunks) }); res.writeHead(req.url.startsWith('/gone') ? 410 : 201); res.end(); });
  });
  const pport = await freePort(); await new Promise((r) => ps.listen(pport, '127.0.0.1', r));
  const ep = (p) => `http://127.0.0.1:${pport}${p}`;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gor-push-'));
  const port = await freePort(), url = `http://127.0.0.1:${port}`;
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(port), DATA_DIR: dir, PUSH_TEST_ENDPOINTS: '1', APP_LANG: '', APP_NAME: '' }, stdio: 'ignore' });
  const client = () => { let cookie = ''; return async (method, u, body) => {
    const r = await fetch(url + u, { method, headers: { 'X-KS': '1', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    let json = null; try { json = await r.json(); } catch {} return { status: r.status, json };
  }; };
  try {
    for (let i = 0; i < 50; i++) { try { if ((await fetch(url + '/healthz')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
    const boss = client(), lina = client();
    assert.equal((await boss('POST', '/api/setup', { name: 'Joseph', code: '1357' })).status, 200);
    assert.equal((await boss('POST', '/api/staff', { name: 'Lina', code: '2468' })).status, 200);
    assert.equal((await lina('POST', '/api/login', { code: '2468' })).status, 200);

    const key = (await lina('GET', '/api/push/key')).json.key;
    assert.equal(Buffer.from(key, 'base64url').length, 65, 'VAPID-nyckeln är en okomprimerad P-256-punkt');
    assert.ok(fs.existsSync(path.join(dir, 'vapid.json')), 'nycklarna sparas på volymen');

    const p1 = phone(), p2 = phone(), pBoss = phone();
    assert.equal((await lina('POST', '/api/push/subscribe', { endpoint: 'https://evil.example.com/x', keys: p1.keys })).status, 400, 'bara kända push-tjänster');
    assert.equal((await lina('POST', '/api/push/subscribe', { endpoint: ep('/ok/lina'), keys: { p256dh: 'x', auth: 'y' } })).status, 400, 'ogiltiga nycklar');
    assert.equal((await lina('POST', '/api/push/subscribe', { endpoint: ep('/ok/lina'), keys: p1.keys })).status, 200);
    assert.equal((await lina('POST', '/api/push/subscribe', { endpoint: ep('/gone/lina2'), keys: p2.keys })).status, 200);
    assert.equal((await boss('POST', '/api/push/subscribe', { endpoint: ep('/ok/boss'), keys: pBoss.keys })).status, 200);
    assert.equal((await boss('GET', '/api/state')).json.pushPeople, 1, 'admin ser hur många (andra) som har notiser på');
    assert.equal((await lina('GET', '/api/state')).json.pushPeople, undefined, 'personal ser inte antalet');

    // Lina testar sina notiser
    got.length = 0;
    let r = await lina('POST', '/api/push/test');
    assert.deepEqual(r.json, { sent: 1, failed: 0 });
    assert.equal(got.length, 2, 'båda Linas telefoner fick försök');
    assert.equal(p1.decrypt(got.find((g) => g.url === '/ok/lina').body).body, 'Notiser är påslagna. Så här ser de ut.');

    // Telefonen som svarade 410 är borttagen
    got.length = 0;
    r = await boss('PUT', '/api/board', { text: 'Stor grupp 19:00', notify: true });
    assert.deepEqual(r.json.push, { sent: 1, failed: 0 });
    assert.deepEqual(got.map((g) => g.url), ['/ok/lina'], 'inte till avsändaren, inte till borttagna telefoner');
    const g = got[0];
    assert.equal(g.headers['content-encoding'], 'aes128gcm');
    assert.equal(g.headers.ttl, '86400');
    assert.deepEqual(p1.decrypt(g.body), { title: 'Gör', body: 'Joseph: Stor grupp 19:00', tag: 'board', url: '/#idag' });

    // VAPID: signerad JWT för push-tjänstens adress, med appens publika nyckel
    const m = g.headers.authorization.match(/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/);
    assert.ok(m, g.headers.authorization);
    assert.equal(m[4], key);
    const claims = JSON.parse(Buffer.from(m[2], 'base64url'));
    assert.equal(claims.aud, `http://127.0.0.1:${pport}`);
    assert.equal(claims.sub, url, 'kontaktadressen är appens egen adress');
    assert.ok(claims.exp > Date.now() / 1000 && claims.exp <= Date.now() / 1000 + 24 * 3600);
    const pk = Buffer.from(key, 'base64url');
    const pubKey = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(pk.subarray(1, 33)), y: b64u(pk.subarray(33)) }, format: 'jwk' });
    assert.ok(crypto.verify('sha256', Buffer.from(`${m[1]}.${m[2]}`), { key: pubKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(m[3], 'base64url')), 'signaturen stämmer');

    // Utan kryssrutan skickas ingen notis
    got.length = 0;
    r = await boss('PUT', '/api/board', { text: 'Bara på tavlan' });
    assert.equal(r.json.push, null); assert.equal(got.length, 0);

    // Avregistrera, och borttagen personal tas bort ur listan
    assert.equal((await lina('POST', '/api/push/unsubscribe', { endpoint: ep('/ok/lina') })).status, 200);
    assert.equal((await boss('GET', '/api/state')).json.pushPeople, 0);
    assert.equal((await lina('POST', '/api/push/subscribe', { endpoint: ep('/ok/lina'), keys: p1.keys })).status, 200);
    const linaId = (await boss('GET', '/api/state')).json.staff.find((s) => s.name === 'Lina').id;
    assert.equal((await boss('DELETE', `/api/staff/${linaId}`)).status, 200);
    assert.equal((await boss('GET', '/api/state')).json.pushPeople, 0);
  } finally {
    await new Promise((r) => { proc.once('exit', r); proc.kill(); });
    ps.close(); fs.rmSync(dir, { recursive: true, force: true });
  }
});
