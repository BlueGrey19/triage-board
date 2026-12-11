// Agent items on shared projects (item.ag) and renaming a project (PATCH /api/projects/:name with { name }).
const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'triage-agents-'));
Object.assign(process.env, { TRIAGE_NO_DOTENV: '1', GITHUB_CLIENT_ID: '', GITHUB_CLIENT_SECRET: '', DATA_DIR: dataDir });
const app = require('../../server');
const { createFakeGithub } = require('../helpers/fake-github');
const { unit, memUnits } = require('../helpers/units');
const { newDocId } = require('../../lib/docs');

let gh, units, server, base;
before(async () => {
  server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
});
after(async () => { await new Promise(r => server.close(r)); fs.rmSync(dataDir, { recursive: true, force: true }); });
// me is the Admin (local mode default); ipl and bob are SEs, cat is an Agent.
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
function as(login, seed) {
  app.locals.githubUser = { login, token: 'tok-' + login };
  app.locals.storeOverride = gh.store(seed, { owner: login, repo: 'data' });
  app.locals.sharedStoreFactory = repo => {
    const [owner, name] = repo.split('/');
    return gh.store(undefined, { owner, repo: name, shared: true });
  };
}
const file = (repo, f) => JSON.parse(gh.repo(repo).files[f]);
const putFile = (repo, f, data) => { gh.repo(repo).files[f] = JSON.stringify(data); };
const it = (id, extra) => ({ id, title: id, project: 'Theirs', status: 'open', prio: 'medium', group: '', note: '', ...extra });

/* ---------- Agent items ---------- */

const SR = 'ipl/triage-shared-theirs', S = '/api/s/' + SR;
function sharedAs(login, items = []) {
  as(login, { projects: [], items: [], shared: [{ name: 'Theirs', repo: SR }] });
  putFile(SR, 'board.json', { projects: ['Theirs'], items, members: ['ipl', 'bob', 'cat'] });
}
const sb = () => file(SR, 'board.json');
const ag = id => sb().items.find(i => i.id === id).ag;

test('an item an Agent adds to a shared project is an Agent item, with or without the flag', async () => {
  sharedAs('cat');
  await api('POST', S + '/items', { id: 'i-a-1', title: 'A', project: 'Theirs' });
  sharedAs('cat', sb().items);
  await api('POST', S + '/items', { id: 'i-a-2', title: 'B', project: 'Theirs', forAgents: false });
  assert.deepEqual([ag('i-a-1'), ag('i-a-2')], ['cat', 'cat']);
});

test('an SE or Admin adds Agent items only on request; the flag is never kept as a field', async () => {
  for (const who of ['bob', 'me']) {
    sharedAs(who);
    await api('POST', S + '/items', { id: 'i-p-1', title: 'plain', project: 'Theirs' });
    sharedAs(who, sb().items);
    await api('POST', S + '/items', { id: 'i-p-2', title: 'for agents', project: 'Theirs', forAgents: true });
    sharedAs(who, sb().items);
    await api('POST', S + '/items', { id: 'i-p-3', title: 'not a boolean', project: 'Theirs', forAgents: 'yes' });
    assert.deepEqual([ag('i-p-1'), ag('i-p-2'), ag('i-p-3')], [undefined, who, undefined]);
    assert.ok(!('forAgents' in sb().items[1]));
  }
});

test('quick add (batch): the Agent flag is stamped on each new item', async () => {
  sharedAs('cat');
  await api('POST', S + '/items/batch', { items: [{ id: 'i-b-1', title: 'one', project: 'Theirs' }, { id: 'i-b-2', title: 'two', project: 'Theirs' }] });
  assert.deepEqual([ag('i-b-1'), ag('i-b-2')], ['cat', 'cat']);
  sharedAs('ipl', sb().items);
  await api('POST', S + '/items/batch', { forAgents: true, items: [{ id: 'i-b-3', title: 'three', project: 'Theirs' }] });
  assert.equal(ag('i-b-3'), 'ipl');
});

test('nobody can change the flag afterwards, and a role change moves nothing', async () => {
  sharedAs('cat', [it('i-o-1', { ag: 'cat' }), it('i-o-2')]);
  await api('PATCH', S + '/items/i-o-1', { ag: '', title: 'x' });
  await api('PATCH', S + '/items/i-o-2', { ag: 'cat', title: 'y' });
  sharedAs('ipl', sb().items);
  await api('PATCH', S + '/items/i-o-1', { ag: '', forAgents: false, prio: 'high' });
  await api('PATCH', S + '/items/i-o-2', { ag: 'ipl', forAgents: true, prio: 'high' });
  assert.deepEqual([ag('i-o-1'), ag('i-o-2')], ['cat', undefined]);
  await units.mutate(d => { d.people.cat = 'se'; });
  sharedAs('cat', sb().items);
  await api('PATCH', S + '/items/i-o-1', { status: 'doing' });
  assert.equal(ag('i-o-1'), 'cat');
});

test('private boards, units off and people without a role get no flag', async () => {
  as('cat', { projects: ['Mine'], items: [] });
  await api('POST', '/api/items', { id: 'i-q-1', title: 'mine', project: 'Mine', forAgents: true });
  assert.equal(file('cat/data', 'board.json').items[0].ag, undefined);
  sharedAs('zed'); // not in the people list
  await api('POST', S + '/items', { id: 'i-q-3', title: 'x', project: 'Theirs', forAgents: true });
  assert.equal(ag('i-q-3'), undefined);
});

test('units off: no flag even for an Agent-style request', async () => {
  app.locals.unitsStoreOverride = null;
  sharedAs('cat');
  await api('POST', S + '/items', { id: 'i-q-2', title: 'x', project: 'Theirs', forAgents: true });
  assert.equal(ag('i-q-2'), undefined);
});

/* ---------- rename ---------- */

const DOC = newDocId();
const SEED = () => ({
  projects: ['In-house', 'Old', 'Other'],
  projectColors: { Old: 'teal', Other: 'blue' }, projectStages: { Old: 'hypercare' }, projectPast: { Old: { mins: 120, note: 'before' } },
  projectDocs: { Old: [{ id: DOC, name: 'SOW', kind: 'link', url: 'https://example.com/sow', by: 'me', at: '2026-01-01T00:00:00.000Z' }] },
  coTicks: { '2026-01-05': { Old: 30, Other: 15 } },
  items: [it('i-r-1', { project: 'Old' }), it('i-r-2', { project: 'Old' }), it('i-r-3', { project: 'Other' })]
});
const B = () => app.locals.storeOverride.getBoard();
const patchName = (from, name) => api('PATCH', '/api/projects/' + encodeURIComponent(from), { name });

test('rename: every place the name is a key or value, in one go', async () => {
  as('me', SEED());
  await app.locals.storeOverride.mutateArchive(a => {
    a.items.push(it('i-r-9', { project: 'Old', status: 'done' }));
    a.projects.push({ name: 'Old', color: 'teal', closedAt: '2026-01-02T00:00:00.000Z' });
  });
  const snip = { id: 'sn-1', title: 'S', language: 'deluge', type: '', tags: [], projects: ['Other', 'Old'], description: '', code: 'x', created: 'c', updated: 'u' };
  await app.locals.storeOverride.putSnippet(snip, null, 'seed');
  await units.mutate(d => {
    d.race = { current: 'r-aaaaaaaa', updatedAt: null, list: [{ id: 'r-aaaaaaaa', name: 'Race', year: 2026, startedAt: '2026-01-01T00:00:00.000Z', endedAt: null, records: {
      'me/Old': { name: 'Old', owner: 'me', unit: null, closedAt: '2026-01-02T00:00:00.000Z', past: 0, hours: {} } } }] };
  });
  const r = await patchName('Old', '  New name ');
  assert.equal(r.status, 200);
  const b = await B();
  assert.deepEqual(b.projects, ['In-house', 'New name', 'Other']);
  assert.deepEqual(b.items.map(i => i.project), ['New name', 'New name', 'Other']);
  assert.deepEqual([b.projectColors, b.projectStages], [{ 'New name': 'teal', Other: 'blue' }, { 'New name': 'hypercare' }]);
  assert.equal(b.projectPast['New name'].mins, 120);
  assert.equal(b.projectDocs['New name'][0].name, 'SOW');
  assert.deepEqual(b.coTicks['2026-01-05'], { 'New name': 30, Other: 15 });
  assert.ok(!JSON.stringify(b).includes('"Old"'));
  const a = file('me/data', 'archive.json');
  assert.deepEqual([a.items[0].project, a.projects[0].name], ['New name', 'New name']);
  assert.deepEqual((await app.locals.storeOverride.getSnippet('sn-1')).snippet.projects, ['Other', 'New name']);
  const recs = units.race().list[0].records;
  assert.deepEqual(Object.keys(recs), ['me/New name']);
  assert.equal(recs['me/New name'].name, 'New name');
});

test('rename: refuses empty names, names that exist (any case), In-house, and unknown projects', async () => {
  as('me', SEED());
  assert.equal((await patchName('Old', '   ')).status, 400);
  assert.equal((await patchName('Old', 'other')).status, 409);
  assert.equal((await patchName('Old', 'IN-HOUSE')).status, 409);
  assert.equal((await patchName('In-house', 'Anything')).status, 400);
  assert.equal((await patchName('Nope', 'Fresh')).status, 404);
  assert.deepEqual((await B()).projects, ['In-house', 'Old', 'Other']);
  // a closed project in the archive keeps its name too
  await app.locals.storeOverride.mutateArchive(a => { a.projects.push({ name: 'Closed one', color: '', closedAt: '2026-01-02T00:00:00.000Z' }); });
  assert.equal((await patchName('Old', 'closed ONE')).status, 409);
  // only the case changes: fine
  assert.equal((await patchName('Old', 'OLD')).status, 200);
  assert.deepEqual((await B()).projects, ['In-house', 'OLD', 'Other']);
});

test('rename: colour changes still work and a colour-only patch keeps the name', async () => {
  as('me', SEED());
  assert.equal((await api('PATCH', '/api/projects/Old', { color: 'blue' })).status, 200);
  assert.deepEqual([(await B()).projects[1], (await B()).projectColors.Old], ['Old', 'blue']);
});

test('rename on a shared project: SE and Admin only, the shared repo only, repo name unchanged', async () => {
  const seed = [it('i-s-1')];
  for (const who of ['cat', 'zed']) {
    sharedAs(who, seed);
    assert.equal((await api('PATCH', S + '/projects/Theirs', { name: 'Renamed' })).status, who === 'cat' ? 403 : 400);
    assert.deepEqual(sb().projects, ['Theirs']);
  }
  sharedAs('bob', seed);
  const own = JSON.stringify(gh.repo('bob/data').files);
  assert.equal((await api('PATCH', S + '/projects/Theirs', { name: 'Renamed' })).status, 200);
  assert.deepEqual(sb().projects, ['Renamed']);
  assert.equal(sb().items[0].project, 'Renamed');
  assert.equal(sb().items[0].ch.by, 'bob'); // stamped, so the others' change dots light
  assert.equal(JSON.stringify(gh.repo('bob/data').files), own); // my own board was not touched
  assert.ok(gh.repo(SR).files['board.json']); // same repo
});

test('rename on a shared project with units off: anyone', async () => {
  app.locals.unitsStoreOverride = null;
  sharedAs('cat', [it('i-s-1')]);
  assert.equal((await api('PATCH', S + '/projects/Theirs', { name: 'Renamed' })).status, 200);
  assert.deepEqual(sb().projects, ['Renamed']);
});
