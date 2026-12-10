/**
 * In-memory fake of the parts of GitHub's API the GitHub store uses: the
 * contents API (GET/PUT/DELETE a file) and the GraphQL snippet listing.
 * It replaces global fetch for api.github.com only; every other URL (e.g. a
 * test server on localhost) goes to the real fetch. Never touches the network.
 *
 *   const gh = createFakeGithub();   gh.install();   ...   gh.uninstall();
 *   gh.files    { 'board.json': '<text>', ... } of the default repo me/data (docs/<id>/<name>: a Buffer)
 *   gh.log      one 'path | commit message' entry per commit to me/data, in order
 *   gh.store()  a real lib/store-github.js store talking to this fake
 *   gh.store(seed, { owner, repo, shared, by })   same, for another repo
 *   gh.repo('owner/repo')   { files, log } of any repo (made on first use)
 *
 * Sharing: the caller is the token 'tok-<login>' (any other token is 'me').
 *   gh.meta     'owner/repo' -> { description, collaborators: [] } of repos created through
 *               POST /user/repos (or set up by a test); GET /repos/o/r is 404 without one,
 *               and for anyone who is not the owner or a collaborator
 *   gh.invites  [{ id, repo, from, to }] pending collaborator invitations
 *   gh.refuseAccept(true)   accepting an invitation answers 403
 *   gh.failNext(method, part, status)   the next such request that has `part` in its path fails
 *
 * GitHub App (units): gh.appKey = '<public key PEM>' makes GET /repos/o/r/installation and
 * POST /app/installations/1/access_tokens require a JWT signed by it (401 otherwise); the token
 * handed out is 'ghs-<n>' and gh.appLog lists 'installation' / 'token' per call. gh.lastAuth is the
 * Authorization header of the last request.
 */

const crypto = require('crypto');
const path = require('path');
const { createGithubStore } = require(path.join(__dirname, '..', '..', 'lib', 'store-github.js'));

const sha = t => crypto.createHash('sha1').update(t).digest('hex');
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json' } });

function socketDrop() {
  const e = new TypeError('fetch failed');
  e.cause = Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' });
  return e;
}

function createFakeGithub() {
  const repos = { 'me/data': { files: {}, log: [] } };
  const repo = key => repos[key] || (repos[key] = { files: {}, log: [] });
  const { files, log } = repos['me/data'];
  let realFetch = null;
  let failWrite = null;     // { path, status }: reject the next write to path
  let dropReply = null;     // path (or true for any): next write lands, but its reply is lost
  const meta = {};
  const invites = [];
  let nextInvite = 1;
  let refuseAccept = false;
  let failReq = null;       // { method, part, status }
  let networkErrors = 0;    // the next N requests fail like a dropped socket
  const appLog = [];
  const state = { appKey: null, lastAuth: '' };

  async function fake(url, opt = {}) {
    const u = new URL(url);
    if (u.host !== 'api.github.com') return realFetch(url, opt);
    if (networkErrors > 0) { networkErrors--; throw socketDrop(); }
    const method = opt.method || 'GET';
    state.lastAuth = (opt.headers || {}).Authorization || '';
    const appRes = appApi(method, u);
    if (appRes) return appRes;
    if (failReq && failReq.method === method && u.pathname.includes(failReq.part)) {
      const status = failReq.status;
      failReq = null;
      return json({ message: 'boom' }, status);
    }
    const sharing = sharingApi(method, u, opt);
    if (sharing) return sharing;

    if (u.pathname === '/graphql') {
      const v = JSON.parse(opt.body).variables;
      const files = repo(v.owner + '/' + v.name).files;
      const entries = Object.keys(files)
        .filter(p => /^snippets\/[^/]+$/.test(p))
        .map(p => ({ name: p.slice('snippets/'.length), type: 'blob', object: { text: files[p] } }));
      return json({ data: { repository: { object: entries.length ? { entries } : null } } });
    }

    const p = decodeURIComponent(u.pathname.split('/contents/')[1] || '');
    const rm = /^\/repos\/([^/]+)\/([^/]+)\//.exec(u.pathname);
    const { files, log } = repo(rm ? decodeURIComponent(rm[1]) + '/' + decodeURIComponent(rm[2]) : 'me/data');
    const cur = files[p];
    if (method === 'GET') {
      if (cur === undefined) return json({ message: 'Not Found' }, 404);
      // The raw media type answers with the bytes (document files; their entries in files are Buffers).
      if (/raw/.test((opt.headers || {}).Accept || '')) return new Response(Buffer.from(cur), { status: 200 });
      return json({ content: Buffer.from(cur).toString('base64'), sha: sha(cur) });
    }
    const body = JSON.parse(opt.body);
    if (failWrite && failWrite.path === p) {
      const status = failWrite.status;
      failWrite = null;
      return json({ message: 'boom' }, status);
    }
    if (method === 'PUT') {
      if (cur !== undefined && body.sha !== sha(cur)) return json({ message: 'is at ' + sha(cur) + ' but expected ' + body.sha }, 409);
      if (cur === undefined && body.sha) return json({ message: 'sha mismatch' }, 409);
      if (cur !== undefined && !body.sha) return json({ message: '"sha" wasn\'t supplied.' }, 422);
      files[p] = /^docs\//.test(p) ? Buffer.from(body.content, 'base64') : Buffer.from(body.content, 'base64').toString();
      log.push(p + ' | ' + body.message);
      if (dropReply === true || dropReply === p) { dropReply = null; throw socketDrop(); }
      return json({ content: { sha: sha(files[p]) } }, cur !== undefined ? 200 : 201);
    }
    if (method === 'DELETE') {
      if (cur === undefined) return json({ message: 'Not Found' }, 404);
      if (body.sha !== sha(cur)) return json({ message: 'sha mismatch' }, 409);
      delete files[p];
      log.push(p + ' | ' + body.message);
      return json({ commit: {} });
    }
    throw new Error('unexpected ' + method + ' ' + url);
  }

  function appApi(method, u) {
    const inst = method === 'GET' && /^\/repos\/[^/]+\/[^/]+\/installation$/.test(u.pathname);
    const tok = method === 'POST' && /^\/app\/installations\/\d+\/access_tokens$/.test(u.pathname);
    if (!inst && !tok) return undefined;
    if (state.appKey) {
      const [h, p, sig] = state.lastAuth.replace(/^Bearer /, '').split('.');
      const ok = sig && crypto.createVerify('RSA-SHA256').update(h + '.' + p).verify(state.appKey, sig, 'base64url');
      const c = ok && JSON.parse(Buffer.from(p, 'base64url').toString());
      if (!c || c.exp - c.iat !== 600 || c.exp < Date.now() / 1000) return json({ message: 'A JSON web token could not be decoded' }, 401);
    }
    appLog.push(inst ? 'installation' : 'token');
    return inst ? json({ id: 1 }) : json({ token: 'ghs-' + appLog.length, expires_at: new Date(Date.now() + 3600000).toISOString() }, 201);
  }

  const none = (s = 204) => new Response(null, { status: s });
  const inviteJson = i => ({ id: i.id, invitee: { login: i.to }, inviter: { login: i.from },
    repository: { full_name: i.repo, description: (meta[i.repo] || {}).description || '' } });

  // Repos, collaborators and invitations. Returns undefined for anything else.
  function sharingApi(method, u, opt) {
    const hdr = (opt.headers || {}).Authorization || '';
    const who = (/^Bearer tok-(.+)$/.exec(hdr) || [])[1] || 'me';
    const body = opt.body ? JSON.parse(opt.body) : {};
    let m;
    if (method === 'POST' && u.pathname === '/user/repos') {
      const key = who + '/' + body.name;
      if (meta[key]) return json({ message: 'name already exists on this account' }, 422);
      meta[key] = { description: body.description || '', collaborators: [] };
      repo(key);
      return json({ full_name: key, name: body.name, private: true, description: meta[key].description }, 201);
    }
    if (u.pathname === '/user/repository_invitations' && method === 'GET') {
      return json(invites.filter(i => i.to === who).map(inviteJson));
    }
    if ((m = /^\/user\/repository_invitations\/(\d+)$/.exec(u.pathname))) {
      const i = invites.find(x => x.id === +m[1] && x.to === who);
      if (method === 'PATCH' && refuseAccept) return json({ message: 'Forbidden' }, 403);
      if (!i) return json({ message: 'Not Found' }, 404);
      invites.splice(invites.indexOf(i), 1);
      if (method === 'PATCH') meta[i.repo].collaborators.push(who);
      return none();
    }
    if (!(m = /^\/repos\/([^/]+)\/([^/]+)(\/(?:collaborators|invitations).*)?$/.exec(u.pathname))) return undefined;
    const key = decodeURIComponent(m[1]) + '/' + decodeURIComponent(m[2]), rest = m[3] || '', info = meta[key];
    if (!info || (who !== m[1] && !info.collaborators.includes(who))) return json({ message: 'Not Found' }, 404);
    if (!rest) return method === 'GET' ? json({ full_name: key, private: true, description: info.description }) : undefined;
    let c;
    if ((c = /^\/collaborators\/([^/]+)$/.exec(rest))) {
      const user = decodeURIComponent(c[1]);
      if (method === 'PUT') {
        if (user === m[1] || info.collaborators.includes(user)) return none();
        const i = invites.find(x => x.repo === key && x.to === user) || (invites.push({ id: nextInvite++, repo: key, from: who, to: user }), invites[invites.length - 1]);
        return json(inviteJson(i), 201);
      }
      if (method === 'DELETE') { info.collaborators = info.collaborators.filter(x => x !== user); return none(); }
    }
    if (rest === '/invitations' && method === 'GET') return json(invites.filter(i => i.repo === key).map(inviteJson));
    if ((c = /^\/invitations\/(\d+)$/.exec(rest)) && method === 'DELETE') {
      const i = invites.findIndex(x => x.repo === key && x.id === +c[1]);
      if (i < 0) return json({ message: 'Not Found' }, 404);
      invites.splice(i, 1);
      return none();
    }
    return undefined;
  }

  return {
    files,
    log,
    meta,
    invites,
    appLog,
    set appKey(v) { state.appKey = v; },
    get lastAuth() { return state.lastAuth; },
    refuseAccept(v = true) { refuseAccept = v; },
    failNext(method, part, status = 500) { failReq = { method, part, status }; },
    install() { if (!realFetch) { realFetch = global.fetch; global.fetch = fake; } },
    uninstall() { if (realFetch) { global.fetch = realFetch; realFetch = null; } },
    // The next write to this path is rejected with a status (500 by default).
    failNextWrite(p, status = 500) { failWrite = { path: p, status }; },
    // The next write (to this path, or any) is applied, but the reply never arrives.
    dropNextReply(p = true) { dropReply = p; },
    // The next n requests fail like a dropped connection.
    failNextRequests(n) { networkErrors = n; },
    // A real store-github.js store against this fake.
    repo,
    store(seed = { projects: [], items: [] }, o = {}) {
      return createGithubStore({ token: 't', owner: o.owner || 'me', repo: o.repo || 'data', seed, shared: o.shared, by: o.by });
    }
  };
}

module.exports = { createFakeGithub };
