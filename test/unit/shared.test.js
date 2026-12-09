// Shared projects (#52 step 1): model fields, the shared store, and the /api/s/<owner>/<repo>/ routes.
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
afterEach(() => { gh.uninstall(); delete app.locals.storeOverride; delete app.locals.sharedStoreFactory; });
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
