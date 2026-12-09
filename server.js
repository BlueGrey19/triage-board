/**
 * Triage Board — server.
 *
 * Serves the UI and a small REST API for the triage board and the snippet
 * library. Storage depends on configuration:
 *
 *   Local mode (default)   no login; data lives in data/board.json and
 *                          data/snippets/*.md on this machine.
 *   GitHub mode            "Sign in with GitHub" via a GitHub App; each user's
 *                          data lives in their own private repo
 *                          (board.json + snippets/*.md), versioned by git.
 *
 * GitHub mode switches on when GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET are
 * set (in .env or the environment). See README.md for setup.
 */

const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const express = require('express');

// TRIAGE_NO_DOTENV=1 skips .env (the automated tests set it).
if (process.env.TRIAGE_NO_DOTENV !== '1') require('./lib/env').loadEnv(path.join(__dirname, '.env'));

const {
  HttpError, SNIPPET_ID_RE, ITEM_ID_RE, SUBTASK_ID_RE, MAX_SUBTASKS, MAX_SNIPPET_LINKS, sanitizeSubtask,
  IN_HOUSE, lastCat, TIME_ID_RE, MAX_TIME_ENTRIES, MAX_ENTRY_MINS, validDay, cleanIso, sanitizeTimeEntry, normalizeBoard, SHARED_REPO_RE, isSharedMember, cleanProjectColor, STAGES, STAGE_KEYS, projectStage, effectiveStage, oneLine, sanitizeItem, sanitizeSnippet
} = require('./lib/model');
const { fmtMins } = require('./public/timeutil');
const { GitHubError, request, authorizeUrl, exchangeCode, refreshToken } = require('./lib/github');
const { parseCookies, serializeCookie, createSealer } = require('./lib/session');
const { createLocalStore } = require('./lib/store-local');
const { createGithubStore } = require('./lib/store-github');

/* ---------- config ---------- */

const PORT = Number(process.env.PORT) || 4317;
const BASE_URL = (process.env.BASE_URL || 'http://localhost:' + PORT).replace(/\/+$/, '');
const CLIENT_ID = process.env.GITHUB_CLIENT_ID || '';
const CLIENT_SECRET = process.env.GITHUB_CLIENT_SECRET || '';
const APP_SLUG = process.env.GITHUB_APP_SLUG || '';
const DATA_REPO = process.env.DATA_REPO || 'triage-data';
const SESSION_SECRET = process.env.SESSION_SECRET || '';
const ALLOWED_USERS = (process.env.ALLOWED_USERS || '')
  .split(',').map(s => s.trim().toLowerCase()).filter(Boolean);

const MODE = CLIENT_ID && CLIENT_SECRET ? 'github' : 'local';
const SECURE_COOKIES = BASE_URL.startsWith('https://');
const REDIRECT_URI = BASE_URL + '/auth/callback';
const SESSION_COOKIE = 'tb_session';
const STATE_COOKIE = 'tb_oauth_state';

if (MODE === 'github' && SESSION_SECRET.length < 32) {
  console.error('\n  SESSION_SECRET must be set (32+ random characters) when GitHub login is enabled.');
  console.error('  Generate one with:  node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"\n');
  process.exit(1);
}

const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, 'data');
const SEED = (() => {
  try { return normalizeBoard(JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'seed.json'), 'utf8'))); }
  catch (_) { return normalizeBoard(null); }
})();

const localStore = MODE === 'local' ? createLocalStore({ dataDir: DATA_DIR, seed: SEED }) : null;
const sealer = MODE === 'github' ? createSealer(SESSION_SECRET) : null;

/* ---------- app ---------- */

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '2mb' }));

// The service worker carries a version (a hash of everything in public/, taken
// once at startup) so a deploy gives browsers a new worker and a fresh cache.
const PUBLIC_DIR = path.join(__dirname, 'public');
const SW_VERSION = (() => {
  const hash = crypto.createHash('sha1');
  (function walk(dir) {
    fs.readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : 1))
      .forEach(e => {
        const f = path.join(dir, e.name);
        if (e.isDirectory()) return walk(f);
        hash.update(path.relative(PUBLIC_DIR, f).split(path.sep).join('/'));
        hash.update(fs.readFileSync(f));
      });
  })(PUBLIC_DIR);
  return hash.digest('hex').slice(0, 10);
})();
const SW_SOURCE = fs.readFileSync(path.join(PUBLIC_DIR, 'sw.js'), 'utf8').split('__SW_VERSION__').join(SW_VERSION);
app.get('/sw.js', (req, res) => {
  res.set({ 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-cache' });
  res.send(SW_SOURCE);
});
// index.html is revalidated every time so a deploy is noticed.
app.use(express.static(PUBLIC_DIR, {
  setHeaders: (res, file) => { if (/\.html$/.test(file)) res.set('Cache-Control', 'no-cache'); }
}));

// Wrap async handlers so rejections reach the error handler (Express 4).
const h = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/* ---------- sessions (GitHub mode) ---------- */

function setSession(res, s) {
  res.append('Set-Cookie', serializeCookie(SESSION_COOKIE, sealer.seal(s), {
    maxAge: 60 * 60 * 24 * 30, secure: SECURE_COOKIES
  }));
}
function clearSession(res) {
  res.append('Set-Cookie', serializeCookie(SESSION_COOKIE, '', { maxAge: 0, secure: SECURE_COOKIES }));
}

// Refresh tokens are single-use. If the page fires several requests right as
// the access token expires, share one refresh between them.
const refreshing = new Map();
function refreshOnce(rt) {
  if (!refreshing.has(rt)) {
    const p = refreshToken({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, refreshToken: rt });
    refreshing.set(rt, p);
    p.catch(() => {}).finally(() => setTimeout(() => refreshing.delete(rt), 60000));
  }
  return refreshing.get(rt);
}

async function getSession(req, res) {
  if (req.session !== undefined) return req.session;
  let s = sealer.unseal(parseCookies(req.headers.cookie)[SESSION_COOKIE]);
  if (s && s.e && s.e < Date.now() + 60000) {
    try {
      if (!s.r) throw new Error('no refresh token');
      const t = await refreshOnce(s.r);
      s = { ...s, t: t.accessToken, r: t.refreshToken || s.r, e: t.expiresAt };
      setSession(res, s);
    } catch (e) {
      // GitHub unreachable: keep the session and let the caller try again,
      // rather than signing the user out over a network blip.
      if (e && e.network) throw e;
      s = null;
      clearSession(res);
    }
  }
  req.session = s;
  return s;
}

/* ---------- auth routes ---------- */

app.get('/auth/login', (req, res) => {
  if (MODE !== 'github') return res.redirect('/');
  const state = crypto.randomBytes(16).toString('hex');
  res.append('Set-Cookie', serializeCookie(STATE_COOKIE, state, { maxAge: 600, secure: SECURE_COOKIES }));
  res.redirect(authorizeUrl({ clientId: CLIENT_ID, redirectUri: REDIRECT_URI, state }));
});

app.get('/auth/callback', h(async (req, res) => {
  if (MODE !== 'github') return res.redirect('/');
  const { code, state, error } = req.query;
  const expected = parseCookies(req.headers.cookie)[STATE_COOKIE];
  res.append('Set-Cookie', serializeCookie(STATE_COOKIE, '', { maxAge: 0, secure: SECURE_COOKIES }));
  if (error) return res.redirect('/');
  if (!code || !state || state !== expected) {
    return res.status(400).send(authErrorPage('The login link expired or was tampered with.'));
  }
  try {
    const t = await exchangeCode({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, code: String(code), redirectUri: REDIRECT_URI });
    const user = await request(t.accessToken, 'GET', '/user');
    if (ALLOWED_USERS.length && !ALLOWED_USERS.includes(String(user.login).toLowerCase())) {
      return res.status(403).send(authErrorPage('This board is private. @' + user.login + ' is not on the allowed list.'));
    }
    setSession(res, { login: user.login, a: user.avatar_url, t: t.accessToken, r: t.refreshToken, e: t.expiresAt });
    res.redirect('/');
  } catch (e) {
    console.error('Login failed:', e.message);
    res.status(400).send(authErrorPage('GitHub did not accept the login (' + e.message + ').'));
  }
}));

app.post('/auth/logout', (req, res) => {
  if (MODE === 'github') clearSession(res);
  res.redirect('/');
});

function authErrorPage(msg) {
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  return '<!doctype html><meta charset="utf-8"><title>Login failed</title>' +
    '<body style="background:#0d0b14;color:#eae6f5;font-family:system-ui;padding:40px">' +
    '<h1>Login failed</h1><p>' + esc(msg) + '</p><p><a style="color:#b388ff" href="/">Back to the board</a></p></body>';
}

/* ---------- API plumbing ---------- */

// /api/s/<owner>/<repo>/<route> runs the normal route against a shared project's repo.
// Only these (method, route) pairs make sense there; time, timer, snippets etc. stay private.
const SHARED_OK = [
  ['GET', /^\/(board|archive)$/],
  ['POST', /^\/(items|items\/batch|archive|archive\/restore)$/],
  ['PATCH', /^\/items\/[^/]+$/], ['DELETE', /^\/items\/[^/]+$/],
  ['POST', /^\/items\/[^/]+\/subtasks$/],
  ['PATCH', /^\/items\/[^/]+\/subtasks\/[^/]+$/], ['DELETE', /^\/items\/[^/]+\/subtasks\/[^/]+$/],
  ['PATCH', /^\/projects\/[^/]+$/],
  ['POST', /^\/projects\/[^/]+\/(stage|close|reopen)$/]
];
app.use((req, res, next) => {
  const m = /^\/api\/s\/([^/]+)\/([^/]+)(\/.*)$/.exec(req.path);
  if (!m) return next();
  const repo = m[1] + '/' + m[2];
  if (!SHARED_REPO_RE.test(repo)) return res.status(400).json({ error: 'Bad shared project.', code: 'shared' });
  if (!SHARED_OK.some(([method, re]) => method === req.method && re.test(m[3]))) {
    return res.status(400).json({ error: "That isn't available on a shared project." });
  }
  req.sharedRepo = repo;
  const q = req.url.indexOf('?');
  req.url = '/api' + m[3] + (q < 0 ? '' : req.url.slice(q));
  next();
});

// Mutating API calls must carry a custom header. Browsers won't send one
// cross-site without a CORS preflight (which we never approve), so this
// blocks CSRF on top of the SameSite=Lax cookie.
app.use('/api', (req, res, next) => {
  if (req.method !== 'GET' && req.get('X-Triage') !== '1') {
    return res.status(403).json({ error: 'Missing X-Triage header.' });
  }
  next();
});

app.get('/api/session', h(async (req, res) => {
  if (MODE === 'local') return res.json({ mode: 'local', signedIn: true, ready: true, storage: 'this computer' });
  const s = await getSession(req, res);
  if (!s) return res.json({ mode: 'github', signedIn: false });

  const out = {
    mode: 'github', signedIn: true,
    user: { login: s.login, avatar: s.a },
    repo: s.login + '/' + DATA_REPO,
    ready: false,
    newRepoUrl: 'https://github.com/new?name=' + encodeURIComponent(DATA_REPO) + '&visibility=private',
    installUrl: APP_SLUG ? 'https://github.com/apps/' + encodeURIComponent(APP_SLUG) + '/installations/new' : null
  };
  try {
    const r = await request(s.t, 'GET', '/repos/' + encodeURIComponent(s.login) + '/' + encodeURIComponent(DATA_REPO));
    out.ready = true;
    out.repoPrivate = !!r.private;
  } catch (e) {
    if (e.status === 401) { clearSession(res); return res.json({ mode: 'github', signedIn: false }); }
    if (e.status !== 404 && e.status !== 403) throw e;
  }
  res.json(out);
}));

// Attach the right storage backend for this request.
const localShared = new Map(); // repo -> local store, for local mode
async function ownStore(req, res) {
  if (app.locals.storeOverride) return app.locals.storeOverride; // tests only
  if (MODE === 'local') return localStore;
  const s = await getSession(req, res);
  if (!s) throw new HttpError(401, 'Sign in with GitHub to continue.', 'auth');
  return createGithubStore({ token: s.t, owner: s.login, repo: DATA_REPO, seed: SEED });
}
const withStore = h(async (req, res, next) => {
  req.store = await ownStore(req, res);
  if (!req.sharedRepo) return next();
  // Trust boundary: only repos listed on the user's own board.
  if (!isSharedMember(await req.store.getBoard(), req.sharedRepo)) {
    throw new HttpError(404, "That shared project isn't on your board.", 'shared');
  }
  req.ownStore = req.store;
  const repo = req.sharedRepo;
  const [owner, name] = repo.split('/');
  if (typeof app.locals.sharedStoreFactory === 'function') req.store = app.locals.sharedStoreFactory(repo); // tests only
  else if (MODE === 'local') {
    if (!localShared.has(repo.toLowerCase())) {
      localShared.set(repo.toLowerCase(), createLocalStore({ dataDir: path.join(DATA_DIR, 'shared', owner, name), shared: true }));
    }
    req.store = localShared.get(repo.toLowerCase());
  } else {
    const s = await getSession(req, res);
    req.store = createGithubStore({ token: s.t, owner, repo: name, shared: true, by: s.login });
  }
  next();
});
app.use('/api', withStore);

/* ---------- board API ---------- */

app.get('/api/board', h(async (req, res) => {
  res.json(await req.store.getBoard());
}));

app.post('/api/projects', h(async (req, res) => {
  const name = oneLine(req.body && req.body.name, 80);
  if (!name) throw new HttpError(400, 'Project name required.');
  // Already there (e.g. this is a retry of an add that went through): leave it.
  // The browser stops people adding a duplicate on purpose.
  const board = await req.store.mutateBoard(b => {
    if (b.projects.some(p => p.toLowerCase() === name.toLowerCase())) return b;
    b.projects.push(name);
    const color = cleanProjectColor(req.body && req.body.color);
    if (color) b.projectColors[name] = color;
    return b;
  }, 'Add project: ' + name);
  res.json(board);
}));

// Set a project's accent colour. '' (or any unknown value) resets it to the default.
app.patch('/api/projects/:name', h(async (req, res) => {
  const name = req.params.name;
  const color = cleanProjectColor(req.body && req.body.color);
  const board = await req.store.mutateBoard(b => {
    if (!b.projects.includes(name)) throw new HttpError(404, 'That project no longer exists.');
    if (color) b.projectColors[name] = color;
    else delete b.projectColors[name];
    return b;
  }, 'Update project colour: ' + name + ' (' + (color || 'default') + ')');
  res.json(board);
}));

// The In-house project stays: it can't be removed, closed or moved through stages.
function notInHouse(name) {
  if (name === IN_HOUSE) throw new HttpError(400, IN_HOUSE + ' is built in and can’t be removed, closed or staged.');
}

app.delete('/api/projects/:name', h(async (req, res) => {
  const name = req.params.name;
  notInHouse(name);
  // Items keep their project label even if the project is removed from the
  // list, so nothing is silently lost.
  const board = await req.store.mutateBoard(b => {
    b.projects = b.projects.filter(p => p !== name);
    delete b.projectColors[name];
    delete b.projectStages[name];
    return b;
  }, 'Remove project: ' + name);
  res.json(board);
}));

// Trust boundary: on a shared board an item may only name one of that board's projects
// (so nothing creates In-house or a new project there by the back door).
function sharedProjectOnly(req, b, project) {
  if (req.sharedRepo && !b.projects.includes(project)) throw new HttpError(400, 'That project isn’t on this shared board.');
}

app.post('/api/items', h(async (req, res) => {
  const body = req.body || {};
  if (!oneLine(body.title, 200)) throw new HttpError(400, 'Title required.');
  const item = sanitizeItem(body, null);
  // Adding the same id twice (a retried add) keeps the one already saved.
  const saved = await req.store.mutateBoard(b => {
    sharedProjectOnly(req, b, item.project);
    const existing = b.items.find(i => i.id === item.id);
    if (existing) return existing;
    // New items start in their project's current stage.
    if (item.project && item.project !== IN_HOUSE && !item.stage) item.stage = projectStage(b, item.project);
    b.items.push(item);
    return item;
  }, 'Add item: ' + item.title);
  res.json(saved);
}));

// Quick add: many items (with steps) in one commit. Ids come from the browser,
// so a retried batch skips the items already saved.
app.post('/api/items/batch', h(async (req, res) => {
  const list = req.body && req.body.items;
  if (!Array.isArray(list) || !list.length || list.length > 100) throw new HttpError(400, 'Add between 1 and 100 items.');
  const items = list.map(raw => {
    const it = sanitizeItem(raw && typeof raw === 'object' ? raw : {}, null);
    if (!it.title || !raw || raw.id !== it.id) throw new HttpError(400, 'Every item needs a title and an id.');
    return it;
  });
  const added = await req.store.mutateBoard(b => {
    const fresh = [];
    items.forEach(it => sharedProjectOnly(req, b, it.project));
    items.forEach(it => {
      if (b.items.some(x => x.id === it.id)) return;
      if (it.project && it.project !== IN_HOUSE && !it.stage) it.stage = projectStage(b, it.project);
      b.items.push(it);
      fresh.push(it);
    });
    return fresh;
  }, fresh => {
    if (fresh.length === 1) return 'Add item: ' + fresh[0].title;
    const msg = 'Add ' + fresh.length + ' items: ' + fresh.map(i => i.title).join(', ');
    return msg.length > 72 ? msg.slice(0, 71).trimEnd() + '…' : msg;
  });
  res.json({ ok: true, added: added.length });
}));

app.patch('/api/items/:id', h(async (req, res) => {
  const item = await req.store.mutateBoard(b => {
    const idx = b.items.findIndex(i => i.id === req.params.id);
    if (idx < 0) throw new HttpError(404, 'Item not found.');
    b.items[idx] = sanitizeItem(req.body || {}, b.items[idx]);
    if (req.body && 'project' in req.body) sharedProjectOnly(req, b, b.items[idx].project);
    return b.items[idx];
  }, it => (req.query.undo === '1' ? 'Undo change: ' : 'Update item: ') + it.title);
  res.json(item);
}));

/* ---------- checklist steps ---------- */

function stepId(req) {
  const sid = String(req.params.sid || '');
  if (!SUBTASK_ID_RE.test(sid)) throw new HttpError(400, 'Bad step id.');
  return sid;
}

// A retried add (same step id) returns the item unchanged.
app.post('/api/items/:id/subtasks', h(async (req, res) => {
  const body = req.body || {};
  const step = sanitizeSubtask(body, null);
  if (!step.text) throw new HttpError(400, 'Step text required.');
  let title = '';
  const item = await req.store.mutateBoard(b => {
    const it = b.items.find(i => i.id === req.params.id);
    if (!it) throw new HttpError(404, 'Item not found.');
    title = it.title;
    if (!Array.isArray(it.subtasks)) it.subtasks = [];
    if (it.subtasks.some(s => s.id === step.id)) return it;
    if (it.subtasks.length >= MAX_SUBTASKS) throw new HttpError(400, 'This item already has ' + MAX_SUBTASKS + ' steps.');
    it.subtasks.push(step);
    return it;
  }, () => 'Add step: ' + step.text + ' (' + title + ')');
  res.json(item);
}));

app.patch('/api/items/:id/subtasks/:sid', h(async (req, res) => {
  const sid = stepId(req);
  const body = req.body || {};
  let verb = 'Edit step: ', label = '', title = '';
  const item = await req.store.mutateBoard(b => {
    const it = b.items.find(i => i.id === req.params.id);
    if (!it) throw new HttpError(404, 'Item not found.');
    const idx = (it.subtasks || []).findIndex(s => s.id === sid);
    if (idx < 0) throw new HttpError(404, 'Step not found.');
    const next = sanitizeSubtask({ text: body.text, done: body.done }, it.subtasks[idx]);
    // Only apply the fields that were sent.
    const cur = it.subtasks[idx];
    if (!('text' in body)) next.text = cur.text;
    if (!('done' in body)) next.done = cur.done;
    if (!next.text) throw new HttpError(400, 'Step text required.');
    if (next.done !== cur.done) verb = next.done ? 'Tick step: ' : 'Untick step: ';
    it.subtasks[idx] = next;
    label = next.text;
    title = it.title;
    return it;
  }, () => verb + label + ' (' + title + ')');
  res.json(item);
}));

// Already gone (item or step) counts as done, so a retried delete doesn't fail.
app.delete('/api/items/:id/subtasks/:sid', h(async (req, res) => {
  const sid = stepId(req);
  let label = '', title = '';
  await req.store.mutateBoard(b => {
    const it = b.items.find(i => i.id === req.params.id);
    if (!it || !Array.isArray(it.subtasks)) return;
    const step = it.subtasks.find(s => s.id === sid);
    if (!step) return;
    label = step.text;
    title = it.title;
    it.subtasks = it.subtasks.filter(s => s.id !== sid);
    if (!it.subtasks.length) delete it.subtasks;
  }, () => 'Remove step: ' + label + ' (' + title + ')');
  res.json({ ok: true });
}));

/* ---------- time tracking ---------- */

// Time entries live on the item (item.time). The one running timer lives on the
// board (board.timer). Ids come from the browser, so every route below can be
// retried: an entry that already exists is left alone.

function timeEntryId(v) {
  const id = String(v || '');
  if (!TIME_ID_RE.test(id)) throw new HttpError(400, 'Bad time entry id.');
  return id;
}

const BAD_TIME = 'Enter a time between 1 minute and 24 hours, and a valid date.';

function hasEntry(b, id) {
  return b.items.some(i => Array.isArray(i.time) && i.time.some(e => e.id === id)) ||
    Object.keys(b.sharedTime || {}).some(k => b.sharedTime[k].some(e => e.id === id));
}

// Time on a shared item is my own private data: it lives in my board's sharedTime[itemId],
// never in the shared repo. The browser says so with `shared` (owner/repo) and sends the
// item's title (the server doesn't read the shared repo) for the commit message only.
function sharedFlag(b, v) {
  if (v == null || v === '') return '';
  if (typeof v !== 'string' || !SHARED_REPO_RE.test(v)) throw new HttpError(400, 'Bad shared project.', 'shared');
  if (!isSharedMember(b, v)) throw new HttpError(404, "That shared project isn't on your board.", 'shared');
  return v;
}
// The thing that holds an item's time: the own item, or a stand-in for a shared one (see putTime).
function timeItem(b, id, repo, title) {
  if (!repo) {
    const it = b.items.find(i => i.id === id);
    if (!it) throw new HttpError(404, 'Item not found.');
    return it;
  }
  if (!ITEM_ID_RE.test(String(id))) throw new HttpError(400, 'Bad item id.');
  return { id, title: oneLine(title, 200) || 'shared item', time: (b.sharedTime || {})[id] };
}
// Write a shared stand-in's entries back; an empty list removes the key.
// sharedTime is never pruned when a shared item is deleted: archived copies and undo reuse the same id.
function putTime(b, it, repo) {
  if (!repo) return;
  if (!b.sharedTime) b.sharedTime = {};
  if (it.time && it.time.length) b.sharedTime[it.id] = it.time; else delete b.sharedTime[it.id];
}

// Add an entry unless one with that id is already there.
function addTimeEntry(it, entry) {
  if (!Array.isArray(it.time)) it.time = [];
  if (it.time.some(e => e.id === entry.id)) return;
  if (it.time.length >= MAX_TIME_ENTRIES) throw new HttpError(400, 'This item already has ' + MAX_TIME_ENTRIES + ' time entries.');
  if (!entry.cat) entry.cat = lastCat(it); // no category sent (e.g. a stopped timer): the item's last one
  it.time.push(entry);
}

// Turn the running timer into an entry on its item and clear it. mins/day are what
// the browser measured; without them they are measured here, up to `until`.
function logTimer(b, mins, day, note, until, title) {
  const t = b.timer;
  delete b.timer;
  const it = t.shared ? timeItem(b, t.item, t.shared, title) : b.items.find(i => i.id === t.item);
  if (!it) return null;
  if (!mins || !day) {
    const ms = Math.max(0, Date.parse(until) - Date.parse(t.start));
    mins = Math.min(MAX_ENTRY_MINS, Math.max(1, Math.ceil(ms / 60000)));
    day = t.start.slice(0, 10);
  }
  const entry = sanitizeTimeEntry({ id: t.id, day, mins, note, start: t.start }, null);
  if (!entry) throw new HttpError(400, BAD_TIME);
  addTimeEntry(it, entry);
  putTime(b, it, t.shared);
  return { title: it.title, mins: entry.mins };
}

// Start a timer (one at a time). With `stop` ({ mins, day }), a timer already
// running is logged on its own item first, in the same commit.
app.post('/api/timer/start', h(async (req, res) => {
  const body = req.body || {};
  const id = timeEntryId(body.id);
  const start = cleanIso(body.start);
  if (typeof body.item !== 'string' || !body.item || !start) throw new HttpError(400, 'An item and a start time are required.');
  const stop = body.stop && typeof body.stop === 'object' ? body.stop : {};
  await req.store.mutateBoard(b => {
    const repo = sharedFlag(b, body.shared);
    const it = timeItem(b, body.item, repo, body.title);
    // Already running, or already stopped and logged (a retry): nothing to do.
    if ((b.timer && b.timer.id === id) || hasEntry(b, id)) return { title: it.title, stopped: null };
    const stopped = b.timer
      ? logTimer(b, Number.isInteger(stop.mins) ? stop.mins : 0, typeof stop.day === 'string' ? stop.day : '', '', start, stop.title)
      : null;
    b.timer = { item: it.id, start, id };
    if (repo) b.timer.shared = repo;
    return { title: it.title, stopped };
  }, r => 'Start timer: ' + r.title + (r.stopped ? ' (stopped ' + fmtMins(r.stopped.mins) + ' on ' + r.stopped.title + ')' : ''));
  res.json({ ok: true });
}));

// Stop the timer and log it. A retry (timer gone, entry already there) succeeds.
app.post('/api/timer/stop', h(async (req, res) => {
  const body = req.body || {};
  const id = timeEntryId(body.id);
  const check = sanitizeTimeEntry({ id, day: body.day, mins: body.mins, note: body.note }, null);
  if (!check) throw new HttpError(400, BAD_TIME);
  await req.store.mutateBoard(b => {
    if (b.timer && b.timer.id === id) return logTimer(b, check.mins, check.day, check.note, '', body.title);
    if (hasEntry(b, id)) return null;
    throw new HttpError(404, 'That timer is no longer running.');
  }, r => r ? 'Log ' + fmtMins(r.mins) + ': ' + r.title : 'Stop timer');
  res.json({ ok: true });
}));

// Throw the running timer away without logging it. Already gone counts as done.
app.post('/api/timer/cancel', h(async (req, res) => {
  const id = timeEntryId(req.body && req.body.id);
  await req.store.mutateBoard(b => {
    if (!b.timer || b.timer.id !== id) return null;
    const it = b.timer.shared ? timeItem(b, b.timer.item, b.timer.shared, (req.body || {}).title) : b.items.find(i => i.id === b.timer.item);
    delete b.timer;
    return it ? it.title : '';
  }, title => 'Discard timer' + (title ? ': ' + title : ''));
  res.json({ ok: true });
}));

// A manual entry. A retried add (same entry id) returns the item unchanged.
app.post('/api/items/:id/time', h(async (req, res) => {
  const body = req.body || {};
  timeEntryId(body.id);
  const entry = sanitizeTimeEntry(body, null);
  if (!entry) throw new HttpError(400, BAD_TIME);
  const item = await req.store.mutateBoard(b => {
    const repo = sharedFlag(b, req.query.shared);
    const it = timeItem(b, req.params.id, repo, req.query.title);
    addTimeEntry(it, entry);
    putTime(b, it, repo);
    return it;
  }, it => 'Log ' + fmtMins(entry.mins) + ': ' + it.title);
  res.json(item);
}));

app.patch('/api/items/:id/time/:tid', h(async (req, res) => {
  const tid = timeEntryId(req.params.tid);
  const body = req.body || {};
  const item = await req.store.mutateBoard(b => {
    const repo = sharedFlag(b, req.query.shared);
    const it = timeItem(b, req.params.id, repo, req.query.title);
    const idx = (it.time || []).findIndex(e => e.id === tid);
    if (idx < 0) throw new HttpError(404, 'Time entry not found.');
    // Only the fields that were sent change.
    const patch = {};
    ['day', 'mins', 'note', 'cat'].forEach(k => { if (k in body) patch[k] = body[k]; });
    const next = sanitizeTimeEntry(patch, it.time[idx]);
    if (!next) throw new HttpError(400, BAD_TIME);
    it.time[idx] = next;
    putTime(b, it, repo);
    return it;
  }, it => 'Edit time: ' + it.title);
  res.json(item);
}));

// Already gone (item or entry) counts as done, so a retried delete doesn't fail.
app.delete('/api/items/:id/time/:tid', h(async (req, res) => {
  const tid = timeEntryId(req.params.tid);
  let title = '';
  await req.store.mutateBoard(b => {
    const repo = sharedFlag(b, req.query.shared);
    const it = repo ? timeItem(b, req.params.id, repo, req.query.title) : b.items.find(i => i.id === req.params.id);
    if (!it || !Array.isArray(it.time) || !it.time.some(e => e.id === tid)) return;
    title = it.title;
    it.time = it.time.filter(e => e.id !== tid);
    if (!it.time.length) delete it.time;
    putTime(b, it, repo);
  }, () => 'Remove time: ' + title);
  res.json({ ok: true });
}));

// A project's day total ticked as logged in the company system (Timesheet hearts). mins 0/empty unticks.
app.put('/api/co-ticks/:day', h(async (req, res) => {
  const day = req.params.day;
  const body = req.body || {};
  const project = typeof body.project === 'string' ? body.project.trim() : '';
  const mins = body.mins == null || body.mins === '' ? 0 : body.mins;
  if (!validDay(day) || !project || project.length > 200 || !Number.isInteger(mins) || mins < 0 || mins > MAX_ENTRY_MINS) throw new HttpError(400, 'Give a valid date, a project, and a time up to 24 hours.');
  await req.store.mutateBoard(b => {
    if (!b.coTicks || typeof b.coTicks !== 'object') b.coTicks = {};
    const d = b.coTicks[day] || {};
    if (mins) d[project] = mins; else delete d[project];
    if (Object.keys(d).length) b.coTicks[day] = d; else delete b.coTicks[day];
  }, () => 'Company system ' + day + ' ' + project + ': ' + (mins ? fmtMins(mins) : 'unticked'));
  res.json({ ok: true });
}));

/* ---------- In-house: a new year ---------- */

// The archived copy of an In-house item's old year gets an id made from the item's,
// so a retry finds the copy it already wrote instead of making a second one.
function yearCopyId(id, yr) {
  const [, a, b] = id.split('-');
  return 'i-' + a.slice(0, 11) + 'y' + yr + '-' + b;
}

// Start a year on the In-house items: each item's time from before 1 January moves
// to the Archive as a done copy, "<title> (<last year>)", so old Timesheet weeks
// still show it, and the item carries on with an empty log. Archive copy first,
// like the other moves.
app.post('/api/inhouse/new-year', h(async (req, res) => {
  const year = req.body && req.body.year;
  if (!Number.isInteger(year) || year < 2000 || year > 9999) throw new HttpError(400, 'Send the year to start.');
  const cut = year + '-01-01', now = new Date().toISOString();
  const board = await req.store.getBoard();
  const copies = [];
  board.items.forEach(it => {
    const old = it.project === IN_HOUSE ? (it.time || []).filter(e => e.day < cut) : [];
    if (!old.length) return;
    copies.push({ ...it, id: yearCopyId(it.id, year - 1), title: oneLine(it.title + ' (' + (year - 1) + ')', 200),
      status: 'done', doneAt: now, time: old, archivedAt: now });
  });
  if (!copies.length) return res.json({ ok: true, moved: 0 });
  const message = 'Start ' + year + ': archive ' + (year - 1) + ' time on ' + copies.length + ' In-house item' + (copies.length === 1 ? '' : 's');
  await req.store.mutateArchive(a => {
    copies.forEach(c => { if (!a.items.some(x => x.id === c.id)) a.items.push(c); });
  }, message);
  await req.store.mutateBoard(b => {
    b.items.forEach(it => {
      if (it.project !== IN_HOUSE || !it.time) return;
      it.time = it.time.filter(e => e.day >= cut);
      if (!it.time.length) delete it.time;
    });
  }, message);
  res.json({ ok: true, moved: copies.length });
}));

/* ---------- linked snippets ---------- */

function linkSnippetId(v) {
  const sid = String(v || '');
  if (!SNIPPET_ID_RE.test(sid)) throw new HttpError(400, 'Bad snippet id.');
  return sid;
}

// Already linked (a retry) returns the item unchanged.
app.post('/api/items/:id/snippets', h(async (req, res) => {
  const sid = linkSnippetId(req.body && req.body.snippetId);
  const found = await req.store.getSnippet(sid);
  let title = '';
  // Check the item first so an unknown item is reported as such.
  const board = await req.store.getBoard();
  if (!board.items.some(i => i.id === req.params.id)) throw new HttpError(404, 'Item not found.');
  if (!found) throw new HttpError(404, 'Snippet not found.');
  const item = await req.store.mutateBoard(b => {
    const it = b.items.find(i => i.id === req.params.id);
    if (!it) throw new HttpError(404, 'Item not found.');
    title = it.title;
    if (!Array.isArray(it.snippets)) it.snippets = [];
    if (it.snippets.includes(sid)) return it;
    if (it.snippets.length >= MAX_SNIPPET_LINKS) throw new HttpError(400, 'This item already has ' + MAX_SNIPPET_LINKS + ' linked snippets.');
    it.snippets.push(sid);
    return it;
  }, () => 'Link snippet: ' + found.snippet.title + ' → ' + title);
  res.json(item);
}));

// Already gone (item or link) counts as done. The snippet itself may be gone too.
app.delete('/api/items/:id/snippets/:sid', h(async (req, res) => {
  const sid = linkSnippetId(req.params.sid);
  let title = '';
  const board = await req.store.getBoard();
  const has = board.items.find(i => i.id === req.params.id);
  if (has && Array.isArray(has.snippets) && has.snippets.includes(sid)) {
    const found = await req.store.getSnippet(sid);
    const label = found ? found.snippet.title : sid;
    await req.store.mutateBoard(b => {
      const it = b.items.find(i => i.id === req.params.id);
      if (!it || !Array.isArray(it.snippets) || !it.snippets.includes(sid)) return;
      title = it.title;
      it.snippets = it.snippets.filter(x => x !== sid);
      if (!it.snippets.length) delete it.snippets;
    }, () => 'Unlink snippet: ' + label + ' → ' + title);
  }
  res.json({ ok: true });
}));

// Already gone counts as done, so a retried delete doesn't fail.
app.delete('/api/items/:id', h(async (req, res) => {
  await req.store.mutateBoard(b => {
    b.items = b.items.filter(i => i.id !== req.params.id);
    if (b.timer && b.timer.item === req.params.id) delete b.timer; // no timer on an item that's gone
  }, 'Delete item');
  res.json({ ok: true });
}));

/* ---------- archive ---------- */

// Moving items between board.json and archive.json is two writes. The archive
// copy is always written first, so a failure in between leaves a duplicate that
// a retry cleans up, never a lost item.

function itemIds(req) {
  const ids = req.body && req.body.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > 1000 ||
      !ids.every(i => typeof i === 'string' && ITEM_ID_RE.test(i))) {
    throw new HttpError(400, 'Send between 1 and 1000 item ids.');
  }
  return Array.from(new Set(ids));
}

const moveMessage = (verb, items) =>
  items.length === 1 ? verb + ' item: ' + items[0].title : verb + ' ' + items.length + ' items';

// boardExtra: optional change to make in the same board write as the removal.
async function archiveItems(store, items, message, closing, boardExtra) {
  const now = new Date().toISOString();
  await store.mutateArchive(a => {
    items.forEach(it => {
      if (!a.items.some(x => x.id === it.id)) a.items.push({ ...it, archivedAt: now });
    });
    if (closing) {
      const rec = { name: closing.name, color: closing.color, closedAt: now };
      if (closing.stage) rec.stage = closing.stage;
      const i = a.projects.findIndex(p => p.name === closing.name);
      if (i < 0) a.projects.push(rec); else a.projects[i] = rec;
    }
  }, message);
  const gone = new Set(items.map(i => i.id));
  await store.mutateBoard(b => {
    b.items = b.items.filter(i => !gone.has(i.id));
    if (b.timer && gone.has(b.timer.item)) delete b.timer; // nor on items that left the board
    if (closing) {
      b.projects = b.projects.filter(p => p !== closing.name);
      delete b.projectColors[closing.name];
      delete b.projectStages[closing.name];
    }
    if (boardExtra) boardExtra(b);
  }, message);
}

// reopen: a project to put back on the board even when it has no items.
async function restoreItems(store, archive, items, message, reopen) {
  const recOf = name => archive.projects.find(p => p.name === name);
  const colorOf = name => {
    const rec = recOf(name);
    return rec ? cleanProjectColor(rec.color) : '';
  };
  const board = await store.mutateBoard(b => {
    items.forEach(src => {
      if (b.items.some(i => i.id === src.id)) return;
      const it = { ...src };
      delete it.archivedAt;
      b.items.push(it);
    });
    const names = items.map(i => i.project);
    if (reopen) names.push(reopen);
    names.forEach(name => {
      if (!name || b.projects.includes(name)) return;
      b.projects.push(name);
      const c = colorOf(name);
      if (c) b.projectColors[name] = c;
      const rec = recOf(name);
      if (rec && rec.stage && rec.stage !== STAGE_KEYS[0]) b.projectStages[name] = rec.stage;
    });
    return b;
  }, message);
  const gone = new Set(items.map(i => i.id));
  await store.mutateArchive(a => {
    a.items = a.items.filter(i => !gone.has(i.id));
    a.projects = a.projects.filter(p => !board.projects.includes(p.name));
  }, message);
}

app.get('/api/archive', h(async (req, res) => {
  res.json(await req.store.getArchive());
}));

app.post('/api/archive', h(async (req, res) => {
  const want = new Set(itemIds(req));
  const board = await req.store.getBoard();
  const items = board.items.filter(i => want.has(i.id));
  // Not on the board any more: a retry that finds them already moved.
  if (items.length) await archiveItems(req.store, items, moveMessage('Archive', items));
  res.json({ ok: true });
}));

app.post('/api/archive/restore', h(async (req, res) => {
  const want = new Set(itemIds(req));
  const archive = await req.store.getArchive();
  const items = archive.items.filter(i => want.has(i.id));
  if (items.length) await restoreItems(req.store, archive, items, moveMessage('Restore', items));
  res.json({ ok: true });
}));

app.post('/api/projects/:name/close', h(async (req, res) => {
  const name = req.params.name;
  notInHouse(name);
  const board = await req.store.getBoard();
  if (!board.projects.includes(name)) {
    // Already closed (a retry): nothing to do.
    const archive = await req.store.getArchive();
    if (archive.projects.some(p => p.name === name)) return res.json({ ok: true });
    throw new HttpError(404, 'That project no longer exists.');
  }
  const items = board.items.filter(i => i.project === name);
  await archiveItems(req.store, items, 'Close project: ' + name, { name, color: board.projectColors[name] || '', stage: projectStage(board, name) });
  res.json({ ok: true });
}));

// Move a project to another stage. Forward also archives the project's done
// items from earlier stages; either way, items without a stage of their own are
// stamped with the old one so they don't jump along with the project.
app.post('/api/projects/:name/stage', h(async (req, res) => {
  const name = req.params.name;
  const stage = req.body && req.body.stage;
  if (!STAGE_KEYS.includes(stage)) throw new HttpError(400, 'Unknown stage.');
  notInHouse(name);
  const board = await req.store.getBoard();
  if (!board.projects.includes(name)) throw new HttpError(404, 'That project no longer exists.');
  const from = STAGE_KEYS.indexOf(projectStage(board, name));
  const to = STAGE_KEYS.indexOf(stage);
  if (to === from) return res.json({ ok: true });
  const label = STAGES[to].name;
  const change = b => {
    const old = projectStage(b, name);
    b.items.forEach(i => { if (i.project === name && !i.stage) i.stage = old; });
    if (stage === STAGE_KEYS[0]) delete b.projectStages[name];
    else b.projectStages[name] = stage;
  };
  if (to < from) {
    await req.store.mutateBoard(change, 'Move ' + name + ' back to ' + label);
  } else {
    const items = board.items.filter(i => i.project === name && i.status === 'done' &&
      STAGE_KEYS.indexOf(effectiveStage(board, i)) < to)
      .map(i => ({ ...i, stage: effectiveStage(board, i) }));
    await archiveItems(req.store, items, 'Move ' + name + ' to ' + label, null, change);
  }
  res.json({ ok: true });
}));

app.post('/api/projects/:name/reopen', h(async (req, res) => {
  const name = req.params.name;
  const archive = await req.store.getArchive();
  const closed = archive.projects.some(p => p.name === name);
  const items = archive.items.filter(i => i.project === name);
  if (!closed && !items.length) {
    // Already reopened (a retry) or never closed.
    const board = await req.store.getBoard();
    if (board.projects.includes(name)) return res.json({ ok: true });
    throw new HttpError(404, 'That project is not in the archive.');
  }
  await restoreItems(req.store, archive, items, 'Reopen project: ' + name, name);
  res.json({ ok: true });
}));

/* ---------- snippets API ---------- */

function snippetId(req) {
  const id = String(req.params.id || '');
  if (!SNIPPET_ID_RE.test(id)) throw new HttpError(400, 'Bad snippet id.');
  return id;
}

app.get('/api/snippets', h(async (req, res) => {
  const list = await req.store.listSnippets();
  list.sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
  res.json(list);
}));

app.post('/api/snippets', h(async (req, res) => {
  const body = req.body || {};
  if (!oneLine(body.title, 120)) throw new HttpError(400, 'Title required.');
  const s = sanitizeSnippet(body, null);
  // A retried add whose first attempt went through: keep what's saved.
  const existing = await req.store.getSnippet(s.id);
  if (existing) return res.json(existing.snippet);
  await req.store.putSnippet(s, null, 'Add snippet: ' + s.title);
  res.json(s);
}));

app.patch('/api/snippets/:id', h(async (req, res) => {
  const id = snippetId(req);
  const found = await req.store.getSnippet(id);
  if (!found) throw new HttpError(404, 'Snippet not found.');
  const s = sanitizeSnippet(req.body || {}, found.snippet);
  s.id = id;
  if (!s.title) throw new HttpError(400, 'Title required.');
  await req.store.putSnippet(s, found.version, 'Update snippet: ' + s.title);
  res.json(s);
}));

app.delete('/api/snippets/:id', h(async (req, res) => {
  const id = snippetId(req);
  // Already gone counts as done, so a retried delete doesn't fail.
  await req.store.deleteSnippet(id, 'Delete snippet: ' + id);
  res.json({ ok: true });
}));

/* ---------- errors ---------- */

app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.message, code: err.code });
  }
  if (err instanceof GitHubError) {
    // Already logged (one line) where the retries ran out.
    if (err.network) return res.status(503).json({ error: err.message, code: 'network' });
    if (err.status === 401) {
      if (MODE === 'github') clearSession(res);
      return res.status(401).json({ error: 'Your GitHub session expired. Sign in again.', code: 'auth' });
    }
    if (req.sharedRepo && (err.status === 403 || err.status === 404)) {
      return res.status(403).json({ error: "You can't reach the shared project right now (it may have been unshared).", code: 'shared' });
    }
    if (err.status === 403 || err.status === 404) {
      return res.status(409).json({
        error: 'Can\'t write to your ' + DATA_REPO + ' repo. Check it exists and the app is installed on it.',
        code: 'setup'
      });
    }
    if (err.status === 409) return res.status(409).json({ error: err.message });
    console.error('GitHub error:', err.status, err.message);
    return res.status(502).json({ error: 'GitHub error: ' + err.message });
  }
  if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON.' });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong on the server.' });
});

/* ---------- boot ---------- */

// Only listen when run directly, so tests can require the app.
if (require.main === module) {
  app.listen(PORT, () => {
    console.log('');
    console.log('  Triage Board is running.');
    console.log('  Open     ->  ' + BASE_URL);
    if (MODE === 'local') {
      console.log('  Storage  ->  local files in ' + DATA_DIR);
      console.log('               (set GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET to store in GitHub instead)');
    } else {
      console.log('  Storage  ->  GitHub: each user\'s private "' + DATA_REPO + '" repo');
      console.log('  Callback ->  ' + REDIRECT_URI + '   (must match your GitHub App settings)');
    }
    console.log('');
    console.log('  Press Ctrl+C here to stop the server.');
    console.log('');
  });
}

module.exports = app;
