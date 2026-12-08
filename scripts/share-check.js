/**
 * TEMPORARY (issue #52, step 0): checks against real GitHub that the app's own
 * sign-in token can do what shared projects need. Loaded only when SHARE_CHECK=1.
 * Delete this file (and its one line in server.js) once the checks are done.
 *
 *   /share-check/a?invite=<their GitHub login>   as the creator
 *   /share-check/b?owner=<creator's login>       as the invited person
 *   /share-check/cleanup                         as the creator: deletes the test repo
 */
const { request } = require('../lib/github');

const NAME = 'triage-shared-check';

module.exports = function (app, getSession) {
  async function run(req, res, steps) {
    const s = await getSession(req, res).catch(() => null);
    if (!s) return res.status(401).type('text').send('Sign in to the app first (open / in this browser), then reload this page.');
    const out = [];
    for (const [label, fn] of steps) {
      try { out.push('PASS  ' + label + (await fn(s) || '')); }
      catch (e) { out.push('FAIL  ' + label + '  -> ' + (e.status || '') + ' ' + e.message); break; }
    }
    res.type('text').send('Signed in as ' + s.login + '\n\n' + out.join('\n') + '\n');
  }
  const gh = (s, m, u, b) => request(s.t, m, u, b);
  const path = s => '/repos/' + encodeURIComponent(s.login) + '/' + NAME;

  app.get('/share-check/a', (req, res) => {
    const invite = String(req.query.invite || '').trim();
    if (!/^[A-Za-z0-9-]{1,39}$/.test(invite)) return res.status(400).type('text').send('Add ?invite=<their GitHub login> to the address.');
    run(req, res, [
      ['1. create private repo ' + NAME, async s => {
        try { await gh(s, 'GET', path(s)); return '  (already exists, created by hand: skipped creating)'; }
        catch (e) { if (e.status !== 404 && e.status !== 403) throw e; }
        try { await gh(s, 'POST', '/user/repos', { name: NAME, private: true, auto_init: true, description: 'Triage Board share check (safe to delete)' }); return ''; }
        catch (e) {
          if (e.status === 422) return '  (already existed)';
          if (e.status === 403) throw new Error('GitHub refused to let the app create the repo. Create it by hand: https://github.com/new?name=triage-shared-check&visibility=private , then add it to the app (Settings > Applications > Installed GitHub Apps > Configure > Repository access), then reload with Ctrl+F5.');
          throw e;
        }
      }],
      ['2. the app can reach the new repo', async s => { const r = await gh(s, 'GET', path(s)); return '  private=' + r.private; }],
      ['3. the new repo is in your installation', async s => {
        const inst = await gh(s, 'GET', '/user/installations');
        for (const i of inst.installations || []) {
          const r = await gh(s, 'GET', '/user/installations/' + i.id + '/repositories?per_page=100');
          if ((r.repositories || []).some(x => x.name === NAME)) return '  (installation ' + i.id + ', ' + i.repository_selection + ' repositories)';
        }
        throw new Error('not listed in any installation the app can see');
      }],
      ['4. write a file', async s => {
        let sha;
        try { sha = (await gh(s, 'GET', path(s) + '/contents/check.txt')).sha; } catch (e) { if (e.status !== 404) throw e; }
        await gh(s, 'PUT', path(s) + '/contents/check.txt', { message: 'share check', content: Buffer.from('written by ' + s.login + ' ' + new Date().toISOString()).toString('base64'), sha });
        return '';
      }],
      ['5. invite ' + invite + ' as collaborator (push)', async s => {
        const r = await gh(s, 'PUT', path(s) + '/collaborators/' + encodeURIComponent(invite), { permission: 'push' });
        return r && r.id ? '  (invitation ' + r.id + ' sent)' : '  (already a collaborator)';
      }]
    ]);
  });

  app.get('/share-check/b', (req, res) => {
    const owner = String(req.query.owner || '').trim();
    if (!/^[A-Za-z0-9-]{1,39}$/.test(owner)) return res.status(400).type('text').send('Add ?owner=<creator GitHub login> to the address.');
    const repo = '/repos/' + encodeURIComponent(owner) + '/' + NAME;
    run(req, res, [
      ['1. find the invitation', async s => {
        const inv = await gh(s, 'GET', '/user/repository_invitations');
        const mine = (inv || []).find(i => i.repository && i.repository.full_name.toLowerCase() === (owner + '/' + NAME).toLowerCase());
        if (!mine) return '  (none pending: already accepted?)';
        await gh(s, 'PATCH', '/user/repository_invitations/' + mine.id);
        return '  (found and accepted invitation ' + mine.id + ')';
      }],
      ['2. read the shared repo', async s => { const r = await gh(s, 'GET', repo + '/contents/check.txt'); return '  "' + Buffer.from(r.content, 'base64').toString() + '"'; }],
      ['3. write to the shared repo', async s => {
        const cur = await gh(s, 'GET', repo + '/contents/check.txt');
        await gh(s, 'PUT', repo + '/contents/check.txt', { message: 'share check (invitee)', content: Buffer.from('written by ' + s.login + ' ' + new Date().toISOString()).toString('base64'), sha: cur.sha });
        return '';
      }]
    ]);
  });

  app.get('/share-check/cleanup', (req, res) => run(req, res, [
    ['delete test repo ' + NAME, async s => { await gh(s, 'DELETE', path(s)); return ''; }]
  ]));
};
