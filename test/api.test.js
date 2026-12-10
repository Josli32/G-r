'use strict';
// Kör med: npm test  (startar en server på en ledig port med en tillfällig datamapp)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');

let proc, base, dataDir;
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });

function client() {
  let cookie = '';
  return async (method, url, body, extra = {}) => {
    const headers = { 'X-KS': '1', ...(cookie ? { Cookie: cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...extra };
    const r = await fetch(base + url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch {}
    return { status: r.status, json, text, headers: r.headers };
  };
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gor-'));
  const port = await freePort(); base = `http://127.0.0.1:${port}`;
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, TZ: 'Europe/Stockholm' }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(base + '/healthz')).ok) return; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  throw new Error('Servern startade inte');
});
after(() => { proc.kill(); fs.rmSync(dataDir, { recursive: true, force: true }); });

test('hela flödet: uppsättning, personal, rutiner, avbockning och behörigheter', async () => {
  const boss = client(), anna = client(), stranger = client();

  let r = await stranger('GET', '/api/me');
  assert.equal(r.json.setup, true);
  assert.equal((await stranger('GET', '/api/state')).status, 401);

  r = await boss('POST', '/api/setup', { name: 'Chefen', code: '1234' });
  assert.equal(r.status, 200); assert.equal(r.json.me.role, 'admin');
  assert.equal((await stranger('POST', '/api/setup', { name: 'Inkräktare', code: '9999' })).status, 409, 'bara första gången');

  assert.equal((await boss('POST', '/api/staff', { name: 'Anna', code: '1234' })).status, 409, 'koder måste vara unika');
  r = await boss('POST', '/api/staff', { name: 'Anna', code: '5678', role: 'staff' });
  assert.equal(r.status, 200);
  const annaId = r.json.staff.id;
  assert.match((await boss('GET', '/api/staff/new-code')).json.code, /^\d{4}$/);

  r = await boss('POST', '/api/tasks', { title: 'Golvbrunnar', zone: 'Golv & avlopp', freq: 'daily' });
  assert.equal(r.status, 200);
  const taskId = r.json.task.id;
  assert.equal((await boss('POST', '/api/tasks', { title: 'X', freq: 'weekly', days: [] })).status, 400, 'veckodag krävs');

  assert.equal((await anna('POST', '/api/login', { code: '0000' })).status, 401);
  r = await anna('POST', '/api/login', { code: '5678' });
  assert.equal(r.status, 200); assert.equal(r.json.me.name, 'Anna');

  assert.equal((await anna('POST', '/api/tasks', { title: 'Hack', freq: 'daily' })).status, 403, 'personal får inte skapa rutiner');
  assert.equal((await anna('GET', '/api/export.csv')).status, 403);
  assert.equal((await anna('POST', `/api/tasks/${taskId}/done`, undefined, { 'X-KS': '' })).status, 403, 'kräver X-KS-huvud');

  assert.equal((await anna('POST', `/api/tasks/${taskId}/done`)).status, 200);
  r = await anna('GET', '/api/state');
  assert.equal(r.json.done[taskId].length, 1);
  assert.equal(r.json.done[taskId][0].by, 'Anna');
  assert.equal(r.json.staff.some((s) => 'codeHash' in s), false, 'kodhashar skickas aldrig ut');

  r = await boss('GET', '/api/export.csv');
  assert.equal(r.status, 200); assert.match(r.text, /Golvbrunnar;Golv & avlopp;Anna/);

  assert.equal((await anna('POST', `/api/tasks/${taskId}/undo`)).status, 200);
  assert.equal((await anna('POST', `/api/tasks/${taskId}/undo`)).status, 400, 'inget kvar att ångra');

  assert.equal((await boss('PUT', `/api/staff/${annaId}`, { code: '2468' })).status, 200);
  assert.equal((await anna('GET', '/api/state')).status, 401, 'ny kod loggar ut personen');
  assert.equal((await anna('POST', '/api/login', { code: '2468' })).status, 200);

  const me = (await boss('GET', '/api/me')).json.me;
  assert.equal((await boss('DELETE', `/api/staff/${me.id}`)).status, 400, 'sista admin kan inte tas bort');
  assert.equal((await boss('DELETE', `/api/staff/${annaId}`)).status, 200);
  assert.equal((await anna('GET', '/api/state')).status, 401, 'borttagen person loggas ut');

  assert.equal((await boss('DELETE', `/api/tasks/${taskId}`)).status, 200);
  assert.equal((await boss('GET', '/api/state')).json.tasks.length, 0);
  assert.equal((await boss('POST', `/api/tasks/${taskId}/restore`)).status, 200);
  assert.equal((await boss('GET', '/api/state')).json.tasks.length, 1);

  assert.ok(fs.existsSync(path.join(dataDir, 'db.json')));
  assert.ok(fs.readdirSync(path.join(dataDir, 'backups')).length >= 1);
  assert.equal(fs.readFileSync(path.join(dataDir, 'db.json'), 'utf8').includes('5678'), false, 'koder sparas inte i klartext');
});

test('temperaturer: kylar och frysar, mätningar, åtgärd och logg', async () => {
  const boss = client(), bo = client(), eva = client();
  assert.equal((await boss('POST', '/api/login', { code: '1234' })).status, 200);
  assert.equal((await boss('POST', '/api/staff', { name: 'Bo', code: '3141' })).status, 200);
  assert.equal((await boss('POST', '/api/staff', { name: 'Eva', code: '2718' })).status, 200);
  assert.equal((await bo('POST', '/api/login', { code: '3141' })).status, 200);
  assert.equal((await eva('POST', '/api/login', { code: '2718' })).status, 200);

  assert.equal((await bo('POST', '/api/units', { name: 'Kyl 1', kind: 'kyl' })).status, 403, 'bara admin lägger till kylar');
  assert.equal((await boss('POST', '/api/units', { name: 'X', kind: 'toString' })).status, 400);
  assert.equal((await boss('POST', '/api/units', { name: 'X', kind: 'kyl', max: '99' })).status, 400, 'orimlig gräns');
  let r = await boss('POST', '/api/units', { name: 'Kyl 1', kind: 'kyl' });
  assert.equal(r.status, 200); assert.equal(r.json.unit.max, 8, 'standardgräns för kyl');
  const kyl = r.json.unit.id;
  r = await boss('POST', '/api/units', { name: 'Frys 1', kind: 'frys' });
  assert.equal(r.json.unit.max, -18, 'standardgräns för frys');
  const frys = r.json.unit.id;

  assert.equal((await bo('POST', `/api/units/${kyl}/temps`, { v: '' })).status, 400, 'tom temperatur nekas');
  assert.equal((await bo('POST', `/api/units/${kyl}/temps`, { v: 'kallt' })).status, 400);
  r = await bo('POST', `/api/units/${kyl}/temps`, { v: '4,25' });
  assert.equal(r.status, 200); assert.equal(r.json.reading.v, 4.3); assert.equal(r.json.reading.lim, 8);
  const ok = r.json.reading;
  r = await bo('POST', `/api/units/${frys}/temps`, { v: '−12' });
  const warm = r.json.reading; assert.equal(warm.v, -12);

  assert.equal((await eva('PUT', `/api/units/${frys}/temps/${warm.id}`, { note: 'Hack' })).status, 403, 'andra får inte ändra mätningen');
  assert.equal((await eva('DELETE', `/api/units/${kyl}/temps/${ok.id}`)).status, 403);
  assert.equal((await boss('PUT', `/api/units/${frys}/temps/${warm.id}`, { note: 'Flyttade varorna till kylrummet' })).status, 200);
  r = await eva('GET', '/api/state');
  assert.equal(r.json.units.length, 2);
  assert.equal(r.json.temps[frys][0].note, 'Flyttade varorna till kylrummet');
  assert.equal(r.json.temps[frys][0].noteBy, 'Chefen');

  assert.equal((await boss('PUT', `/api/units/${frys}`, { name: 'Frys 1', kind: 'frys', max: '-20' })).status, 200);
  assert.equal((await boss('GET', '/api/state')).json.units.find((u) => u.id === frys).max, -20);

  assert.equal((await bo('GET', '/api/temps.csv')).status, 403);
  r = await boss('GET', '/api/temps.csv');
  assert.match(r.text, /Frys 1;Frys;-12;-18;Ja;Flyttade varorna till kylrummet;Bo/, 'gränsen vid mättillfället sparas');
  assert.match(r.text, /Kyl 1;Kyl;4,3;8;Nej;;Bo/);

  assert.equal((await boss('DELETE', `/api/units/${frys}`)).status, 200);
  r = await bo('GET', '/api/state');
  assert.equal(r.json.units.length, 1); assert.equal(r.json.temps[frys], undefined);
  assert.equal((await bo('POST', `/api/units/${frys}/temps`, { v: '-18' })).status, 404);
  assert.match((await boss('GET', '/api/temps.csv')).text, /Frys 1/, 'loggen finns kvar när kylen tas bort');
  assert.equal((await boss('POST', `/api/units/${frys}/restore`)).status, 200);
  assert.equal((await bo('GET', '/api/state')).json.units.length, 2);

  assert.equal((await bo('DELETE', `/api/units/${kyl}/temps/${ok.id}`)).status, 200, 'man kan ångra sin egen mätning');
  assert.equal((await bo('GET', '/api/state')).json.temps[kyl], undefined);
});

test('prep: alla kan lägga till, bocka av och ta bort', async () => {
  const bo = client(), eva = client(), stranger = client();
  assert.equal((await bo('POST', '/api/login', { code: '3141' })).status, 200);
  assert.equal((await eva('POST', '/api/login', { code: '2718' })).status, 200);

  assert.equal((await stranger('POST', '/api/prep', { text: 'Lök' })).status, 401);
  assert.equal((await bo('POST', '/api/prep', { text: '  ' })).status, 400, 'tom rad nekas');
  let r = await bo('POST', '/api/prep', { text: 'Skär lök', qty: '2 kg' });
  assert.equal(r.status, 200); const lok = r.json.item.id;
  r = await eva('POST', '/api/prep', { text: 'Koka fond' });
  const fond = r.json.item.id;

  r = await eva('GET', '/api/state');
  assert.deepEqual(r.json.prep.map((x) => [x.text, x.qty, x.by]), [['Skär lök', '2 kg', 'Bo'], ['Koka fond', undefined, 'Eva']]);

  assert.equal((await eva('POST', `/api/prep/${lok}/done`)).status, 200, 'vem som helst kan bocka av');
  r = await bo('GET', '/api/state');
  assert.equal(r.json.prep.find((x) => x.id === lok).done.by, 'Eva');
  assert.equal((await bo('POST', `/api/prep/${lok}/undo`)).status, 200);
  assert.equal((await bo('GET', '/api/state')).json.prep.find((x) => x.id === lok).done, undefined);

  assert.equal((await bo('DELETE', `/api/prep/${fond}`)).status, 200, 'vem som helst kan ta bort');
  assert.equal((await eva('GET', '/api/state')).json.prep.length, 1);
  assert.equal((await bo('POST', `/api/prep/${fond}/done`)).status, 404);
  assert.equal((await bo('POST', `/api/prep/${fond}/restore`)).status, 200, 'borttagning kan ångras');
  assert.equal((await eva('GET', '/api/state')).json.prep.length, 2);
  assert.equal((await bo('GET', `/api/prep/${fond}`)).status, 404);
});

test('prep-listan: admin lägger upp förval, personalen lägger till flera på en gång', async () => {
  const boss = client(), bo = client();
  assert.equal((await boss('POST', '/api/login', { code: '1234' })).status, 200);
  assert.equal((await bo('POST', '/api/login', { code: '3141' })).status, 200);

  assert.equal((await bo('POST', '/api/prep-items', { name: 'Lök' })).status, 403, 'bara admin ändrar prep-listan');
  let r = await boss('POST', '/api/prep-items', { names: ['Skär lök', ' Picka   persilja ', '', 'skär LÖK'], category: 'Grönsaker', qty: '2 kg' });
  assert.equal(r.status, 200); assert.equal(r.json.items.length, 2); assert.equal(r.json.skipped, 1, 'dubbletter hoppas över');
  assert.equal(r.json.items[1].name, 'Picka persilja');
  const [lok, persilja] = r.json.items.map((x) => x.id);
  assert.equal((await boss('POST', '/api/prep-items', { name: 'Skär lök' })).status, 409);
  r = await boss('POST', '/api/prep-items', { name: 'Koka fond' });
  const fond = r.json.items[0].id;
  assert.equal(r.json.items[0].category, undefined);

  assert.equal((await boss('PUT', `/api/prep-items/${fond}`, { name: 'Picka persilja' })).status, 409, 'namn måste vara unika');
  assert.equal((await boss('PUT', `/api/prep-items/${fond}`, { name: 'Koka kycklingfond', category: 'Såser', qty: '10 l' })).status, 200);
  assert.equal((await boss('PUT', `/api/prep-items/${persilja}`, { qty: '' })).status, 200);
  r = await bo('GET', '/api/state');
  assert.deepEqual(r.json.prepItems.map((x) => [x.name, x.category, x.qty]),
    [['Skär lök', 'Grönsaker', '2 kg'], ['Picka persilja', 'Grönsaker', undefined], ['Koka kycklingfond', 'Såser', '10 l']]);

  const before = r.json.prep.length;
  r = await bo('POST', '/api/prep', { items: [{ text: 'Skär lök', qty: '3 kg' }, { text: 'Koka kycklingfond', qty: '' }, { text: '' }] });
  assert.equal(r.status, 200); assert.equal(r.json.items.length, 2);
  r = await bo('GET', '/api/state');
  assert.equal(r.json.prep.length, before + 2);
  assert.ok(r.json.prep.some((x) => x.text === 'Skär lök' && x.qty === '3 kg' && x.by === 'Bo'));

  assert.equal((await boss('DELETE', `/api/prep-items/${lok}`)).status, 200);
  assert.equal((await bo('GET', '/api/state')).json.prepItems.length, 2);
  assert.equal((await boss('POST', `/api/prep-items/${lok}/restore`)).status, 200);
  assert.equal((await bo('GET', '/api/state')).json.prepItems.length, 3);
  assert.equal((await boss('POST', `/api/prep-items/${lok}/restore`)).status, 404, 'finns redan');
});

test('import av rutiner: flera på en gång, dubbletter hoppas över', async () => {
  const boss = client(), bo = client();
  assert.equal((await boss('POST', '/api/login', { code: '1234' })).status, 200);
  assert.equal((await bo('POST', '/api/login', { code: '3141' })).status, 200);
  const { parseRoutines } = require('../public/parse-routines.js');
  const { tasks } = parseRoutines(fs.readFileSync(path.join(__dirname, 'fixtures', 'veckorutiner.txt'), 'utf8'));

  assert.equal((await bo('POST', '/api/tasks/import', { tasks })).status, 403, 'bara admin importerar');
  assert.equal((await boss('POST', '/api/tasks/import', { tasks: [] })).status, 400);
  assert.equal((await boss('POST', '/api/tasks/import', { tasks: [{ title: 'X', freq: 'weekly', days: [] }] })).status, 400, 'ogiltig rutin stoppar hela importen');
  const before = (await boss('GET', '/api/state')).json.tasks.length;
  let r = await boss('POST', '/api/tasks/import', { tasks });
  assert.equal(r.status, 200); assert.deepEqual(r.json, { created: 20, skipped: 0 });
  r = await boss('POST', '/api/tasks/import', { tasks });
  assert.deepEqual(r.json, { created: 0, skipped: 20 }, 'samma import igen skapar inga dubbletter');
  const st = (await bo('GET', '/api/state')).json.tasks;
  assert.equal(st.length, before + 20);
  const t = st.find((x) => x.title === 'Byt ut brödtorn');
  assert.deepEqual([t.zone, t.freq, t.days], ['Specialstäd', 'weekly', [1, 4, 5]]);
});

test('bocka av alla i ett tryck, och ångra', async () => {
  const boss = client(), bo = client(), eva = client();
  assert.equal((await boss('POST', '/api/login', { code: '1234' })).status, 200);
  assert.equal((await bo('POST', '/api/login', { code: '3141' })).status, 200);
  assert.equal((await eva('POST', '/api/login', { code: '2718' })).status, 200);
  const ids = [];
  for (const title of ['Alla A', 'Alla B', 'Alla C']) ids.push((await boss('POST', '/api/tasks', { title, zone: 'Test', freq: 'daily' })).json.task.id);

  assert.equal((await bo('POST', '/api/tasks/done', { ids: ['finnsinte'] })).status, 404);
  let r = await bo('POST', '/api/tasks/done', { ids: [...ids, ids[0], 'finnsinte'] });
  assert.equal(r.status, 200); assert.equal(r.json.done, 3, 'dubbletter och okända hoppas över');
  const at = r.json.at;
  let st = (await eva('GET', '/api/state')).json;
  assert.ok(ids.every((id) => st.done[id].at(-1).by === 'Bo' && st.done[id].at(-1).at === at));

  assert.equal((await eva('POST', `/api/tasks/${ids[2]}/done`)).status, 200, 'Eva bockar av C igen efteråt');
  assert.deepEqual((await eva('POST', '/api/tasks/undo', { ids, at })).json, { undone: 0 }, 'andra kan inte ångra');
  assert.deepEqual((await bo('POST', '/api/tasks/undo', { ids, at })).json, { undone: 2 }, 'bara samma tryck ångras, inte Evas');
  st = (await eva('GET', '/api/state')).json;
  assert.equal(st.done[ids[0]], undefined);
  assert.equal(st.done[ids[2]].at(-1).by, 'Eva');
});

test('extra uppgift på Idag: alla kan lägga till, det syns vem som la till den', async () => {
  const boss = client(), bo = client(), eva = client();
  assert.equal((await boss('POST', '/api/login', { code: '1234' })).status, 200);
  assert.equal((await bo('POST', '/api/login', { code: '3141' })).status, 200);
  assert.equal((await eva('POST', '/api/login', { code: '2718' })).status, 200);

  assert.equal((await bo('POST', '/api/tasks/quick', { title: '   ' })).status, 400);
  const date = new Date().toLocaleDateString('sv-SE');
  let r = await bo('POST', '/api/tasks/quick', { title: 'Torka av   kylen', date });
  assert.equal(r.status, 200);
  const q = r.json.task;
  assert.deepEqual([q.title, q.freq, q.date, q.quick, q.addedBy], ['Torka av kylen', 'once', date, true, 'Bo']);
  assert.ok((await eva('GET', '/api/state')).json.tasks.some((t) => t.id === q.id && t.addedBy === 'Bo'), 'alla ser den');

  assert.equal((await eva('POST', `/api/tasks/${q.id}/done`)).status, 200, 'vem som helst kan bocka av');
  assert.equal((await eva('POST', `/api/tasks/${q.id}/undo`)).status, 200);
  assert.equal((await eva('PUT', `/api/tasks/${q.id}`, { title: 'Hack' })).status, 403, 'bara admin ändrar');
  assert.equal((await eva('DELETE', `/api/tasks/${q.id}`)).status, 403, 'andra får inte ta bort');
  assert.equal((await bo('DELETE', `/api/tasks/${q.id}`)).status, 200, 'den som la till får ta bort');
  assert.equal((await eva('GET', '/api/state')).json.tasks.some((t) => t.id === q.id), false);
  assert.equal((await eva('POST', `/api/tasks/${q.id}/restore`)).status, 403);
  assert.equal((await bo('POST', `/api/tasks/${q.id}/restore`)).status, 200, 'och ångra');
  assert.equal((await boss('DELETE', `/api/tasks/${q.id}`)).status, 200, 'admin får ta bort');

  const t = (await boss('GET', '/api/state')).json.tasks.find((x) => !x.quick);
  assert.equal((await bo('DELETE', `/api/tasks/${t.id}`)).status, 403, 'personal kan inte ta bort vanliga rutiner');
});

test('på Railway: datan hamnar på volymen, och admin varnas om volym saknas', async () => {
  const start = async (env) => {
    const port = await freePort(), url = `http://127.0.0.1:${port}`;
    const p = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(port), DATA_DIR: '', ...env }, stdio: 'ignore' });
    for (let i = 0; i < 50; i++) { try { if ((await fetch(url + '/healthz')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
    const login = await fetch(url + '/api/setup', { method: 'POST', headers: { 'X-KS': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Chefen', code: '1234' }) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const state = await (await fetch(url + '/api/state', { headers: { Cookie: cookie } })).json();
    p.kill(); return state;
  };
  const vol = fs.mkdtempSync(path.join(os.tmpdir(), 'gor-vol-'));
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'gor-other-'));
  try {
    let s = await start({ RAILWAY_PROJECT_ID: 'p', RAILWAY_VOLUME_MOUNT_PATH: vol, DATA_DIR: other });
    assert.equal(s.noVolume, undefined, 'ingen varning när volym finns');
    assert.ok(fs.existsSync(path.join(vol, 'db.json')), 'datan sparas på volymen');
    assert.equal(fs.existsSync(path.join(other, 'db.json')), false);

    fs.rmSync(other, { recursive: true, force: true });
    s = await start({ RAILWAY_PROJECT_ID: 'p', DATA_DIR: other });
    assert.equal(s.noVolume, true, 'admin varnas när volym saknas på Railway');
  } finally {
    fs.rmSync(vol, { recursive: true, force: true }); fs.rmSync(other, { recursive: true, force: true });
  }
});

test('en kopia för service: eget namn, utan temp och prep (APP_NAME, DISABLE)', async () => {
  // Standardappen: namnet Gör och alla delar på
  let html = await (await fetch(base + '/')).text();
  assert.match(html, /<title>Gör beta 0\.1<\/title>/); assert.match(html, /<body class="">/);
  assert.match(await (await fetch(base + '/manifest.webmanifest')).text(), /"name": "Gör"/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gor-service-'));
  const port = await freePort(), url = `http://127.0.0.1:${port}`;
  const p = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')],
    { env: { ...process.env, PORT: String(port), DATA_DIR: dir, APP_NAME: 'Gör <Service>', DISABLE: 'Temp, prep' }, stdio: 'ignore' });
  try {
    for (let i = 0; i < 50; i++) { try { if ((await fetch(url + '/healthz')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
    html = await (await fetch(url + '/')).text();
    assert.match(html, /<title>Gör &lt;Service&gt; beta 0\.1<\/title>/, 'namnet escapas');
    assert.match(html, /<body class="no-temp no-prep">/);
    assert.match(html, /Välkommen till Gör &lt;Service&gt;/);
    assert.equal(html.includes('__APP_NAME__'), false);
    const man = JSON.parse(await (await fetch(url + '/manifest.webmanifest')).text());
    assert.equal(man.short_name, 'Gör <Service>');

    let cookie = '';
    const call = async (method, u, body) => {
      const r = await fetch(url + u, { method, headers: { 'X-KS': '1', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
      const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
      let json = null; try { json = await r.json(); } catch {} return { status: r.status, json };
    };
    assert.equal((await call('POST', '/api/setup', { name: 'Joseph', code: '1357' })).status, 200);
    assert.equal((await call('POST', '/api/units', { name: 'Kyl 1', kind: 'kyl' })).status, 404, 'temp avstängt');
    assert.equal((await call('GET', '/api/temps.csv')).status, 404);
    assert.equal((await call('POST', '/api/prep', { text: 'Lök' })).status, 404, 'prep avstängt');
    assert.equal((await call('POST', '/api/prep-items', { name: 'Lök' })).status, 404);
    assert.equal((await call('POST', '/api/tasks', { title: 'Torka menyer', zone: 'Matsal', freq: 'daily' })).status, 200, 'rutiner fungerar');
    const st = (await call('GET', '/api/state')).json;
    assert.deepEqual([st.units, st.temps, st.prep, st.prepItems, st.tasks.length], [[], {}, [], [], 1]);
  } finally { p.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('glömd admin-kod: ADMIN_RESET ger ny kod en gång', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gor-reset-'));
  const run = async (env, fn) => {
    const port = await freePort(), url = `http://127.0.0.1:${port}`;
    const p = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(port), DATA_DIR: dir, ADMIN_RESET: '', ...env }, stdio: 'ignore' });
    try {
      for (let i = 0; i < 50; i++) { try { if ((await fetch(url + '/healthz')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
      let cookie = '';
      const call = async (method, u, body) => {
        const r = await fetch(url + u, { method, headers: { 'X-KS': '1', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
        const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
        let json = null; try { json = await r.json(); } catch {} return { status: r.status, json };
      };
      await fn(call);
    } finally { await new Promise((r) => { p.once('exit', r); p.kill(); }); }
  };
  const login = (call, code) => call('POST', '/api/login', { code }).then((r) => r.status);
  try {
    await run({}, async (call) => {
      assert.equal((await call('POST', '/api/setup', { name: 'Joseph Andersson', code: '1357' })).status, 200);
      const me = (await call('GET', '/api/me')).json.me;
      assert.equal((await call('POST', '/api/staff', { name: 'Lina', code: '2468', role: 'staff' })).status, 200);
      assert.equal((await call('PUT', `/api/staff/${me.id}`, { role: 'admin' })).status, 200);
    });
    await run({ ADMIN_RESET: 'joseph  andersson : 4821' }, async (call) => {
      assert.equal(await login(call, '1357'), 401, 'den gamla koden gäller inte längre');
      assert.equal(await login(call, '4821'), 200, 'den nya koden fungerar');
      const st = (await call('GET', '/api/state')).json;
      assert.equal(st.me.role, 'admin'); assert.equal(st.resetVar, true, 'admin påminns om att ta bort variabeln');
      assert.equal((await call('PUT', `/api/staff/${st.me.id}`, { code: '9753' })).status, 200, 'byter kod i appen');
    });
    await run({ ADMIN_RESET: 'Joseph Andersson:4821' }, async (call) => {
      assert.equal(await login(call, '9753'), 200, 'samma värde används inte igen');
    });
    await run({ ADMIN_RESET: 'Lina:1111' }, async (call) => {
      assert.equal(await login(call, '1111'), 200);
      assert.equal((await call('GET', '/api/me')).json.me.role, 'admin', 'personal blir admin');
    });
    await run({ ADMIN_RESET: 'Ny Chef=1111' }, async (call) => {
      assert.equal(await login(call, '1111'), 200, 'koden används redan av Lina – inget nytt konto');
      assert.equal((await call('GET', '/api/me')).json.me.name, 'Lina');
    });
    await run({ ADMIN_RESET: 'Ny Chef 2222' }, async (call) => {
      assert.equal(await login(call, '2222'), 200, 'okänt namn ger ett nytt admin-konto');
      assert.deepEqual([(await call('GET', '/api/me')).json.me.name, (await call('GET', '/api/me')).json.me.role], ['Ny Chef', 'admin']);
    });
    await run({ ADMIN_RESET: 'bara text' }, async (call) => {
      assert.equal(await login(call, '2222'), 200, 'fel format ändrar ingenting');
    });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('inloggningen spärras efter för många felaktiga försök', async () => {
  const c = client(), ip = { 'X-Forwarded-For': '203.0.113.9' };
  for (let i = 0; i < 10; i++) assert.equal((await c('POST', '/api/login', { code: String(9000 + i) }, ip)).status, 401);
  const r = await c('POST', '/api/login', { code: '1234' }, ip);
  assert.equal(r.status, 429, 'även rätt kod nekas under spärren');
});
