// Shared projects (#52): model fields, the shared store, the /api/s/<owner>/<repo>/ routes, time on shared items, and the share / invite / join / leave routes.
const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'triage-shared-'));
Object.assign(process.env, {
  TRIAGE_NO_DOTENV: '1', GITHUB_CLIENT_ID: '', GITHUB_CLIENT_SECRET: '', DATA_DIR: dataDir
});
const app = require('../../server');
const { createFakeGithub } = require('../helpers/fake-github');
const { normalizeBoard, isSharedMember } = require('../../lib/model');
const { unit, memUnits } = require('../helpers/units');

const REPO = 'bella/triage-shared-x';
const ID = 'i-abc-def';
const T = (id, day = '2026-01-05', mins = 30) => ({ id, day, mins });

/* ---------- model ---------- */

test('shared board: no In-house and none of the own-only fields', () => {
  const b = normalizeBoard({
    projects: ['In-house', 'P'], items: [{ id: ID }], coTicks: { '2026-01-05': { P: 5 } },
    timer: { item: ID, start: '2026-01-05T10:00:00Z', id: 't-a-b' }, shared: [{ name: 'P', repo: REPO }], sharedTime: {}
  }, { shared: true });
  assert.deepEqual(b.projects, ['P']);
  ['coTicks', 'timer', 'shared', 'sharedTime'].forEach(k => assert.ok(!(k in b), k));
  assert.deepEqual(normalizeBoard(null, { shared: true }).projects, []);
  assert.deepEqual(normalizeBoard(null).projects, ['In-house']);
});

test('board.shared: validates, de-duplicates, keeps order', () => {
  assert.deepEqual(normalizeBoard({}).shared, []);
  const b = normalizeBoard({ shared: [
    { name: ' A ', repo: 'bella/triage-shared-a' },
    { name: 'a', repo: 'bella/triage-shared-b' },          // same name
    { name: 'B', repo: 'Bella/Triage-shared-a' },          // bad case in fixed part: invalid
    { name: 'C', repo: 'BELLA/triage-shared-a' },          // same repo, other case
    { name: 'In-house', repo: 'bella/triage-shared-h' },
    { name: '', repo: 'bella/triage-shared-e' },
    { name: 'D', repo: 'bella/other' },
    { name: 'E', repo: 'bella/triage-shared-e' },
    null, 'x'
  ] });
  assert.deepEqual(b.shared, [{ name: 'A', repo: 'bella/triage-shared-a' }, { name: 'E', repo: 'bella/triage-shared-e' }]);
  assert.ok(isSharedMember(b, 'BELLA/triage-shared-E'.replace('shared-E', 'shared-e')));
  assert.ok(!isSharedMember(b, 'bella/triage-shared-zzz'));
});

test('board.sharedTime: cleaned like item time, empty dropped', () => {
  const b = normalizeBoard({ sharedTime: {
    [ID]: [T('t-a-1'), T('t-a-1'), { id: 't-a-2', day: 'nope', mins: 5 }, { id: 't-a-3', day: '2026-01-05', mins: 0 }, null],
    'bad id': [T('t-a-4')],
    'i-x-y': [{ day: 'nope', mins: 5 }],
    'i-q-r': 'nope'
  } });
  assert.deepEqual(b.sharedTime, { [ID]: [T('t-a-1')] });
  assert.deepEqual(normalizeBoard({}).sharedTime, {});
});

test('timer with shared is kept only when its repo is listed', () => {
  const timer = { item: ID, start: '2026-01-05T10:00:00.000Z', id: 't-a-b', shared: REPO };
  const listed = normalizeBoard({ timer, shared: [{ name: 'P', repo: REPO }] });
  assert.deepEqual(listed.timer, timer);
  assert.equal(normalizeBoard({ timer }).timer, undefined);
  assert.equal(normalizeBoard({ timer: { ...timer, shared: 'bad' }, shared: [{ name: 'P', repo: REPO }] }).timer, undefined);
  // a plain timer still needs its item on the board
  assert.equal(normalizeBoard({ timer: { ...timer, shared: undefined } }).timer, undefined);
});

/* ---------- store ---------- */

let gh;
beforeEach(() => { gh = createFakeGithub(); gh.install(); });
afterEach(() => { gh.uninstall(); delete app.locals.storeOverride; delete app.locals.sharedStoreFactory; delete app.locals.githubUser; delete app.locals.unitsStoreOverride; });
after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

test('shared store: empty board when missing, no In-house, commits say who', async () => {
  const s = gh.store(undefined, { owner: 'bella', repo: 'triage-shared-x', shared: true, by: 'ipl' });
  assert.deepEqual((await s.getBoard()).projects, []);
  await s.mutateBoard(b => { b.projects.push('P'); }, 'Add project: P');
  const r = gh.repo(REPO);
  assert.deepEqual(r.log, ['board.json | Add project: P (by ipl)']);
  assert.deepEqual(JSON.parse(r.files['board.json']).projects, ['P']);
  assert.equal(gh.files['board.json'], undefined);
});

test('shared store retries a sha conflict up to 5 attempts, the own store 3', async () => {
  // fn runs after the read: changing the file there makes that attempt's write a conflict.
  const run = async (shared, repo) => {
    const store = gh.store({ projects: [], items: [] }, { owner: 'bella', repo, shared });
    await store.mutateBoard(() => {}, 'init');
    let calls = 0;
    const file = gh.repo('bella/' + repo).files;
    try {
      await store.mutateBoard(b => { b.projects.push('a'); if (++calls < 5) file['board.json'] += ' '; }, 'x');
      return calls;
    } catch (e) { return 'failed after ' + calls; }
  };
  assert.equal(await run(true, 'triage-shared-x'), 5);
  assert.equal(await run(false, 'plain'), 'failed after 3');
});

/* ---------- routes ---------- */

let server, base;
before(async () => {
  server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
});
after(async () => { await new Promise(r => server.close(r)); });

async function api(method, url, body) {
  const r = await fetch(base + url, {
    method, headers: { 'X-Triage': '1', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}

// Own store (me/data) listing the shared project or not; shared store on bella/triage-shared-x.
function setup(listed, sharedSeed) {
  const own = gh.store({ projects: ['Mine'], items: [], shared: listed ? [{ name: 'P', repo: REPO }] : [] });
  app.locals.storeOverride = own;
  app.locals.sharedStoreFactory = repo => {
    const [owner, name] = repo.split('/');
    return gh.store(sharedSeed, { owner, repo: name, shared: true });
  };
}
// Shared board that already has project P (new items must name one of its projects).
const withP = () => gh.store(undefined, { owner: 'bella', repo: 'triage-shared-x', shared: true }).mutateBoard(b => { b.projects.push('P'); }, 'seed');
const SB = () => JSON.parse(gh.repo(REPO).files['board.json']);
const URL_ = '/api/s/' + REPO;

test('/api/s/: refused when the repo is not on my board', async () => {
  setup(false);
  const r = await api('GET', URL_ + '/board');
  assert.equal(r.status, 404);
  assert.equal(r.body.code, 'shared');
});

test('/api/s/: listed repo returns the shared board', async () => {
  setup(true);
  await gh.store(undefined, { owner: 'bella', repo: 'triage-shared-x', shared: true })
    .mutateBoard(b => { b.projects.push('P'); }, 'seed');
  const r = await api('GET', URL_ + '/board');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.projects, ['P']);
});

test('/api/s/: item writes go to the shared repo, not my own', async () => {
  setup(true); await withP();
  const mkRes = await api('POST', URL_ + '/items', { id: ID, title: 'Hello', project: 'P' });
  assert.equal(mkRes.status, 200);
  const p = await api('PATCH', URL_ + '/items/' + ID + '?undo=0', { prio: 'high' });
  assert.equal(p.status, 200);
  assert.equal(SB().items[0].prio, 'high');
  assert.ok(!SB().projects.includes('In-house'));
  assert.equal(gh.files['board.json'], undefined); // my own board was never written
});

test('/api/s/: bad repo name is 400, and non-whitelisted routes are 400', async () => {
  setup(true);
  assert.equal((await api('GET', '/api/s/bella/other/board')).status, 400);
  assert.equal((await api('GET', '/api/s/bella/triage-shared-X!/board')).status, 400);
  assert.equal((await api('POST', URL_ + '/items/' + ID + '/time', T('t-a-b'))).status, 400);
  assert.equal((await api('POST', URL_ + '/timer/start', {})).status, 400);
  assert.equal((await api('GET', URL_ + '/snippets')).status, 400);
  assert.equal((await api('POST', URL_ + '/projects', { name: 'Z' })).status, 400);
});

test('/api/s/: GitHub 403 on the shared repo is code shared, status 403', async () => {
  setup(true); await withP();
  gh.failNextWrite('board.json', 403);
  const orig = console.error;
  console.error = () => {};
  let r;
  try { r = await api('POST', URL_ + '/items', { id: ID, title: 'Hello', project: 'P' }); } finally { console.error = orig; }
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'shared');
});

test('/api/s/: item create, batch and patch only accept a project on the shared board', async () => {
  setup(true); await withP();
  const bad = ['Other', 'In-house', ''];
  for (const project of bad) {
    assert.equal((await api('POST', URL_ + '/items', { id: ID, title: 'x', project })).status, 400, 'create ' + project);
    assert.equal((await api('POST', URL_ + '/items/batch', { items: [{ id: ID, title: 'x', project }] })).status, 400, 'batch ' + project);
  }
  assert.equal((await api('POST', URL_ + '/items', { id: ID, title: 'x', project: 'P' })).status, 200);
  assert.equal((await api('POST', URL_ + '/items/batch', { items: [{ id: 'i-bbb-ccc', title: 'y', project: 'P' }] })).status, 200);
  for (const project of bad) {
    assert.equal((await api('PATCH', URL_ + '/items/' + ID, { project })).status, 400, 'patch ' + project);
  }
  assert.equal((await api('PATCH', URL_ + '/items/' + ID, { prio: 'high' })).status, 200); // no project in the patch
  assert.equal((await api('PATCH', URL_ + '/items/' + ID, { project: 'P' })).status, 200);
  assert.deepEqual(SB().projects, ['P']);
  assert.equal(SB().items.length, 2);
});

/* ---------- time on shared items (#52 step 4): my private sharedTime ---------- */

const OWN = 'i-own-aaa';
const Q = '?shared=' + REPO + '&title=Hello';
const OB = () => JSON.parse(gh.files['board.json']);
function setupTime(listed = true) {
  const own = gh.store({ projects: ['Mine'], items: [{ id: OWN, title: 'Mine one', project: 'Mine' }], shared: listed ? [{ name: 'P', repo: REPO }] : [] });
  app.locals.storeOverride = own;
  app.locals.sharedStoreFactory = repo => { throw new Error('the shared repo must not be read: ' + repo); };
}
const START = '2026-01-05T10:00:00.000Z';

test('shared time: manual add, edit, delete write sharedTime only', async () => {
  setupTime();
  assert.equal((await api('POST', '/api/items/' + ID + '/time' + Q, T('t-a-1'))).status, 200);
  assert.equal((await api('POST', '/api/items/' + ID + '/time' + Q, T('t-a-1'))).status, 200); // retry
  assert.deepEqual(OB().sharedTime[ID].map(e => e.id), ['t-a-1']);
  assert.equal((await api('PATCH', '/api/items/' + ID + '/time/t-a-1' + Q, { mins: 45 })).status, 200);
  assert.equal(OB().sharedTime[ID][0].mins, 45);
  assert.equal(gh.log.at(-1).includes('Hello'), true);
  assert.equal((await api('DELETE', '/api/items/' + ID + '/time/t-a-1' + Q)).status, 200);
  assert.equal((await api('DELETE', '/api/items/' + ID + '/time/t-a-1' + Q)).status, 200); // retry
  assert.ok(!(ID in OB().sharedTime));
  assert.equal(gh.repo(REPO).files['board.json'], undefined);
});

test('shared time: a repo not on my board is refused, bad flags are 400', async () => {
  setupTime(false);
  assert.equal((await api('POST', '/api/items/' + ID + '/time' + Q, T('t-a-1'))).status, 404);
  assert.equal((await api('POST', '/api/timer/start', { id: 't-a-1', item: ID, start: START, shared: REPO })).status, 404);
  setupTime();
  assert.equal((await api('POST', '/api/items/' + ID + '/time?shared=nope', T('t-a-1'))).status, 400);
  assert.equal((await api('POST', '/api/items/bad%20id/time' + Q, T('t-a-1'))).status, 400);
  assert.equal(gh.files['board.json'], undefined); // nothing was written
});

test('shared time: timer start and stop log into sharedTime; retries are harmless', async () => {
  setupTime();
  const start = { id: 't-a-1', item: ID, start: START, shared: REPO, title: 'Hello' };
  assert.equal((await api('POST', '/api/timer/start', start)).status, 200);
  assert.deepEqual(OB().timer, { item: ID, start: START, id: 't-a-1', shared: REPO });
  assert.equal((await api('POST', '/api/timer/stop', { id: 't-a-1', mins: 20, day: '2026-01-05', title: 'Hello' })).status, 200);
  assert.equal((await api('POST', '/api/timer/stop', { id: 't-a-1', mins: 20, day: '2026-01-05' })).status, 200); // retry
  assert.equal((await api('POST', '/api/timer/start', start)).status, 200); // retry after stop: nothing
  assert.equal(OB().timer, undefined);
  assert.equal(OB().sharedTime[ID].length, 1);
  assert.equal(OB().sharedTime[ID][0].mins, 20);
  assert.equal(gh.repo(REPO).files['board.json'], undefined);
});

test('shared time: start with stop works own to shared and shared to own', async () => {
  setupTime();
  await api('POST', '/api/timer/start', { id: 't-a-1', item: OWN, start: START });
  await api('POST', '/api/timer/start', { id: 't-a-2', item: ID, start: '2026-01-05T10:30:00.000Z', shared: REPO, title: 'Hello', stop: { mins: 30, day: '2026-01-05' } });
  assert.equal(OB().items[0].time[0].id, 't-a-1');
  assert.equal(OB().timer.shared, REPO);
  await api('POST', '/api/timer/start', { id: 't-a-3', item: OWN, start: '2026-01-05T11:00:00.000Z', stop: { mins: 15, day: '2026-01-05' } });
  assert.equal(OB().sharedTime[ID][0].mins, 15);
  assert.equal(OB().timer.shared, undefined);
  assert.equal(OB().timer.item, OWN);
});

test('shared time: cancel drops a shared timer without logging', async () => {
  setupTime();
  await api('POST', '/api/timer/start', { id: 't-a-1', item: ID, start: START, shared: REPO });
  assert.equal((await api('POST', '/api/timer/cancel', { id: 't-a-1', title: 'Hello' })).status, 200);
  assert.equal((await api('POST', '/api/timer/cancel', { id: 't-a-1' })).status, 200); // retry
  assert.equal(OB().timer, undefined);
  assert.deepEqual(OB().sharedTime, {});
});

/* ---------- share, invitations, join, leave (#52 step 5) ---------- */

const R = 'me/triage-shared-alpha';
const NOW_ISO = '2026-01-05T10:00:00.000Z';
// Act as a user (their own repo is <login>/data) with the GitHub calls going to the fake.
function asUser(login, seed) {
  app.locals.githubUser = { login, token: 'tok-' + login };
  app.locals.unitsStoreOverride = memUnits([unit(['me', 'ipl'])]); // sharing needs a unit
  app.locals.storeOverride = gh.store(seed, { owner: login, repo: 'data' });
  app.locals.sharedStoreFactory = repo => {
    const [owner, name] = repo.split('/');
    return gh.store(undefined, { owner, repo: name, shared: true });
  };
}
const file = (repo, f) => JSON.parse(gh.repo(repo).files[f]);
const putFile = (repo, f, data) => { gh.repo(repo).files[f] = JSON.stringify(data); };
const ownSeed = () => ({
  projects: ['Alpha', 'Mine'], projectColors: { Alpha: 'blue' }, projectStages: { Alpha: 'golive' },
  items: [
    { id: 'i-a-1', title: 'One', project: 'Alpha', status: 'open', time: [T('t-a-1')] },
    { id: 'i-m-1', title: 'Mine', project: 'Mine', status: 'open', time: [T('t-m-1')] }
  ]
});
const ownArchive = () => putFile('me/data', 'archive.json', {
  items: [
    { id: 'i-z-1', title: 'Old', project: 'Alpha', status: 'done', time: [T('t-z-1', '2026-01-02', 10)], archivedAt: NOW_ISO },
    { id: 'i-y-1', title: 'Other', project: 'Mine', status: 'done', archivedAt: NOW_ISO }
  ],
  projects: [{ name: 'Alpha', color: '', closedAt: NOW_ISO }]
});
const share = (project = 'Alpha', invite = 'ipl') => api('POST', '/api/shared', { project, invite });

test('share: repo, shared board and archive without time, invite, own board and archive moved', async () => {
  asUser('me', ownSeed()); ownArchive();
  const r = await share();
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { shared: { name: 'Alpha', repo: R } });
  assert.equal(gh.meta[R].description, 'Alpha');
  const sb = file(R, 'board.json');
  assert.deepEqual(sb.projects, ['Alpha']);
  assert.deepEqual(sb.items.map(i => i.id), ['i-a-1']);
  assert.deepEqual([sb.projectColors, sb.projectStages, sb.members], [{ Alpha: 'blue' }, { Alpha: 'golive' }, ['me', 'ipl']]);
  const sa = file(R, 'archive.json');
  assert.deepEqual(sa.items.map(i => i.id), ['i-z-1']);
  assert.deepEqual(sa.projects.map(p => p.name), ['Alpha']);
  assert.ok(!gh.repo(R).files['board.json'].includes('"time"') && !gh.repo(R).files['archive.json'].includes('"time"'));
  assert.deepEqual(gh.invites.map(i => [i.repo, i.to]), [[R, 'ipl']]);
  const ob = file('me/data', 'board.json');
  assert.ok(!ob.projects.includes('Alpha') && !('Alpha' in ob.projectColors) && !('Alpha' in ob.projectStages));
  assert.deepEqual(ob.items.map(i => i.id), ['i-m-1']);
  assert.deepEqual(ob.sharedTime, { 'i-a-1': [T('t-a-1')], 'i-z-1': [T('t-z-1', '2026-01-02', 10)] });
  assert.deepEqual(ob.shared, [{ name: 'Alpha', repo: R }]);
  const oa = file('me/data', 'archive.json');
  assert.deepEqual(oa.items.map(i => i.id), ['i-y-1']);
  assert.deepEqual(oa.projects, []);
});

test('share: a running timer on a moved item survives', async () => {
  asUser('me', { ...ownSeed(), timer: { item: 'i-a-1', start: NOW_ISO, id: 't-r-1' } });
  assert.equal((await share()).status, 200);
  assert.deepEqual(file('me/data', 'board.json').timer, { item: 'i-a-1', start: NOW_ISO, id: 't-r-1', shared: R });
});

test('share: a retry after the invite failed reuses the repo and duplicates nothing', async () => {
  asUser('me', ownSeed()); ownArchive();
  gh.failNext('PUT', '/collaborators/');
  const bad = await share();
  assert.equal(bad.status, 502);
  assert.match(bad.body.error, /^Couldn't invite ipl: /);
  assert.equal(gh.repo('me/data').files['board.json'], undefined); // my board untouched so far
  assert.equal((await share()).status, 200);
  assert.deepEqual(Object.keys(gh.meta), [R]);
  assert.equal(file(R, 'board.json').items.length, 1);
  assert.equal(file(R, 'archive.json').items.length, 1);
  assert.equal(gh.invites.length, 1);
  assert.deepEqual(file(R, 'board.json').members, ['me', 'ipl']);
});

test('share: a repo name taken by another project gets -2', async () => {
  asUser('me', ownSeed());
  gh.meta[R] = { description: 'Other', collaborators: [] };
  putFile(R, 'board.json', { projects: ['Other'], items: [] });
  const r = await share();
  assert.equal(r.body.shared.repo, R + '-2');
  assert.deepEqual(file(R, 'board.json').projects, ['Other']);
});

test('share: a new project name works and creates an empty shared board', async () => {
  asUser('me', ownSeed());
  const r = await share('Fresh start!');
  assert.equal(r.body.shared.repo, 'me/triage-shared-fresh-start');
  assert.deepEqual(file('me/triage-shared-fresh-start', 'board.json').projects, ['Fresh start!']);
  assert.deepEqual(file('me/data', 'board.json').shared.map(s => s.name), ['Fresh start!']);
});

test('share: In-house, already shared, bad login and yourself are refused, nothing created', async () => {
  asUser('me', { ...ownSeed(), shared: [{ name: 'Beta', repo: 'ipl/triage-shared-beta' }] });
  assert.equal((await share('In-house')).status, 400);
  assert.equal((await share('beta')).status, 400);
  assert.equal((await share('Alpha', 'not a login!')).status, 400);
  assert.equal((await share('Alpha', '')).status, 400);
  assert.equal((await share('Alpha', 'ME')).status, 400);
  assert.equal((await share('')).status, 400);
  assert.deepEqual(Object.keys(gh.meta), []);
});

test('invites: only triage-shared repos are listed; join adds the entry', async () => {
  asUser('me', ownSeed());
  gh.meta['ipl/triage-shared-x'] = { description: 'Cool', collaborators: [] };
  gh.meta['ipl/triage-shared-new-thing'] = { description: '', collaborators: [] };
  gh.meta['ipl/other'] = { description: 'No', collaborators: [] };
  gh.invites.push({ id: 1, repo: 'ipl/triage-shared-x', from: 'ipl', to: 'me' },
    { id: 2, repo: 'ipl/other', from: 'ipl', to: 'me' },
    { id: 3, repo: 'ipl/triage-shared-new-thing', from: 'ipl', to: 'me' },
    { id: 4, repo: 'ipl/triage-shared-x', from: 'ipl', to: 'someone' });
  assert.deepEqual((await api('GET', '/api/shared/invites')).body, [
    { id: 1, repo: 'ipl/triage-shared-x', from: 'ipl', project: 'Cool' },
    { id: 3, repo: 'ipl/triage-shared-new-thing', from: 'ipl', project: 'new thing' }
  ]);
  putFile('ipl/triage-shared-x', 'board.json', { projects: ['Cool'], items: [] });
  assert.equal((await api('POST', '/api/shared/join', { id: 2 })).status, 404); // not a shared project invite
  const r = await api('POST', '/api/shared/join', { id: 1 });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { shared: { name: 'Cool', repo: 'ipl/triage-shared-x' } });
  assert.deepEqual(file('me/data', 'board.json').shared, [{ name: 'Cool', repo: 'ipl/triage-shared-x' }]);
  assert.ok(gh.meta['ipl/triage-shared-x'].collaborators.includes('me'));
  assert.deepEqual(gh.invites.map(i => i.id), [2, 3, 4]);
  // decline: only my own shared invites; one that is gone counts as done
  assert.equal((await api('POST', '/api/shared/decline', { id: 3 })).status, 200);
  assert.equal((await api('POST', '/api/shared/decline', { id: 3 })).status, 200);
  assert.deepEqual(gh.invites.map(i => i.id), [2, 4]);
});

test('join: a name clash is 409 and nothing is added', async () => {
  asUser('me', ownSeed());
  gh.meta['ipl/triage-shared-x'] = { description: 'Mine', collaborators: [] };
  putFile('ipl/triage-shared-x', 'board.json', { projects: ['mine'], items: [] });
  gh.invites.push({ id: 1, repo: 'ipl/triage-shared-x', from: 'ipl', to: 'me' });
  const r = await api('POST', '/api/shared/join', { id: 1 });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'You already have a project called mine. Rename it first.');
  assert.equal(r.body.code, 'name');
  assert.equal(gh.repo('me/data').files['board.json'], undefined);
});

test('join: GitHub refusing the accept gives accept-manual, then join {repo} works once accepted', async () => {
  asUser('me', ownSeed());
  gh.meta['ipl/triage-shared-x'] = { description: 'Cool', collaborators: [] };
  putFile('ipl/triage-shared-x', 'board.json', { projects: ['Cool'], items: [] });
  gh.invites.push({ id: 1, repo: 'ipl/triage-shared-x', from: 'ipl', to: 'me' });
  gh.refuseAccept();
  const url = 'https://github.com/ipl/triage-shared-x/invitations';
  const a = await api('POST', '/api/shared/join', { id: 1 });
  assert.equal(a.status, 409);
  assert.deepEqual(a.body, { error: a.body.error, code: 'accept-manual', url, repo: 'ipl/triage-shared-x' });
  assert.equal((await api('POST', '/api/shared/join', { repo: 'ipl/triage-shared-x' })).body.code, 'accept-manual'); // not accepted yet
  gh.invites.length = 0; gh.meta['ipl/triage-shared-x'].collaborators.push('me'); // accepted on github.com
  const b = await api('POST', '/api/shared/join', { repo: 'ipl/triage-shared-x' });
  assert.equal(b.status, 200);
  assert.deepEqual(file('me/data', 'board.json').shared, [{ name: 'Cool', repo: 'ipl/triage-shared-x' }]);
  assert.equal((await api('POST', '/api/shared/join', { repo: 'bad' })).status, 400);
});

// ipl is in project Alpha of me's shared repo and has time on two of its items.
function iplInAlpha(extra = {}) {
  asUser('ipl', { projects: [], items: [], shared: [{ name: 'Alpha', repo: R }], sharedTime: {
    'i-a-1': [T('t-a-1')], 'i-z-1': [T('t-z-1', '2026-01-02', 10)], 'i-b-1': [T('t-b-1')]
  }, ...extra });
  gh.meta[R] = { description: 'Alpha', collaborators: ['ipl'] };
  putFile(R, 'board.json', { projects: ['Alpha'], items: [{ id: 'i-a-1', title: 'One', project: 'Alpha', status: 'open', subtasks: [{ id: 's-a-b', text: 'x', done: false }] }], members: ['me', 'ipl'] });
  putFile(R, 'archive.json', { items: [{ id: 'i-z-1', title: 'Old', project: 'Alpha', status: 'done' }], projects: [] });
}

test('leave: timer logged, archived copies with my time, sharedTime and entry cleared, collaborator removed', async () => {
  iplInAlpha({ timer: { item: 'i-a-1', start: NOW_ISO, id: 't-r-1', shared: R } });
  const r = await api('POST', '/api/shared/leave', { repo: R });
  assert.deepEqual(r.body, { ok: true });
  const ob = file('ipl/data', 'board.json');
  assert.equal(ob.timer, undefined);
  assert.deepEqual(ob.shared, []);
  assert.deepEqual(Object.keys(ob.sharedTime), ['i-b-1']); // another project's time stays
  const oa = file('ipl/data', 'archive.json');
  const one = oa.items.find(i => i.id === 'i-a-1'), old = oa.items.find(i => i.id === 'i-z-1');
  assert.deepEqual(oa.items.map(i => i.id).sort(), ['i-a-1', 'i-z-1']);
  assert.deepEqual([one.title, one.project, one.status, old.title], ['One', 'Alpha', 'open', 'Old']);
  assert.deepEqual(one.time.map(e => e.id), ['t-a-1', 't-r-1']); // the stopped timer was logged first
  assert.deepEqual(old.time, [T('t-z-1', '2026-01-02', 10)]);
  assert.ok(one.archivedAt && !('subtasks' in one));
  assert.deepEqual(gh.meta[R].collaborators, []);
  assert.deepEqual(file(R, 'board.json').members, ['me']);
  // a repeat is refused: the entry is gone
  assert.equal((await api('POST', '/api/shared/leave', { repo: R })).status, 404);
});

test('leave: when the shared repo is unreadable the browser titles are used; a refused removal is a note', async () => {
  asUser('ipl', { projects: [], items: [], shared: [{ name: 'Alpha', repo: R }], sharedTime: { 'i-a-1': [T('t-a-1')], 'i-b-1': [T('t-b-1')] } });
  const r = await api('POST', '/api/shared/leave', { repo: R, titles: {
    'i-a-1': { title: 'One', project: 'Alpha' }, 'i-q-1': { title: 'No time', project: 'Alpha' }, 'i-b-1': 'nope'
  } });
  assert.equal(r.status, 200);
  assert.match(r.body.note, /collaborator list/);
  const ob = file('ipl/data', 'board.json');
  assert.deepEqual(ob.sharedTime, { 'i-b-1': [T('t-b-1')] });
  assert.deepEqual(ob.shared, []);
  const oa = file('ipl/data', 'archive.json');
  assert.deepEqual(oa.items.map(i => [i.id, i.title, i.project]), [['i-a-1', 'One', 'Alpha']]);
});

test('stop sharing: the owner removes the collaborator and pending invites, members [me], entry kept', async () => {
  asUser('me', { projects: [], items: [], shared: [{ name: 'Alpha', repo: R }] });
  gh.meta[R] = { description: 'Alpha', collaborators: ['ipl'] };
  gh.invites.push({ id: 5, repo: R, from: 'me', to: 'bob' }, { id: 6, repo: 'x/y', from: 'x', to: 'z' });
  putFile(R, 'board.json', { projects: ['Alpha'], items: [], members: ['me', 'ipl'] });
  const r = await api('POST', '/api/shared/leave', { repo: R });
  assert.deepEqual(r.body, { ok: true, stopped: true });
  assert.deepEqual(gh.meta[R].collaborators, []);
  assert.deepEqual(gh.invites.map(i => i.id), [6]);
  assert.deepEqual(file(R, 'board.json').members, ['me']);
  assert.deepEqual(file(R, 'board.json').projects, ['Alpha']);
  assert.equal(file(R, 'board.json').paused, true);
  assert.equal(gh.repo('me/data').files['board.json'], undefined); // my entry untouched
});

test('leave: a repo not on my board is refused', async () => {
  asUser('me', ownSeed());
  const r = await api('POST', '/api/shared/leave', { repo: R });
  assert.equal(r.status, 404);
  assert.equal(r.body.code, 'shared');
  assert.equal((await api('POST', '/api/shared/leave', { repo: 'nope' })).status, 400);
});

test('local mode: share, invite, join and leave run on the folder and invites.json backend', async () => {
  const dir = path.join(dataDir, 'shared');
  const inv = () => JSON.parse(fs.readFileSync(path.join(dir, 'invites.json'), 'utf8'));
  fs.writeFileSync(path.join(dataDir, 'units.json'), JSON.stringify({ units: [unit(['me', 'ipl'])] }));
  await api('POST', '/api/projects', { name: 'Loc' });
  await api('POST', '/api/items', { id: 'i-l-1', title: 'L', project: 'Loc' });
  await api('POST', '/api/items/i-l-1/time', T('t-l-1'));
  assert.equal((await api('GET', '/api/session')).body.login, 'me');
  const s = await share('Loc');
  assert.deepEqual(s.body, { shared: { name: 'Loc', repo: 'me/triage-shared-loc' } });
  const meta = () => JSON.parse(fs.readFileSync(path.join(dir, 'me', 'triage-shared-loc', 'meta.json'), 'utf8'));
  assert.deepEqual([meta().description, meta().owner], ['Loc', 'me']);
  assert.deepEqual(inv().map(i => [i.repo, i.project, i.from, i.to]), [['me/triage-shared-loc', 'Loc', 'me', 'ipl']]);
  const sb = (await api('GET', '/api/s/me/triage-shared-loc/board')).body;
  assert.deepEqual([sb.projects, sb.items.map(i => i.id), sb.members], [['Loc'], ['i-l-1'], ['me', 'ipl']]);
  const mine = (await api('GET', '/api/board')).body;
  assert.deepEqual(mine.shared, [{ name: 'Loc', repo: 'me/triage-shared-loc' }]);
  assert.deepEqual(mine.sharedTime['i-l-1'].map(e => e.id), ['t-l-1']);
  // stop sharing: the invitation is cancelled
  assert.equal((await api('POST', '/api/shared/leave', { repo: 'me/triage-shared-loc' })).body.stopped, true);
  assert.deepEqual(inv(), []);

  // someone else's project: I am invited, join, log time, leave
  const theirs = path.join(dir, 'ipl', 'triage-shared-th');
  fs.mkdirSync(theirs, { recursive: true });
  fs.writeFileSync(path.join(theirs, 'meta.json'), JSON.stringify({ description: 'Theirs', owner: 'ipl', collaborators: [] }));
  fs.writeFileSync(path.join(theirs, 'board.json'), JSON.stringify({ projects: ['Theirs'], items: [{ id: 'i-t-1', title: 'T', project: 'Theirs', status: 'open' }], members: ['ipl', 'me'] }));
  fs.writeFileSync(path.join(dir, 'invites.json'), JSON.stringify([{ id: 9, repo: 'ipl/triage-shared-th', project: 'Theirs', from: 'ipl', to: 'me' }]));
  assert.deepEqual((await api('GET', '/api/shared/invites')).body, [{ id: 9, repo: 'ipl/triage-shared-th', project: 'Theirs', from: 'ipl' }]);
  assert.equal((await api('POST', '/api/shared/join', { id: 9 })).status, 200);
  assert.deepEqual(inv(), []);
  assert.equal((await api('POST', '/api/items/i-t-1/time?shared=ipl/triage-shared-th&title=T', T('t-t-1', '2026-01-06'))).status, 200);
  assert.equal((await api('POST', '/api/shared/leave', { repo: 'ipl/triage-shared-th' })).status, 200);
  const arch = (await api('GET', '/api/archive')).body.items.find(i => i.id === 'i-t-1');
  assert.deepEqual([arch.title, arch.project, arch.time.map(e => e.id)], ['T', 'Theirs', ['t-t-1']]);
  const after = (await api('GET', '/api/board')).body;
  assert.deepEqual(after.shared.map(x => x.name), ['Loc']);
  assert.ok(!('i-t-1' in after.sharedTime));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(theirs, 'meta.json'), 'utf8')).collaborators, []);
});
