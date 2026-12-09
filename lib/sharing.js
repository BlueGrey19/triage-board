/**
 * The calls the sharing routes need to set up a shared project: make the repo,
 * invite and remove people, and answer invitations. Two implementations with the
 * same methods (owner and repo are the repo's two name parts):
 *
 *   githubOps(token)     real GitHub, as the signed-in user
 *   localOps(dir, me)    local mode and tests: repos are folders dir/shared/<owner>/<repo>/
 *                        (meta.json = { description, owner, collaborators }) and
 *                        invitations live in dir/shared/invites.json
 *                        [{ id, repo, project, from, to }]. There is only one user ("me").
 *
 * Invitations come back as { id, repo: 'owner/repo', description, from }.
 */

const fs = require('fs');
const path = require('path');
const gh = require('./github');

function githubOps(token) {
  return {
    async getRepo(o, r) { return { description: (await gh.getRepo(token, o, r)).description || '' }; },
    createRepo: (name, description) => gh.createRepo(token, name, description),
    addCollaborator: (o, r, user) => gh.addCollaborator(token, o, r, user),
    removeCollaborator: (o, r, user) => gh.removeCollaborator(token, o, r, user),
    async listRepoInvitations(o, r) {
      return (await gh.listRepoInvitations(token, o, r)).map(i => ({ id: i.id, login: i.invitee && i.invitee.login }));
    },
    deleteRepoInvitation: (o, r, id) => gh.deleteRepoInvitation(token, o, r, id),
    async listMyInvitations() {
      return (await gh.listMyInvitations(token)).map(i => ({
        id: i.id, repo: i.repository && i.repository.full_name, description: (i.repository && i.repository.description) || '',
        from: i.inviter && i.inviter.login
      }));
    },
    acceptInvitation: id => gh.acceptInvitation(token, id),
    declineInvitation: id => gh.declineInvitation(token, id)
  };
}

function localOps(dir, me) {
  const root = path.join(dir, 'shared');
  const metaFile = (o, r) => path.join(root, o, r, 'meta.json');
  const invFile = path.join(root, 'invites.json');
  const read = (f, fallback) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return fallback; } };
  const write = (f, data) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(data, null, 2)); };
  const invites = () => read(invFile, []);
  const meta = (o, r) => {
    const m = read(metaFile(o, r), null);
    if (!m) throw new gh.GitHubError(404, 'Not Found');
    if (!Array.isArray(m.collaborators)) m.collaborators = [];
    return m;
  };
  const lc = s => String(s).toLowerCase();
  return {
    async getRepo(o, r) { return { description: meta(o, r).description || '' }; },
    async createRepo(name, description) { write(metaFile(me, name), { description, owner: me, collaborators: [] }); },
    async addCollaborator(o, r, user) {
      const m = meta(o, r), list = invites(), repo = o + '/' + r;
      if (lc(user) === lc(o) || m.collaborators.some(c => lc(c) === lc(user)) || list.some(i => i.repo === repo && lc(i.to) === lc(user))) return;
      list.push({ id: list.reduce((n, i) => Math.max(n, i.id), 0) + 1, repo, project: m.description, from: me, to: user });
      write(invFile, list);
    },
    async removeCollaborator(o, r, user) {
      const m = meta(o, r);
      m.collaborators = m.collaborators.filter(c => lc(c) !== lc(user));
      write(metaFile(o, r), m);
    },
    async listRepoInvitations(o, r) { return invites().filter(i => i.repo === o + '/' + r).map(i => ({ id: i.id, login: i.to })); },
    async deleteRepoInvitation(o, r, id) { write(invFile, invites().filter(i => !(i.repo === o + '/' + r && String(i.id) === String(id)))); },
    async listMyInvitations() {
      return invites().filter(i => lc(i.to) === lc(me)).map(i => ({ id: i.id, repo: i.repo, description: i.project || '', from: i.from }));
    },
    async acceptInvitation(id) {
      const list = invites(), inv = list.find(i => String(i.id) === String(id) && lc(i.to) === lc(me));
      if (!inv) throw new gh.GitHubError(404, 'Not Found');
      const [o, r] = inv.repo.split('/'), m = meta(o, r);
      m.collaborators.push(me);
      write(metaFile(o, r), m);
      write(invFile, list.filter(i => i !== inv));
    },
    async declineInvitation(id) { write(invFile, invites().filter(i => !(String(i.id) === String(id) && lc(i.to) === lc(me)))); }
  };
}

module.exports = { githubOps, localOps };
