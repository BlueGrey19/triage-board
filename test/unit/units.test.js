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
beforeEach(() => { gh = createFakeGithub(); gh.install(); units = memUnits([], { ipl: 'se', bob: 'se' }); app.locals.unitsStoreOverride = units; app.locals.unitsSyncMs = 0; });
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
  assert.deepEqual(normalizeUnits(null), { units: [], people: {} });
});

/* ---------- sharing is unit-based ---------- */

const share = (invite, project = 'Mine') => api('POST', '/api/shared', { project, invite });
function inUnit(...members) { units = memUnits([unit(members)]); app.locals.unitsStoreOverride = units; }

test('share: someone outside the unit is allowed; unit members left unticked are skipped', async () => {
  inUnit('me', 'ipl', 'bob'); as('me');
  assert.equal((await share(['ipl', 'zed'])).status, 200);
  assert.deepEqual(file(R, 'board.json').members, ['me', 'ipl', 'zed']);
  assert.deepEqual(file(R, 'board.json').noAuto, ['bob']);
});

test('share: an array of unit members works; yourself, nobody and no unit are refused', async () => {
  inUnit('me', 'ipl', 'bob'); as('me');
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
  assert.deepEqual((await api('GET', '/api/units')).body, { enabled: false, units: [], mine: null, people: {}, admins: [] });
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
  assert.deepEqual(await store.read(), { units: [], people: {} }); // no file yet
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

/* ---------- roles: SE, Agent, Admin ---------- */

const role = (body) => api('POST', '/api/units/role', body);
const setPeople = people => { units = memUnits(units.data(), people); app.locals.unitsStoreOverride = units; };

test('normalizeUnits keeps only valid logins with a known role (lower-cased); Admin is never stored', () => {
  const out = normalizeUnits({ units: [], people: { Bob: 'agent', ipl: 'se', x: 'admin', 'bad login': 'se', me: 5 } });
  assert.deepEqual(out.people, { bob: 'agent', ipl: 'se' });
  assert.deepEqual(normalizeUnits({ units: [], people: [] }).people, {});
});

test('role: I set my own once, only se or agent; Admins (ADMIN_USERS) cannot pick; session and list report it', async () => {
  as('stranger');
  assert.equal((await role({ role: 'admin' })).status, 400);
  assert.equal((await role({ role: 'se' })).status, 200);
  const again = await role({ role: 'agent' });
  assert.deepEqual([again.status, again.body.code], [409, 'role-set']);
  assert.equal(units.people().stranger, 'se');
  assert.deepEqual((await api('GET', '/api/units')).body.people.stranger, 'se');
  as('me'); // local mode: 'me' is the Admin by default
  const a = await role({ role: 'se' });
  assert.deepEqual([a.status, a.body.code], [400, 'role']);
  const s = (await api('GET', '/api/session')).body;
  assert.equal(s.role, 'admin');
  assert.deepEqual((await api('GET', '/api/units')).body.admins, ['me']);
});

test('ADMIN_USERS: comma separated, case-insensitive; empty means nobody is Admin', async () => {
  process.env.ADMIN_USERS = ' IPL , Bob';
  try {
    as('ipl'); // an Admin can set someone's role; an SE cannot
    assert.deepEqual((await api('GET', '/api/units')).body.admins, ['ipl', 'bob']);
    assert.equal((await role({ login: 'cat', role: 'se' })).status, 200);
    process.env.ADMIN_USERS = '';
    as('me');
    assert.equal((await role({ login: 'cat', role: 'agent' })).status, 403);
    assert.equal((await role({ role: 'agent' })).status, 200); // 'me' is no Admin now: picks a role
    assert.equal((await api('GET', '/api/session')).body.role, 'agent');
  } finally { delete process.env.ADMIN_USERS; }
});

test('role: no role yet means no joining and no creating', async () => {
  as('stranger');
  units = memUnits([unit(['ipl'])], { ipl: 'se' }); app.locals.unitsStoreOverride = units;
  const j = await api('POST', '/api/units/join', { id: units.data()[0].id });
  assert.deepEqual([j.status, j.body.code], [400, 'no-role']);
  const c = await create('New');
  assert.deepEqual([c.status, c.body.code], [400, 'no-role']);
  await role({ role: 'agent' });
  assert.equal((await api('POST', '/api/units/join', { id: units.data()[0].id })).status, 200);
});

test('role: an Admin changes anyone\'s SE/Agent role; others cannot; Admins cannot be changed', async () => {
  as('me');
  setPeople({ ipl: 'se', bob: 'agent' });
  assert.equal((await role({ login: 'Bob', role: 'se' })).status, 200);
  assert.equal(units.people().bob, 'se');
  assert.equal((await role({ login: 'newbie', role: 'agent' })).status, 200);
  assert.equal(units.people().newbie, 'agent');
  assert.equal((await role({ login: 'me', role: 'se' })).status, 400);
  assert.equal((await role({ login: 'bad login', role: 'se' })).status, 400);
  as('ipl');
  const r = await role({ login: 'bob', role: 'agent' });
  assert.deepEqual([r.status, r.body.code], [403, 'role']);
  assert.equal(units.people().bob, 'se');
});

test('role: a role is kept when leaving the unit', async () => {
  inUnit('ipl'); as('ipl');
  assert.equal((await api('POST', '/api/units/leave')).status, 200);
  assert.equal(units.people().ipl, 'se');
});

test('agents: refused to create, rename, change the character and share; they can join', async () => {
  inUnit('me', 'bob'); setPeople({ bob: 'agent' }); as('bob');
  for (const [u, b] of [['/api/units', { name: 'X', char: { ...CHAR, body: 7 } }], ['/api/units/rename', { name: 'Y' }], ['/api/units/character', { char: { ...CHAR, body: 8 } }]]) {
    const r = await api('POST', u, b);
    assert.deepEqual([r.status, r.body.code], [403, 'role'], u);
    assert.match(r.body.error, /^Only SEs and Admins can /);
  }
  assert.equal(units.data()[0].name, 'Unit ' + (units.data()[0].name.split(' ')[1]));
  const sh = await share(['me']);
  assert.deepEqual([sh.status, sh.body.code], [403, 'role']);
  assert.equal(gh.invites.length, 0);
  // joining is allowed
  units = memUnits([unit(['me'])], { bob: 'agent' }); app.locals.unitsStoreOverride = units;
  assert.equal((await api('POST', '/api/units/join', { id: units.data()[0].id })).status, 200);
});

test('SEs create, rename and change the character', async () => {
  as('ipl');
  assert.equal((await create('Blue', { ...CHAR, body: 5 })).status, 200);
  assert.equal((await api('POST', '/api/units/rename', { name: 'Green' })).status, 200);
  assert.equal((await api('POST', '/api/units/character', { char: { ...CHAR, body: 6 } })).status, 200);
});

test('agents: stage and close are refused on a shared project, allowed on their own private ones; SEs are allowed', async () => {
  inUnit('me', 'ipl', 'bob'); setPeople({ ipl: 'se', bob: 'agent' }); as('me');
  await share(['ipl', 'bob']);
  const S = '/api/s/' + R + '/projects/Mine';
  for (const who of ['ipl', 'bob']) { as(who); const inv = (await api('GET', '/api/shared/invites')).body; await api('POST', '/api/shared/join', { id: inv[0].id }); }
  as('bob');
  for (const [m, u, b] of [['POST', S + '/stage', { stage: 'golive' }], ['POST', S + '/close']]) {
    const r = await api(m, u, b);
    assert.deepEqual([r.status, r.body.code], [403, 'role'], u);
  }
  assert.equal((await api('PATCH', S, { color: 'blue' })).status, 200); // colour is not restricted
  // their own private project: everything works
  app.locals.storeOverride = gh.store({ projects: ['Mine2'], items: [] }, { owner: 'bob', repo: 'data-own' });
  const own = '/api/projects/Mine2';
  assert.equal((await api('PATCH', own, { color: 'blue' })).status, 200);
  assert.equal((await api('POST', own + '/stage', { stage: 'golive' })).status, 200);
  assert.equal((await api('POST', own + '/close')).status, 200);
  assert.equal((await api('POST', '/api/projects', { name: 'Fresh' })).status, 200);
  assert.equal((await api('DELETE', '/api/projects/Fresh')).status, 200);
  // an SE may stage the shared one
  as('ipl');
  assert.equal((await api('POST', S + '/stage', { stage: 'golive' })).status, 200);
  assert.equal((await api('POST', S + '/close')).status, 200);
});

test('units off: no role checks anywhere', async () => {
  as('me');
  app.locals.unitsStoreOverride = null;
  assert.equal((await api('GET', '/api/session')).body.role, null);
  assert.equal((await share('stranger')).status, 200);
  const S = '/api/s/' + R + '/projects/Mine';
  assert.equal((await api('POST', S + '/stage', { stage: 'golive' })).status, 200);
});
