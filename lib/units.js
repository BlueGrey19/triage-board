/**
 * Units: teams with a name and a unique pixel character.
 * One file, units.json: { units: [{ id, name, char, members, createdBy, createdAt }], people: { login: 'se' | 'agent' } }.
 *
 *   createLocalUnitsStore(dir)    local mode: dir/units.json
 *   unitsFromEnv(env)             GitHub mode: UNITS_REPO ("owner/repo", private) holds units.json, written
 *                                 by the server as the GitHub App itself (installation token), never with
 *                                 user tokens. null when UNITS_REPO / GITHUB_APP_ID / the private key are
 *                                 missing (units are then off).
 *
 * Both stores have read() and mutate(fn, message): fn gets the normalised data, changes it and may return
 * a result (or throw to refuse: nothing is written); a changed file is saved, retrying on a sha conflict.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { request } = require('./github');
const { LOGIN_RE } = require('./model');

const EYES = ['dots', 'big', 'sleepy', 'happy', 'determined', 'glasses', 'sunglasses'];
const HATS = ['none', 'tophat', 'cap', 'crown', 'bow', 'headphones', 'antenna', 'flower'];
const COLORED_HATS = ['cap', 'bow', 'headphones']; // only these take a hat colour
const ROLES = ['se', 'agent']; // Admin comes from ADMIN_USERS, never from the file
const ID_RE = /^u-[a-z0-9]{8}$/;
const MAX_NAME = 40;

const int = (v, max) => Number.isInteger(v) && v >= 0 && v <= max;

// A valid character, cleaned (hatColor only for coloured hats), or null.
function cleanChar(c) {
  if (!c || typeof c !== 'object' || !int(c.body, 9) || !int(c.color, 8) || !EYES.includes(c.eyes) || !HATS.includes(c.hat)) return null;
  const colored = COLORED_HATS.includes(c.hat);
  if (colored && !int(c.hatColor, 10)) return null; // the browser turns "Auto" into a real colour first
  return { body: c.body, color: c.color, eyes: c.eyes, hat: c.hat, hatColor: colored ? c.hatColor : null };
}

// Two units can't share this.
const charKey = c => [c.body, c.color, c.eyes, c.hat, c.hatColor === null ? '' : c.hatColor].join('|');

// A valid unit name (one line, 1-40 characters, trimmed) or ''.
function cleanName(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  return s && s.length <= MAX_NAME && !/[\r\n]/.test(s) ? s : '';
}

const newId = () => 'u-' + crypto.randomBytes(4).toString('hex');

// Drop anything invalid so a hand-edited file still loads.
function normalizeUnits(raw) {
  const seen = new Set();
  const units = (raw && Array.isArray(raw.units) ? raw.units : []).reduce((out, u) => {
    const name = u && cleanName(u.name), char = u && cleanChar(u.char);
    if (!name || !char || typeof u.id !== 'string' || !ID_RE.test(u.id) || seen.has(u.id)) return out;
    const dup = new Set();
    const members = (Array.isArray(u.members) ? u.members : []).filter(m => {
      const k = typeof m === 'string' && LOGIN_RE.test(m) && m.toLowerCase();
      if (!k || dup.has(k)) return false;
      dup.add(k);
      return true;
    });
    if (!members.length) return out;
    seen.add(u.id);
    out.push({
      id: u.id, name, char, members,
      createdBy: typeof u.createdBy === 'string' && LOGIN_RE.test(u.createdBy) ? u.createdBy : members[0],
      createdAt: typeof u.createdAt === 'string' && !isNaN(Date.parse(u.createdAt)) ? u.createdAt : new Date(0).toISOString()
    });
    return out;
  }, []);
  // people: login (lower case) -> role, kept even after leaving a unit
  const people = {};
  const raw0 = raw && raw.people && typeof raw.people === 'object' && !Array.isArray(raw.people) ? raw.people : {};
  Object.keys(raw0).forEach(l => { if (LOGIN_RE.test(l) && ROLES.includes(raw0[l])) people[l.toLowerCase()] = raw0[l]; });
  return { units, people };
}

// io: { load() -> { text, sha } | null, save(text, sha, message) }
function makeStore(io) {
  return {
    async read() {
      const f = await io.load();
      return normalizeUnits(f && JSON.parse(f.text));
    },
    async mutate(fn, message) {
      for (let attempt = 0; ; attempt++) {
        const f = await io.load();
        const data = normalizeUnits(f && JSON.parse(f.text));
        const before = JSON.stringify(data);
        const result = fn(data);
        if (f && JSON.stringify(data) === before) return result;
        try {
          await io.save(JSON.stringify(data, null, 2) + '\n', f && f.sha, message || 'Update units');
          return result;
        } catch (e) {
          const conflict = e.status === 409 || (e.status === 422 && /sha/i.test(e.message));
          if (!conflict || attempt >= 4) throw e;
        }
      }
    }
  };
}

function createLocalUnitsStore(dir) {
  const file = path.join(dir, 'units.json');
  return makeStore({
    async load() { try { return { text: fs.readFileSync(file, 'utf8') }; } catch (_) { return null; } },
    async save(text) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, text); }
  });
}

/* ---------- the GitHub App's own token ---------- */

const b64u = o => Buffer.from(JSON.stringify(o)).toString('base64url');

function appJwt(appId, privateKey) {
  const now = Math.floor(Date.now() / 1000);
  const data = b64u({ alg: 'RS256', typ: 'JWT' }) + '.' + b64u({ iat: now - 60, exp: now + 540, iss: String(appId) });
  return data + '.' + crypto.createSign('RSA-SHA256').update(data).sign(privateKey, 'base64url');
}

// Installation token for the app on owner/repo, cached until about 5 minutes before it expires.
function createAppAuth({ appId, privateKey, owner, repo }) {
  let cached = null;
  return async function token() {
    if (cached && cached.exp - Date.now() > 300000) return cached.token;
    const jwt = appJwt(appId, privateKey);
    const inst = await request(jwt, 'GET', '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/installation');
    const t = await request(jwt, 'POST', '/app/installations/' + encodeURIComponent(inst.id) + '/access_tokens');
    cached = { token: t.token, exp: Date.parse(t.expires_at) };
    return cached.token;
  };
}

function createGithubUnitsStore({ repo, appId, privateKey }) {
  const [owner, name] = repo.split('/');
  const token = createAppAuth({ appId, privateKey, owner, repo: name });
  const url = '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(name) + '/contents/units.json';
  return makeStore({
    async load() {
      try {
        const f = await request(await token(), 'GET', url);
        return { text: Buffer.from(f.content || '', 'base64').toString('utf8'), sha: f.sha };
      } catch (e) {
        if (e.status === 404) return null;
        throw e;
      }
    },
    async save(text, sha, message) {
      const body = { message, content: Buffer.from(text, 'utf8').toString('base64') };
      if (sha) body.sha = sha;
      await request(await token(), 'PUT', url, body);
    }
  });
}

// Render env vars are single-line, so the key may come with literal "\n" sequences.
function unitsFromEnv(env) {
  const repo = env.UNITS_REPO || '', appId = env.GITHUB_APP_ID || '';
  let key = (env.GITHUB_APP_PRIVATE_KEY || '').replace(/\\n/g, '\n');
  if (!key && env.GITHUB_APP_PRIVATE_KEY_FILE) {
    try { key = fs.readFileSync(env.GITHUB_APP_PRIVATE_KEY_FILE, 'utf8'); } catch (_) { /* units stay off */ }
  }
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !appId || !key) return null;
  return createGithubUnitsStore({ repo, appId, privateKey: key });
}

module.exports = { ROLES, cleanChar, charKey, cleanName, newId, normalizeUnits, makeStore, createLocalUnitsStore, createGithubUnitsStore, unitsFromEnv };
