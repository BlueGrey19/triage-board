// Units (#54): teams with a unique character; create, join, rename, character, leave; unit-based sharing;
// the sync of new members; the GitHub App token path.
const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'triage-units-'));
Object.assign(process.env, { TRIAGE_NO_DOTENV: '1', GITHUB_CLIENT_ID: '', GITHUB_CLIENT_SECRET: '', DATA_DIR: dataDir });
const app = require('../../server');
const { createFakeGithub } = require('../helpers/fake-github');
const { unit, memUnits } = require('../helpers/units');
const { unitsFromEnv, normalizeUnits } = require('../../lib/units');

let gh, units, server, base;
before(async () => {
  server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
});
after(async () => { await new Promise(r => server.close(r)); fs.rmSync(dataDir, { recursive: true, force: true }); });
beforeEach(() => { gh = createFakeGithub(); gh.install(); units = memUnits(); app.locals.unitsStoreOverride = units; app.locals.unitsSyncMs = 0; });
afterEach(() => {
  gh.uninstall();
  ['storeOverride', 'sharedStoreFactory', 'githubUser', 'unitsStoreOverride', 'unitsSyncMs'].forEach(k => delete app.locals[k]);
});

async function api(method, url, body) {
  const r = await fetch(base + url, {
    method, headers: { 'X-Triage': '1', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}

// Act as a user with the GitHub calls going to the fake. Each user's own repo is <login>/data.
const SEED = { projects: ['Mine', 'Two'], items: [{ id: 'i-m-1', title: 'M', project: 'Mine', status: 'open' }, { id: 'i-m-2', title: 'M2', project: 'Two', status: 'open' }] };
const OTHER = { projects: ['Theirs'], items: [{ id: 'i-t-1', title: 'T', project: 'Theirs', status: 'open' }] };
function as(login) {
  app.locals.githubUser = { login, token: 'tok-' + login };
  app.locals.storeOverride = gh.store(login === 'me' ? SEED : OTHER, { owner: login, repo: 'data' });
  app.locals.sharedStoreFactory = repo => {
    const [owner, name] = repo.split('/');
    return gh.store(undefined, { owner, repo: name, shared: true });
  };
}
const file = (repo, f) => JSON.parse(gh.repo(repo).files[f]);
const CHAR = { body: 1, color: 2, eyes: 'happy', hat: 'cap', hatColor: 3 };
const create = (name, char = CHAR) => api('POST', '/api/units', { name, char });
const R = 'me/triage-shared-mine';

/* ---------- create, join, rename, character, leave ---------- */

test('create: the creator is the first member; hatColor is null unless the hat takes a colour', async () => {
  as('me');
  const r = await create('  Code Red  ', { ...CHAR, hat: 'tophat', hatColor: 7 });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.unit.char, { ...CHAR, hat: 'tophat', hatColor: null });
  assert.deepEqual([r.body.unit.name, r.body.unit.members], ['Code Red', ['me']]);
  assert.match(units.data()[0].id, /^u-[0-9a-f]{8}$/);
  assert.equal(units.data()[0].createdBy, 'me');
  const g = (await api('GET', '/api/units')).body;
  assert.deepEqual([g.enabled, g.mine, g.units.length], [true, r.body.unit.id, 1]);
  assert.deepEqual(Object.keys(g.units[0]).sort(), ['char', 'id', 'members', 'name']);
  const s = (await api('GET', '/api/session')).body;
  assert.deepEqual([s.units, s.unit.name], [true, 'Code Red']);
});

test('create: every refusal', async () => {
  as('me');
  assert.equal((await create('Code Red')).status, 200);
  assert.equal((await create('Other', { ...CHAR, body: 2 })).body.error, 'You’re already in Code Red. Leave it first.');
  as('ipl');
  const dupName = await create('CODE red', { ...CHAR, body: 2 });
  assert.deepEqual([dupName.status, dupName.body.error], [409, 'There’s already a unit called CODE red.']);
  const dupChar = await create('Blue', CHAR);
  assert.deepEqual([dupChar.status, dupChar.body.error], [409, 'That character belongs to Code Red. Change one part to make it yours.']);
  assert.equal((await create('Blue', { ...CHAR, hatColor: 4 })).status, 200); // a different hat colour is a different character
  as('bob');
  for (const name of ['', '   ', 'x'.repeat(41), 'two\nlines', 5, undefined]) assert.equal((await create(name, { ...CHAR, body: 3 })).status, 400, String(name));
  for (const char of [null, 'x', { ...CHAR, body: 10 }, { ...CHAR, color: 9 }, { ...CHAR, eyes: 'x' }, { ...CHAR, hat: 'x' }, { ...CHAR, hatColor: 11 },
    { ...CHAR, hatColor: null }, { ...CHAR, body: 1.5 }]) assert.equal((await create('Fine', char)).status, 400, JSON.stringify(char));
  assert.equal(units.data().length, 2);
});

test('join, rename and character: any member; names and characters stay unique', async () => {
  as('me'); const a = (await create('Alpha', CHAR)).body.unit;
  as('ipl'); const b = (await create('Beta', { ...CHAR, body: 2 })).body.unit;
  as('bob');
  assert.equal((await api('POST', '/api/units/rename', { name: 'X' })).body.code, 'no-unit');
  assert.equal((await api('POST', '/api/units/character', { char: CHAR })).status, 404);
  assert.equal((await api('POST', '/api/units/join', { id: 'u-nope' })).status, 404);
  const j = await api('POST', '/api/units/join', { id: a.id });
  assert.deepEqual(j.body.unit.members, ['me', 'bob']);
  assert.equal((await api('POST', '/api/units/join', { id: b.id })).body.error, 'You’re already in Alpha. Leave it first.');
  assert.equal((await api('POST', '/api/units/rename', { name: 'beta' })).status, 409);
  assert.equal((await api('POST', '/api/units/rename', { name: '' })).status, 400);
  assert.equal((await api('POST', '/api/units/rename', { name: 'ALPHA' })).status, 200); // my own name again
  assert.equal((await api('POST', '/api/units/rename', { name: 'Gamma' })).body.unit.name, 'Gamma');
  assert.equal((await api('POST', '/api/units/character', { char: { ...CHAR, body: 2 } })).status, 409); // Beta's
  assert.equal((await api('POST', '/api/units/character', { char: CHAR })).status, 200); // unchanged
  const c = await api('POST', '/api/units/character', { char: { body: 5, color: 1, eyes: 'big', hat: 'none', hatColor: 9 } });
  assert.deepEqual(c.body.unit.char, { body: 5, color: 1, eyes: 'big', hat: 'none', hatColor: null });
  assert.deepEqual(units.data().map(u => u.name), ['Gamma', 'Beta']);
});

test('leave: a unit with no members left is deleted; the last-but-one leaves it standing', async () => {
  as('me'); const a = (await create('Alpha')).body.unit;
  as('ipl'); await api('POST', '/api/units/join', { id: a.id });
  const r = await api('POST', '/api/units/leave');
  assert.deepEqual(r.body, { ok: true, left: [], kept: [], failed: [] });
  assert.deepEqual(units.data()[0].members, ['me']);
  assert.equal((await api('POST', '/api/units/leave')).status, 404);
  assert.equal((await api('GET', '/api/units')).body.mine, null);
  as('me');
  await api('POST', '/api/units/leave');
  assert.deepEqual(units.data(), []);
});

test('normalizeUnits drops anything invalid', () => {
  const good = unit(['me']);
  const out = normalizeUnits({ units: [good, { ...good, id: 'bad' }, { ...good, id: 'u-00000099', name: '' }, { ...good, id: 'u-00000098', members: ['not a login'] },
    { ...good, id: 'u-00000097', char: { ...good.char, hat: 'cap' } }, null, 'x'] });
  assert.deepEqual(out.units, [good]);
  assert.deepEqual(normalizeUnits(null), { units: [] });
});

/* ---------- sharing is unit-based ---------- */

const share = (invite, project = 'Mine') => api('POST', '/api/shared', { project, invite });
function inUnit(...members) { units = memUnits([unit(members)]); app.locals.unitsStoreOverride = units; }

test('share: an array of unit members works; a non-member, yourself and no unit are refused', async () => {
  inUnit('me', 'ipl', 'bob'); as('me');
  const bad = await share(['ipl', 'zed']);
  assert.deepEqual([bad.status, bad.body.error], [400, '@zed isn’t in your unit.']);
  assert.equal((await share([])).status, 400);
  assert.equal((await share(['ipl', 'ME'])).status, 400);
  assert.deepEqual(Object.keys(gh.meta), []);
  const ok = await share(['ipl', 'BOB']);
  assert.deepEqual(ok.body, { shared: { name: 'Mine', repo: R } });
  assert.deepEqual(file(R, 'board.json').members, ['me', 'ipl', 'BOB']);
  assert.deepEqual(gh.invites.map(i => i.to), ['ipl', 'BOB']);
  inUnit('ipl'); as('me'); // me is in no unit now
  const none = await share(['ipl'], 'Two');
  assert.deepEqual([none.status, none.body.code, none.body.error], [400, 'no-unit', 'Join a unit to share projects.']);
});

test('share: a single string invite still works', async () => {
  inUnit('me', 'ipl'); as('me');
  assert.equal((await share('ipl')).status, 200);
  assert.deepEqual(gh.invites.map(i => i.to), ['ipl']);
});

test('re-share: an owned shared project only invites the new members and is un-paused', async () => {
  inUnit('me', 'ipl', 'bob'); as('me');
  await share(['ipl']);
  const r = await share(['ipl', 'bob']);
  assert.deepEqual(r.body, { shared: { name: 'Mine', repo: R } });
  assert.deepEqual(gh.invites.map(i => i.to), ['ipl', 'bob']); // ipl is not invited twice
  assert.deepEqual(file(R, 'board.json').members, ['me', 'ipl', 'bob']);
  // stop sharing pauses it; sharing it again brings it back
  assert.equal((await api('POST', '/api/shared/leave', { repo: R })).body.stopped, true);
  assert.equal(file(R, 'board.json').paused, true);
  assert.deepEqual(file(R, 'board.json').members, ['me']);
  assert.equal((await share(['ipl'])).status, 200);
  assert.equal(file(R, 'board.json').paused, undefined);
  assert.deepEqual(file(R, 'board.json').members, ['me', 'ipl']);
  assert.deepEqual(gh.invites.map(i => i.to), ['ipl']);
  // someone else's project is still "already shared"
  inUnit('me', 'ipl');
  app.locals.storeOverride = gh.store({ ...SEED, shared: [{ name: 'Theirs', repo: 'ipl/triage-shared-theirs' }] }, { owner: 'me', repo: 'data2' });
  assert.equal((await share(['ipl'], 'Theirs')).body.error, 'Theirs is already shared.');
});

test('sync: a newly joined member is invited to my non-paused owned projects, throttled per user', async () => {
  inUnit('me', 'ipl'); as('me');
  await share(['ipl']); await share(['ipl'], 'Two');
  await api('POST', '/api/shared/leave', { repo: 'me/triage-shared-two' }); // paused
  await units.mutate(d => { d.units[0].members.push('bob'); });
  app.locals.unitsSyncMs = 600000;
  const r = await api('POST', '/api/units/sync');
  assert.deepEqual(r.body, { invited: [{ project: 'Mine', login: 'bob' }] });
  assert.deepEqual(file(R, 'board.json').members, ['me', 'ipl', 'bob']);
  assert.deepEqual(file('me/triage-shared-two', 'board.json').members, ['me']);
  assert.deepEqual(gh.invites.filter(i => i.to === 'bob').map(i => i.repo), [R]);
  await units.mutate(d => { d.units[0].members.push('cat'); });
  assert.deepEqual((await api('POST', '/api/units/sync')).body, { invited: [] }); // within the throttle
  app.locals.unitsSyncMs = 0;
  assert.deepEqual((await api('POST', '/api/units/sync')).body, { invited: [{ project: 'Mine', login: 'cat' }] });
  assert.deepEqual((await api('POST', '/api/units/sync')).body, { invited: [] }); // nothing new
});

test('sync: someone left unticked, or who left the project, is not invited back until shared with again', async () => {
  inUnit('me', 'ipl', 'bob'); as('me');
  app.locals.unitsSyncMs = 0;
  await share(['ipl']); // bob unticked
  assert.deepEqual(file(R, 'board.json').noAuto, ['bob']);
  assert.deepEqual((await api('POST', '/api/units/sync')).body, { invited: [] });
  as('ipl');
  const inv = (await api('GET', '/api/shared/invites')).body;
  await api('POST', '/api/shared/join', { id: inv[0].id });
  await api('POST', '/api/shared/leave', { repo: R });
  assert.deepEqual(file(R, 'board.json').noAuto, ['bob', 'ipl']);
  as('me');
  assert.deepEqual((await api('POST', '/api/units/sync')).body, { invited: [] });
  await share(['bob']); // chosen again: off the list
  assert.deepEqual(file(R, 'board.json').noAuto, ['ipl']);
});

test('leaving a unit leaves its members\' projects I joined and keeps the ones I own', async () => {
  inUnit('me', 'ipl'); as('ipl');
  await share(['me'], 'Theirs'); // ipl owns ipl/triage-shared-theirs
  as('me');
  const inv = (await api('GET', '/api/shared/invites')).body;
  assert.equal((await api('POST', '/api/shared/join', { id: inv[0].id })).status, 200);
  assert.equal((await api('POST', '/api/items/i-t-1/time?shared=ipl/triage-shared-theirs&title=T', { id: 't-t-1', day: '2026-01-06', mins: 20 })).status, 200);
  await share(['ipl']); // me owns Mine
  const r = await api('POST', '/api/units/leave');
  assert.deepEqual(r.body, { ok: true, left: ['Theirs'], kept: ['Mine'], failed: [] });
  const ob = file('me/data', 'board.json');
  assert.deepEqual(ob.shared, [{ name: 'Mine', repo: R }]);
  assert.deepEqual(file('me/data', 'archive.json').items.map(i => [i.id, i.time.map(e => e.id)]), [['i-t-1', ['t-t-1']]]); // my time kept as an archived copy
  assert.deepEqual(file('ipl/triage-shared-theirs', 'board.json').members, ['ipl']);
  assert.deepEqual(file(R, 'board.json').members, ['me', 'ipl']); // still shared with the others
  assert.deepEqual(units.data()[0].members, ['ipl']);
});

test('leaving a unit: a project that fails to leave is reported, the unit leave still completes', async () => {
  inUnit('me', 'ipl'); as('ipl');
  await share(['me'], 'Theirs');
  as('me');
  await api('POST', '/api/shared/join', { id: (await api('GET', '/api/shared/invites')).body[0].id });
  gh.failNext('PUT', 'board.json', 500);
  const orig = console.error; console.error = () => {};
  let r;
  try { r = await api('POST', '/api/units/leave'); } finally { console.error = orig; }
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.left, r.body.failed.map(f => f.name)], [[], ['Theirs']]);
  assert.deepEqual(units.data()[0].members, ['ipl']);
});

/* ---------- off ---------- */

test('units off: session says so, the unit routes are 503, sharing keeps working without a unit', async () => {
  as('me');
  app.locals.unitsStoreOverride = null;
  const s = (await api('GET', '/api/session')).body;
  assert.deepEqual([s.units, s.unit], [false, null]);
  assert.deepEqual((await api('GET', '/api/units')).body, { enabled: false, units: [], mine: null });
  for (const [m, u] of [['POST', '/api/units'], ['POST', '/api/units/join'], ['POST', '/api/units/rename'], ['POST', '/api/units/character'], ['POST', '/api/units/leave'], ['POST', '/api/units/sync']]) {
    const r = await api(m, u, {});
    assert.deepEqual([r.status, r.body.code, r.body.error], [503, 'units-off', 'Units aren’t set up on this server yet.'], u);
  }
  assert.equal((await share('stranger')).status, 200);
});

test('unitsFromEnv: off without the app settings, a key with literal \\n works', () => {
  assert.equal(unitsFromEnv({}), null);
  assert.equal(unitsFromEnv({ UNITS_REPO: 'a/b', GITHUB_APP_ID: '1' }), null);
  assert.equal(unitsFromEnv({ UNITS_REPO: 'nope', GITHUB_APP_ID: '1', GITHUB_APP_PRIVATE_KEY: 'k' }), null);
  assert.ok(unitsFromEnv({ UNITS_REPO: 'a/b', GITHUB_APP_ID: '1', GITHUB_APP_PRIVATE_KEY: 'k' }));
});

/* ---------- the GitHub App path ---------- */

test('app token: JWT, installation, token cached, units.json read and written with a sha retry', async () => {
  const keys = () => crypto.generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  const { publicKey, privateKey } = keys();
  gh.appKey = publicKey;
  const env = key => ({ UNITS_REPO: 'BlueGrey19/triage-units', GITHUB_APP_ID: '123', GITHUB_APP_PRIVATE_KEY: key.replace(/\n/g, '\\n') });
  const store = unitsFromEnv(env(privateKey));
  assert.deepEqual(await store.read(), { units: [] }); // no file yet
  assert.match(gh.lastAuth, /^Bearer ghs-/);
  const u = unit(['me']);
  await store.mutate(d => { d.units.push(u); }, 'Create unit');
  assert.deepEqual(JSON.parse(gh.repo('BlueGrey19/triage-units').files['units.json']).units, [u]);
  assert.deepEqual(gh.repo('BlueGrey19/triage-units').log, ['units.json | Create unit']);
  // someone else writes between our read and our write: retried
  let calls = 0;
  await store.mutate(d => { d.units[0].name = 'Renamed'; if (++calls === 1) gh.repo('BlueGrey19/triage-units').files['units.json'] += ' '; });
  assert.equal(calls, 2);
  assert.equal((await store.read()).units[0].name, 'Renamed');
  assert.deepEqual(gh.appLog, ['installation', 'token']); // one token for all of it
  // a key GitHub does not know is refused
  const other = unitsFromEnv(env(keys().privateKey));
  await assert.rejects(() => other.read(), e => e.status === 401);
});
