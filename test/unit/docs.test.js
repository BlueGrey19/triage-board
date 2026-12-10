// Project documents: the helpers, the model, both stores' file methods, and the routes (upload, link, remove, serve, roles,
// close / reopen / share carrying them, change stamps on a shared board).
const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'triage-docs-'));
Object.assign(process.env, { TRIAGE_NO_DOTENV: '1', GITHUB_CLIENT_ID: '', GITHUB_CLIENT_SECRET: '', DATA_DIR: dataDir });
const app = require('../../server');
const docs = require('../../lib/docs');
const { createLocalStore } = require('../../lib/store-local');
const { normalizeBoard, normalizeArchive } = require('../../lib/model');
const { createFakeGithub } = require('../helpers/fake-github');
const { unit, memUnits } = require('../helpers/units');

const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(40, 'x')]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20)]);
const AT = '2026-12-03T10:00:00.000Z';

/* ---------- helpers and model ---------- */

test('cleanFileName: no folders, control or reserved characters, extension kept', () => {
  assert.equal(docs.cleanFileName('..\\..\\etc/pass\u0000wd.pdf'), 'pass wd.pdf');
  assert.equal(docs.cleanFileName('a<b>:"c|d?*.pdf'), 'a_b___c_d__.pdf');
  assert.equal(docs.cleanFileName('...hidden'), 'hidden');
  assert.equal(docs.cleanFileName('NUL.txt'), '_NUL.txt');
  assert.equal(docs.cleanFileName('   '), 'file');
  const long = docs.cleanFileName('x'.repeat(300) + '.pdf');
  assert.equal(long.length, 120);
  assert.ok(long.endsWith('.pdf'));
});

test('cleanUrl: http and https only', () => {
  assert.equal(docs.cleanUrl('https://workdrive.zoho.com/file/abc'), 'https://workdrive.zoho.com/file/abc');
  assert.equal(docs.cleanUrl('http://a.b'), 'http://a.b/');
  ['javascript:alert(1)', 'data:text/html,hi', 'file:///etc/passwd', 'ftp://a.b', 'not a url', '', null, 'https://' + 'a'.repeat(2100)]
    .forEach(u => assert.equal(docs.cleanUrl(u), '', String(u)));
});

test('sniffType: only the inline types, from the first bytes', () => {
  assert.equal(docs.sniffType(PDF), 'application/pdf');
  assert.equal(docs.sniffType(PNG), 'image/png');
  assert.equal(docs.sniffType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])), 'image/jpeg');
  assert.equal(docs.sniffType(Buffer.from('GIF89a......')), 'image/gif');
  assert.equal(docs.sniffType(Buffer.from('RIFF....WEBPVP8 ')), 'image/webp');
  assert.equal(docs.sniffType(Buffer.from('<html><script>alert(1)</script>')), '');
  assert.equal(docs.sniffType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), '');
});

test('board.projectDocs: validated for own and shared boards, capped, not on In-house or unknown projects', () => {
  const good = { id: 'd-0123456789abcdef', name: 'SOW.pdf', kind: 'file', size: 10, type: 'application/pdf', by: 'matt', at: AT };
  const link = { id: 'd-fedcba9876543210', name: 'Plan', kind: 'link', url: 'https://a.b/c', by: 'priya', at: AT };
  const many = Array.from({ length: 60 }, (_, i) => ({ ...good, id: 'd-' + String(i).padStart(16, '0') }));
  const raw = { projects: ['P', 'In-house'], projectDocs: {
    P: [good, link, good, { ...link, id: 'd-1111111111111111', url: 'javascript:alert(1)' }, { ...good, id: 'bad' }, { ...good, id: 'd-2222222222222222', size: 26 * 1024 * 1024 }, null],
    'In-house': [good], Gone: [good]
  } };
  for (const opts of [undefined, { shared: true }]) {
    const b = normalizeBoard(JSON.parse(JSON.stringify(raw)), opts);
    assert.deepEqual(Object.keys(b.projectDocs), ['P']);
    assert.deepEqual(b.projectDocs.P, [good, link]);
  }
  assert.equal(normalizeBoard({ projects: ['P'], projectDocs: { P: many } }).projectDocs.P.length, docs.MAX_DOCS);
  assert.equal(normalizeBoard({ projects: ['P'], projectDocs: { P: [] } }).projectDocs, undefined);
  assert.equal(normalizeBoard({ projectDocs: [] }).projectDocs, undefined);
  assert.deepEqual(normalizeArchive({ projects: [{ name: 'P', docs: [good, { id: 'x' }] }] }).projects[0].docs, [good]);
});

/* ---------- stores ---------- */

test('local store: put, get, replace, delete, and no way out of the data folder', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'triage-docs-local-'));
  const log = console.log; console.log = () => {};
  const s = createLocalStore({ dataDir: dir, seed: { projects: [], items: [] } });
  console.log = log;
  try {
    const bytes = crypto.randomBytes(2 * 1024 * 1024);
    assert.equal(await s.getFile('docs/d-1/a.bin'), null);
    await s.putFile('docs/d-1/a.bin', bytes);
    assert.ok(bytes.equals(await s.getFile('docs/d-1/a.bin')));
    await s.putFile('docs/d-1/a.bin', Buffer.from('new'));
    assert.equal((await s.getFile('docs/d-1/a.bin')).toString(), 'new');
    assert.equal(await s.deleteFile('docs/d-1/a.bin'), true);
    assert.equal(await s.deleteFile('docs/d-1/a.bin'), false);
    assert.ok(!fs.existsSync(path.join(dir, 'docs', 'd-1')));
    await assert.rejects(s.putFile('docs/../board.json', Buffer.from('x')));
    await assert.rejects(s.getFile('../x'));
    await assert.rejects(s.putFile('board.json', Buffer.from('x')));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

let gh;
beforeEach(() => { gh = createFakeGithub(); gh.install(); });
afterEach(() => {
  gh.uninstall();
  ['storeOverride', 'sharedStoreFactory', 'githubUser', 'unitsStoreOverride'].forEach(k => delete app.locals[k]);
});

test('GitHub store: files over 1 MB come back byte for byte, replace, delete, commit says who', async () => {
  const s = gh.store(undefined, { owner: 'me', repo: 'data', by: 'bob' });
  const bytes = crypto.randomBytes(3 * 1024 * 1024);
  assert.equal(await s.getFile('docs/d-1/Big file.bin'), null);
  await s.putFile('docs/d-1/Big file.bin', bytes, 'Add document: Big file.bin');
  assert.ok(bytes.equals(await s.getFile('docs/d-1/Big file.bin')));
  await s.putFile('docs/d-1/Big file.bin', Buffer.from('x'), 'Add document: Big file.bin'); // a retry replaces
  assert.equal((await s.getFile('docs/d-1/Big file.bin')).toString(), 'x');
  assert.equal(await s.deleteFile('docs/d-1/Big file.bin', 'Remove document'), true);
  assert.equal(await s.deleteFile('docs/d-1/Big file.bin', 'Remove document'), false);
  assert.deepEqual(gh.log, ['docs/d-1/Big file.bin | Add document: Big file.bin (by bob)', 'docs/d-1/Big file.bin | Add document: Big file.bin (by bob)', 'docs/d-1/Big file.bin | Remove document (by bob)']);
});

/* ---------- routes ---------- */

let server, base;
before(async () => { server = app.listen(0); await new Promise(r => server.once('listening', r)); base = 'http://127.0.0.1:' + server.address().port; });
after(async () => { await new Promise(r => server.close(r)); fs.rmSync(dataDir, { recursive: true, force: true }); });

const api = async (method, url, body) => {
  const r = await fetch(base + url, { method, headers: { 'X-Triage': '1', 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const upload = async (url, name, bytes, type = 'application/octet-stream') => {
  const r = await fetch(base + url, { method: 'POST', headers: { 'X-Triage': '1', 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(name), 'X-File-Type': type }, body: bytes });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const get = url => fetch(base + url, { headers: { 'X-Triage': '1' } });

const SR = 'ipl/triage-shared-theirs', S = '/api/s/' + SR;
const file = (repo, f) => JSON.parse(gh.repo(repo).files[f]);
const putJson = (repo, f, data) => { gh.repo(repo).files[f] = JSON.stringify(data); };
// ipl and bob are SEs, cat an Agent. 'me' is the local Admin.
function as(login, seed) {
  app.locals.githubUser = { login, token: 'tok-' + login };
  app.locals.unitsStoreOverride = memUnits([unit(['me', 'ipl']), unit(['bob', 'cat'])], { ipl: 'se', bob: 'se', cat: 'agent' });
  app.locals.storeOverride = gh.store(seed, { owner: login, repo: 'data' });
  app.locals.sharedStoreFactory = repo => { const [owner, name] = repo.split('/'); return gh.store(undefined, { owner, repo: name, shared: true }); };
}
const ownSeed = () => ({ projects: ['Alpha'], items: [], shared: [{ name: 'Theirs', repo: SR }] });
function sharedAs(login) {
  as(login, ownSeed());
  putJson(SR, 'board.json', { projects: ['Theirs'], items: [], members: ['ipl', 'bob', 'cat'] });
}
const ob = () => file('me/data', 'board.json');
const sb = () => file(SR, 'board.json');

test('upload: listed on the own board, bytes stored, readable again; link added; both removed', async () => {
  as('me', { projects: ['Alpha'], items: [] });
  const up = await upload('/api/projects/Alpha/docs', 'SOW v2.pdf', PDF, 'application/pdf');
  assert.equal(up.status, 200);
  const d = up.body.doc;
  assert.deepEqual([d.name, d.kind, d.size, d.type, d.by], ['SOW v2.pdf', 'file', PDF.length, 'application/pdf', 'me']);
  assert.match(d.id, docs.DOC_ID_RE);
  assert.deepEqual(ob().projectDocs.Alpha, [d]);
  assert.ok(PDF.equals(gh.files['docs/' + d.id + '/SOW v2.pdf']));
  const lk = await api('POST', '/api/projects/Alpha/links', { name: 'Plan\nB', url: 'https://workdrive.zoho.com/x' });
  assert.equal(lk.status, 200);
  assert.deepEqual([lk.body.doc.name, lk.body.doc.kind, lk.body.doc.url], ['Plan B', 'link', 'https://workdrive.zoho.com/x']);
  assert.equal(ob().projectDocs.Alpha.length, 2);
  assert.equal((await api('DELETE', '/api/projects/Alpha/docs/' + d.id)).status, 200);
  assert.equal((await api('DELETE', '/api/projects/Alpha/docs/' + d.id)).status, 200); // a retry
  assert.equal(gh.files['docs/' + d.id + '/SOW v2.pdf'], undefined);
  assert.equal(ob().projectDocs.Alpha.length, 1);
  assert.equal((await api('DELETE', '/api/projects/Alpha/docs/' + lk.body.doc.id)).status, 200);
  assert.equal(ob().projectDocs, undefined);
});

test('upload limits: exactly 25 MB is fine, one byte more is refused with a clear message; empty, In-house, unknown project refused', async () => {
  as('me', { projects: ['Alpha'], items: [] });
  const ten = Buffer.alloc(25 * 1024 * 1024, 1);
  assert.equal((await upload('/api/projects/Alpha/docs', 'ten.bin', ten)).status, 200);
  const big = await upload('/api/projects/Alpha/docs', 'SOW-final.pdf', Buffer.alloc(25 * 1024 * 1024 + 1, 1));
  assert.equal(big.status, 413);
  assert.equal(big.body.code, 'too-big');
  assert.match(big.body.error, /^SOW-final\.pdf is 25 MB\. The limit is 25 MB\.$/);
  const huge = await upload('/api/projects/Alpha/docs', 'huge.bin', Buffer.alloc(31 * 1024 * 1024, 1)); // over the route's body limit
  assert.equal(huge.status, 413);
  assert.equal((await upload('/api/projects/Alpha/docs', 'empty.txt', Buffer.alloc(0))).status, 400);
  assert.equal((await upload('/api/projects/In-house/docs', 'a.txt', Buffer.from('a'))).status, 400);
  assert.equal((await upload('/api/projects/Nope/docs', 'a.txt', Buffer.from('a'))).status, 404);
  assert.equal(ob().projectDocs.Alpha.length, 1);
  assert.deepEqual(Object.keys(gh.files).filter(f => f.startsWith('docs/')).length, 1); // nothing left behind
});

test('the global JSON limit stays 2 MB', async () => {
  as('me', { projects: ['Alpha'], items: [] });
  assert.equal((await api('POST', '/api/projects', { name: 'x'.repeat(3 * 1024 * 1024) })).status, 413);
});

test('file names are sanitised on upload', async () => {
  as('me', { projects: ['Alpha'], items: [] });
  const r = await upload('/api/projects/Alpha/docs', '..\\..\\evil/../../x:y.pdf', PDF, 'application/pdf');
  assert.equal(r.body.doc.name, 'x_y.pdf');
  assert.ok(gh.files['docs/' + r.body.doc.id + '/x_y.pdf']);
});

test('links: only http and https, a name is needed', async () => {
  as('me', { projects: ['Alpha'], items: [] });
  for (const url of ['javascript:alert(1)', 'data:text/html,x', 'file:///c:/x', 'workdrive.zoho.com', '']) {
    assert.equal((await api('POST', '/api/projects/Alpha/links', { name: 'x', url })).status, 400, url);
  }
  assert.equal((await api('POST', '/api/projects/Alpha/links', { name: '  ', url: 'https://a.b' })).status, 400);
  assert.equal((await api('POST', '/api/projects/In-house/links', { name: 'x', url: 'https://a.b' })).status, 400);
  assert.equal(gh.files['board.json'], undefined); // nothing was written
});

test('50 documents per project', async () => {
  as('me', { projects: ['Alpha'], items: [] });
  for (let i = 0; i < docs.MAX_DOCS; i++) assert.equal((await api('POST', '/api/projects/Alpha/links', { name: 'l' + i, url: 'https://a.b/' + i })).status, 200);
  assert.equal((await api('POST', '/api/projects/Alpha/links', { name: 'one more', url: 'https://a.b/z' })).status, 400);
});

test('serving: a PDF and images show inline with locked-down headers', async () => {
  as('me', { projects: ['Alpha'], items: [] });
  const d = (await upload('/api/projects/Alpha/docs', 'SOW v2 é.pdf', PDF, 'application/pdf')).body.doc;
  const r = await get('/api/projects/Alpha/docs/' + d.id + '/file');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/pdf');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.match(r.headers.get('content-disposition'), /^inline; filename="SOW v2 _\.pdf"; filename\*=UTF-8''SOW%20v2%20%C3%A9\.pdf$/);
  assert.match(r.headers.get('content-security-policy'), /^default-src 'none'/);
  assert.ok(PDF.equals(Buffer.from(await r.arrayBuffer())));
  const dl = await get('/api/projects/Alpha/docs/' + d.id + '/file?download=1');
  assert.match(dl.headers.get('content-disposition'), /^attachment;/);
  assert.equal(dl.headers.get('content-type'), 'application/octet-stream');
  const img = (await upload('/api/projects/Alpha/docs', 'a.png', PNG, 'image/png')).body.doc;
  const ri = await get('/api/projects/Alpha/docs/' + img.id + '/file');
  assert.equal(ri.headers.get('content-type'), 'image/png');
  assert.match(ri.headers.get('content-security-policy'), /sandbox/);
});

test('serving: HTML, SVG and files whose type and bytes disagree are always attachments', async () => {
  as('me', { projects: ['Alpha'], items: [] });
  const cases = [
    ['page.html', '<html><script>alert(1)</script></html>', 'text/html'],
    ['pic.svg', '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>', 'image/svg+xml'],
    ['fake.pdf', '<html><script>alert(1)</script></html>', 'application/pdf'],   // says PDF, is HTML
    ['fake.png', '%PDF-1.4 and some more bytes', 'image/png'],                   // says PNG, is a PDF
    ['real.pdf', '%PDF-1.4 and some more bytes', 'text/html'],                   // is a PDF, says HTML
    ['notes.txt', 'hello', 'text/plain']
  ];
  for (const [name, body, type] of cases) {
    const d = (await upload('/api/projects/Alpha/docs', name, Buffer.from(body), type)).body.doc;
    const r = await get('/api/projects/Alpha/docs/' + d.id + '/file');
    assert.equal(r.status, 200, name);
    assert.equal(r.headers.get('content-type'), 'application/octet-stream', name);
    assert.match(r.headers.get('content-disposition'), /^attachment;/, name);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff', name);
    assert.match(r.headers.get('content-security-policy'), /sandbox/, name);
  }
});

test('serving: links, unknown ids and bad ids are not files', async () => {
  as('me', { projects: ['Alpha'], items: [] });
  const l = (await api('POST', '/api/projects/Alpha/links', { name: 'x', url: 'https://a.b' })).body.doc;
  assert.equal((await get('/api/projects/Alpha/docs/' + l.id + '/file')).status, 404);
  assert.equal((await get('/api/projects/Alpha/docs/d-0000000000000000/file')).status, 404);
  assert.equal((await get('/api/projects/Alpha/docs/..%2F..%2Fboard.json/file')).status, 400);
});

/* ---------- roles and shared projects ---------- */

test('an Agent can add to a shared project but not remove; an SE can', async () => {
  sharedAs('cat');
  const up = await upload(S + '/projects/Theirs/docs', 'SOW.pdf', PDF, 'application/pdf');
  assert.equal(up.status, 200);
  const lk = await api('POST', S + '/projects/Theirs/links', { name: 'Plan', url: 'https://a.b/c' });
  assert.equal(lk.status, 200);
  assert.deepEqual(sb().projectDocs.Theirs.map(d => d.by), ['cat', 'cat']);
  assert.ok(gh.repo(SR).files['docs/' + up.body.doc.id + '/SOW.pdf']); // the bytes are in the shared repo
  assert.equal(gh.files['docs/' + up.body.doc.id + '/SOW.pdf'], undefined); // not in the Agent's own repo
  const no = await api('DELETE', S + '/projects/Theirs/docs/' + up.body.doc.id);
  assert.equal(no.status, 403);
  assert.equal(no.body.code, 'role');
  assert.equal(sb().projectDocs.Theirs.length, 2);
  // everyone on it can read the file, an outsider cannot (not on their board)
  assert.equal((await get(S + '/projects/Theirs/docs/' + up.body.doc.id + '/file')).status, 200);
  as('bob', ownSeed()); // same shared repo, another person
  assert.equal((await api('DELETE', S + '/projects/Theirs/docs/' + up.body.doc.id)).status, 200);
  assert.equal((await api('DELETE', S + '/projects/Theirs/docs/' + lk.body.doc.id)).status, 200);
  assert.equal(sb().projectDocs, undefined);
  assert.equal(gh.repo(SR).files['docs/' + up.body.doc.id + '/SOW.pdf'], undefined);
});

test('a shared project that is not on my board is out of reach, files included', async () => {
  as('cat', { projects: [], items: [], shared: [] });
  putJson(SR, 'board.json', { projects: ['Theirs'], items: [], members: ['ipl'] });
  assert.equal((await upload(S + '/projects/Theirs/docs', 'a.txt', Buffer.from('a'))).status, 404);
  assert.equal((await get(S + '/projects/Theirs/docs/d-0000000000000000/file')).status, 404);
});

test('an Agent can remove documents on their own private project', async () => {
  as('cat', { projects: ['Alpha'], items: [] });
  const d = (await upload('/api/projects/Alpha/docs', 'SOW.pdf', PDF, 'application/pdf')).body.doc;
  assert.equal((await api('DELETE', '/api/projects/Alpha/docs/' + d.id)).status, 200);
  assert.equal(file('cat/data', 'board.json').projectDocs, undefined);
});

test('adding or removing a document on a shared board stamps the change log for the others', async () => {
  sharedAs('bob');
  assert.equal(sb().log, undefined);
  const d = (await api('POST', S + '/projects/Theirs/links', { name: 'Plan', url: 'https://a.b/c' })).body.doc;
  assert.equal(sb().log.length, 1);
  assert.equal(sb().log[0].by, 'bob');
  as('cat', ownSeed()); // same shared repo, another person
  assert.equal((await api('POST', S + '/projects/Theirs/links', { name: 'Two', url: 'https://a.b/d' })).status, 200);
  assert.deepEqual(sb().log.map(e => e.by), ['bob', 'cat']);
  as('bob', ownSeed());
  assert.equal((await api('DELETE', S + '/projects/Theirs/docs/' + d.id)).status, 200);
  assert.deepEqual(sb().log.map(e => e.by), ['bob', 'cat', 'bob']);
});

/* ---------- close, reopen, remove, share ---------- */

test('close keeps the documents on the archive record and their files; reopen puts them back', async () => {
  as('me', { projects: ['Alpha'], items: [] });
  const d = (await upload('/api/projects/Alpha/docs', 'SOW.pdf', PDF, 'application/pdf')).body.doc;
  const l = (await api('POST', '/api/projects/Alpha/links', { name: 'Plan', url: 'https://a.b/c' })).body.doc;
  assert.equal((await api('POST', '/api/projects/Alpha/close')).status, 200);
  assert.equal(ob().projectDocs, undefined);
  assert.deepEqual(file('me/data', 'archive.json').projects[0].docs.map(x => x.id), [d.id, l.id]);
  assert.ok(gh.files['docs/' + d.id + '/SOW.pdf']);
  assert.equal((await api('POST', '/api/projects/Alpha/reopen')).status, 200);
  assert.deepEqual(ob().projectDocs.Alpha.map(x => x.id), [d.id, l.id]);
  assert.equal(file('me/data', 'archive.json').projects.length, 0);
  assert.equal((await get('/api/projects/Alpha/docs/' + d.id + '/file')).status, 200);
});

test('removing a project drops its documents and files', async () => {
  as('me', { projects: ['Alpha', 'Beta'], items: [] });
  const d = (await upload('/api/projects/Alpha/docs', 'SOW.pdf', PDF, 'application/pdf')).body.doc;
  const k = (await upload('/api/projects/Beta/docs', 'keep.pdf', PDF, 'application/pdf')).body.doc;
  assert.equal((await api('DELETE', '/api/projects/Alpha')).status, 200);
  assert.deepEqual(Object.keys(ob().projectDocs), ['Beta']);
  assert.equal(gh.files['docs/' + d.id + '/SOW.pdf'], undefined);
  assert.ok(gh.files['docs/' + k.id + '/keep.pdf']);
});

test('sharing a project copies its files to the shared repo and moves the documents off my board', async () => {
  as('me', { projects: ['Alpha'], items: [] });
  const d = (await upload('/api/projects/Alpha/docs', 'SOW.pdf', PDF, 'application/pdf')).body.doc;
  const l = (await api('POST', '/api/projects/Alpha/links', { name: 'Plan', url: 'https://a.b/c' })).body.doc;
  const r = await api('POST', '/api/shared', { project: 'Alpha', invite: 'ipl' });
  assert.equal(r.status, 200);
  const repo = r.body.shared.repo;
  assert.deepEqual(file(repo, 'board.json').projectDocs.Alpha.map(x => x.id), [d.id, l.id]);
  assert.ok(PDF.equals(gh.repo(repo).files['docs/' + d.id + '/SOW.pdf']));
  assert.equal(ob().projectDocs, undefined);
  assert.equal(gh.files['docs/' + d.id + '/SOW.pdf'], undefined);
  // and it is served through the shared route
  assert.equal((await get('/api/s/' + repo + '/projects/Alpha/docs/' + d.id + '/file')).status, 200);
});
