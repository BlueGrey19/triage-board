// Race (#55): hours before Triage Board, the race report and the unit totals.
const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'triage-race-'));
Object.assign(process.env, { TRIAGE_NO_DOTENV: '1', GITHUB_CLIENT_ID: '', GITHUB_CLIENT_SECRET: '', DATA_DIR: dataDir });
const app = require('../../server');
const { createFakeGithub } = require('../helpers/fake-github');
const { unit, memUnits } = require('../helpers/units');
const { normalizeBoard, normalizeArchive } = require('../../lib/model');
const { normalizeUnits } = require('../../lib/units');

let gh, units, server, base;
before(async () => {
  server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
});
after(async () => { await new Promise(r => server.close(r)); fs.rmSync(dataDir, { recursive: true, force: true }); });
// me is Admin (local mode default) in unit A with ipl (SE); bob (SE) and cat (agent) are in unit B.
beforeEach(() => {
  gh = createFakeGithub(); gh.install();
  units = memUnits([unit(['me', 'ipl'], { name: 'Alpha' }), unit(['bob', 'cat'], { name: 'Beta' })], { ipl: 'se', bob: 'se', cat: 'agent' });
  app.locals.unitsStoreOverride = units;
});
afterEach(() => {
  gh.uninstall();
  ['storeOverride', 'sharedStoreFactory', 'githubUser', 'unitsStoreOverride'].forEach(k => delete app.locals[k]);
});

async function api(method, url, body) {
  const r = await fetch(base + url, {
    method, headers: { 'X-Triage': '1', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const SEED = { projects: ['Mine'], items: [{ id: 'i-m-1', title: 'M', project: 'Mine', status: 'open' }] };
const OTHER = { projects: ['Theirs'], items: [{ id: 'i-t-1', title: 'T', project: 'Theirs', status: 'open' }] };
const CAT = { projects: ['Cats'], items: [{ id: 'i-c-1', title: 'C', project: 'Cats', status: 'open' }] };
function as(login) {
  app.locals.githubUser = { login, token: 'tok-' + login };
  app.locals.storeOverride = gh.store(login === 'me' ? SEED : login === 'cat' ? CAT : OTHER, { owner: login, repo: 'data' });
  app.locals.sharedStoreFactory = repo => {
    const [owner, name] = repo.split('/');
    return gh.store(undefined, { owner, repo: name, shared: true });
  };
}
const file = (repo, f) => JSON.parse(gh.repo(repo).files[f]);
const T = (id, mins) => ({ id, day: '2026-01-06', mins });
const race = async () => (await api('GET', '/api/race')).body;
const totals = async () => Object.fromEntries((await race()).units.map(u => [u.name, [u.projects, u.hours, u.carried, u.points]]));
const report = who => { as(who); return api('POST', '/api/race/report'); };
const SR = 'ipl/triage-shared-theirs', S = '/api/s/' + SR;

// ipl shares Theirs with cat; ipl and cat both log time on it
async function sharedWithCat() {
  as('ipl');
  const sh = await api("POST", "/api/shared", { project: "Theirs", invite: ["cat"] }); assert.equal(sh.status, 200, JSON.stringify(sh.body));
  as('cat');
  const inv = (await api('GET', '/api/shared/invites')).body;
  assert.equal((await api('POST', '/api/shared/join', { id: inv[0].id })).status, 200);
  const Q = '?shared=' + SR + '&title=T';
  assert.equal((await api('POST', '/api/items/i-t-1/time' + Q, T('t-c-1', 120))).status, 200);
  as('ipl');
  assert.equal((await api('POST', '/api/items/i-t-1/time' + Q, T('t-i-1', 60))).status, 200);
}

/* ---------- hours before Triage Board ---------- */

test('past: SE and Admin only, not In-house, validated and cleaned; 0 removes it', async () => {
  as('bob');
  assert.equal((await api('POST', '/api/projects/Theirs/past', { hours: 5 })).status, 200); // bob is an SE
  as('cat');
  const no = await api('POST', '/api/projects/Cats/past', { hours: 5 });
  assert.deepEqual([no.status, no.body.code], [403, 'role']);
  as('me');
  const p = '/api/projects/Mine/past';
  assert.equal((await api('POST', '/api/projects/In-house/past', { hours: 5 })).status, 400);
  for (const hours of [-1, 100001, 'x', undefined, NaN]) assert.equal((await api('POST', p, { hours })).status, 400, String(hours));
  assert.equal((await api('POST', '/api/projects/Nope/past', { hours: 1 })).status, 404);
  const r = await api('POST', p, { hours: 2.504, note: '  from\nthe old tool  ' });
  assert.deepEqual(r.body.projectPast, { Mine: { mins: 150, note: 'from the old tool' } });
  assert.deepEqual((await api('POST', p, { hours: 1 })).body.projectPast, { Mine: { mins: 60, note: '' } });
  assert.equal((await api('POST', p, { hours: 0 })).body.projectPast, undefined);
});

test('past: normalised on both boards; moves to the archive record on close, back on reopen, goes on remove', async () => {
  const b = normalizeBoard({ projects: ['A', 'B'], projectPast: { A: { mins: 30, note: 'x' }, B: { mins: 0 }, Gone: { mins: 5 }, 'In-house': { mins: 5 } } });
  assert.deepEqual(b.projectPast, { A: { mins: 30, note: 'x' } });
  assert.deepEqual(normalizeBoard({ projects: ['A'], projectPast: { A: { mins: 1.5 } } }, { shared: true }).projectPast, undefined);
  assert.deepEqual(normalizeBoard({ projects: ['A'], projectPast: { A: { mins: 5 } } }, { shared: true }).projectPast, { A: { mins: 5, note: '' } });
  assert.deepEqual(normalizeArchive({ projects: [{ name: 'A', closedAt: 'x', past: { mins: 9, note: 'n' } }, { name: 'B', past: 3 }] }).projects.map(p => p.past), [{ mins: 9, note: 'n' }, undefined]);
  as('me');
  await api('POST', '/api/projects/Mine/past', { hours: 3, note: 'old' });
  await api('POST', '/api/projects/Mine/close');
  assert.deepEqual(file('me/data', 'archive.json').projects[0].past, { mins: 180, note: 'old' });
  assert.equal(file('me/data', 'board.json').projectPast, undefined);
  await api('POST', '/api/projects/Mine/reopen');
  assert.deepEqual(file('me/data', 'board.json').projectPast, { Mine: { mins: 180, note: 'old' } });
  assert.equal(file('me/data', 'archive.json').projects.length, 0);
  await api('DELETE', '/api/projects/Mine');
  assert.equal(file('me/data', 'board.json').projectPast, undefined);
});

test('past: works on a shared project through /api/s, SE only', async () => {
  await sharedWithCat();
  as('cat');
  assert.equal((await api('POST', S + '/projects/Theirs/past', { hours: 1 })).body.code, 'role');
  as('ipl');
  assert.equal((await api('POST', S + '/projects/Theirs/past', { hours: 4 })).status, 200);
  assert.deepEqual(file(SR, 'board.json').projectPast, { Theirs: { mins: 240, note: '' } });
});

/* ---------- the report and the race ---------- */

test('report: an SE/Admin private project counts for their unit, an agent\'s does not', async () => {
  as('me');
  await api('POST', '/api/items/i-m-1/time', T('t-m-1', 90));
  await api('POST', '/api/projects/Mine/past', { hours: 0.5 });
  await api('POST', '/api/projects/Mine/close');
  as('cat');
  await api('POST', '/api/items/i-c-1/time', T('t-c-9', 600));
  await api('POST', '/api/projects/Cats/close');
  assert.deepEqual((await report('me')).body, { ok: true });
  await report('cat');
  assert.deepEqual(await totals(), { Alpha: [1, 2, 0.5, 0.02], Beta: [0, 0, 0, 0] });
  const rec = units.race().years[String(new Date().getFullYear())];
  assert.deepEqual(Object.keys(rec), ['me/Mine']);
});

test('report: a shared project counts once for the owner\'s unit, with an agent from another unit and past hours once', async () => {
  await sharedWithCat();
  await api('POST', S + '/projects/Theirs/past', { hours: 3 });
  assert.equal((await api('POST', S + '/projects/Theirs/close')).status, 200);
  await report('ipl'); await report('cat'); await report('cat');
  assert.deepEqual(await totals(), { Alpha: [1, 6, 3, 0.06], Beta: [0, 0, 0, 0] }); // 3h + 2h + 1h
  const first = units.race().updatedAt;
  await report('cat');
  assert.equal(units.race().updatedAt, first); // nothing changed: nothing written
});

test('report: the unit is fixed at close, also when the owner moves unit; a unit-less owner gets one later and is then fixed', async () => {
  await sharedWithCat();
  await api('POST', S + '/projects/Theirs/close');
  await report('ipl');
  await units.mutate(d => { d.units[0].members = ['me']; d.units[1].members.push('ipl'); });
  await report('cat');
  assert.deepEqual(await totals(), { Alpha: [1, 3, 0, 0.03], Beta: [0, 0, 0, 0] });
  // no unit at close: counts for nobody until the owner has one
  await units.mutate(d => { d.units[0].members = ['me']; d.units[1].members = ['bob', 'cat']; d.race = undefined; });
  await report('ipl');
  assert.deepEqual(await totals(), { Alpha: [0, 0, 0, 0], Beta: [0, 0, 0, 0] });
  await units.mutate(d => { d.units[1].members.push('ipl'); });
  await report('cat');
  await units.mutate(d => { d.units[1].members = ['bob', 'cat']; d.units[0].members.push('ipl'); });
  await report('ipl');
  assert.deepEqual(await totals(), { Alpha: [0, 0, 0, 0], Beta: [1, 3, 0, 0.03] });
});

test('report: reopening removes the project from the race', async () => {
  await sharedWithCat();
  await api('POST', S + '/projects/Theirs/close');
  await report('ipl');
  assert.equal((await totals()).Alpha[0], 1);
  as('ipl');
  await api('POST', S + '/projects/Theirs/reopen');
  await report('ipl');
  assert.deepEqual(await totals(), { Alpha: [0, 0, 0, 0], Beta: [0, 0, 0, 0] });
  as('me');
  await api('POST', '/api/projects/Mine/close');
  await report('me');
  assert.equal((await totals()).Alpha[0], 1);
  await api('POST', '/api/projects/Mine/reopen');
  await report('me');
  assert.equal((await totals()).Alpha[0], 0);
});

test('report: projects closed in earlier years are ignored', async () => {
  gh.files['archive.json'] = JSON.stringify({ items: [{ id: 'i-o-1', project: 'Old', time: [T('t-o-1', 600)] }], projects: [{ name: 'Old', closedAt: '2020-02-01T00:00:00.000Z' }] });
  await report('me');
  assert.deepEqual(await totals(), { Alpha: [0, 0, 0, 0], Beta: [0, 0, 0, 0] });
  assert.equal(units.race().updatedAt, null); // nothing to record: nothing written
});

test('GET /api/race: unit totals only, no people; every unit is listed; units off', async () => {
  as('me');
  await api('POST', '/api/items/i-m-1/time', T('t-m-1', 60));
  await api('POST', '/api/projects/Mine/close');
  await report('me');
  const r = await race();
  assert.deepEqual(Object.keys(r).sort(), ['enabled', 'mine', 'units', 'updatedAt', 'year']);
  assert.deepEqual(r.units.map(u => Object.keys(u).sort()), Array(2).fill(['carried', 'char', 'hours', 'id', 'name', 'points', 'projects']));
  assert.equal(r.mine, units.data()[0].id);
  assert.ok(!/"(me|ipl|bob|cat)"/.test(JSON.stringify(r)));
  app.locals.unitsStoreOverride = null;
  assert.deepEqual((await api('POST', '/api/race/report')).body, { ok: true, enabled: false });
  assert.equal((await race()).enabled, false);
});

test('normalizeUnits keeps only valid race records', () => {
  const rec = { name: 'P', owner: 'me', unit: 'u-00000001', closedAt: '2026-03-01T00:00:00.000Z', past: 60, hours: { me: 30, 'bad login': 5, ipl: -1 } };
  const out = normalizeUnits({ race: { updatedAt: 'nope', years: { 2026: { 'me/P': rec, junk: { name: '' }, x: 5 }, abc: {}, 2025: [] } } }).race;
  assert.deepEqual(out, { updatedAt: null, years: { 2026: { 'me/P': { ...rec, hours: { me: 30 } } } } });
  assert.equal(normalizeUnits(null).race, undefined);
});
