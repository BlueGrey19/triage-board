/**
 * Local storage backend: data/board.json plus data/snippets/*.md on disk.
 * Used when no GitHub App is configured. No login, single user.
 */

const fs = require('fs');
const path = require('path');
const { normalizeBoard, normalizeArchive, serializeSnippet, parseSnippet } = require('./model');

function createLocalStore({ dataDir, seed, shared }) {
  const boardFile = path.join(dataDir, 'board.json');
  const archiveFile = path.join(dataDir, 'archive.json');
  const snipDir = path.join(dataDir, 'snippets');

  // Atomic write: temp file then rename, so a crash mid-write can't corrupt.
  function writeAtomic(file, text) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, text, typeof text === 'string' ? 'utf8' : undefined);
    // Windows refuses the rename while another program (antivirus, indexer, a reader) has the file open: retry briefly.
    for (let i = 0; ; i++) {
      try { return fs.renameSync(tmp, file); }
      catch (e) {
        if (i >= 20 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
      }
    }
  }

  const opts = { shared: !!shared };
  // A shared board starts empty, never from the seed.
  const fresh = () => normalizeBoard(shared ? null : JSON.parse(JSON.stringify(seed)), opts);

  function readBoard() {
    try {
      return normalizeBoard(JSON.parse(fs.readFileSync(boardFile, 'utf8')), opts);
    } catch (e) {
      if (e.code !== 'ENOENT') console.error('Could not read board.json:', e.message);
      return fresh();
    }
  }

  function writeBoard(board) {
    board.updatedAt = new Date().toISOString();
    writeAtomic(boardFile, JSON.stringify(board, null, 2));
  }

  // A missing archive is an empty one; the file is only made once something is archived.
  function readArchive() {
    try {
      return normalizeArchive(JSON.parse(fs.readFileSync(archiveFile, 'utf8')));
    } catch (e) {
      if (e.code !== 'ENOENT') console.error('Could not read archive.json:', e.message);
      return normalizeArchive(null);
    }
  }

  if (!fs.existsSync(boardFile)) {
    writeBoard(readBoard());
    console.log('  Created a fresh board at', boardFile);
  }

  // Document files: docs/<id>/<name> under the data folder (never outside it).
  const docFile = p => {
    const f = path.resolve(dataDir, ...String(p).split('/'));
    if (!f.startsWith(path.resolve(dataDir, 'docs') + path.sep)) throw new Error('Bad file path.');
    return f;
  };

  const snipFile = id => path.join(snipDir, id + '.md');

  return {
    label: dataDir,

    async getBoard() { return readBoard(); },

    async mutateBoard(fn) {
      const board = readBoard();
      const result = fn(board);
      writeBoard(board);
      return result;
    },

    async getArchive() { return readArchive(); },

    async mutateArchive(fn) {
      const archive = readArchive();
      const before = JSON.stringify({ ...archive, updatedAt: null });
      const result = fn(archive);
      // Nothing changed: don't create or rewrite the file.
      if (JSON.stringify({ ...archive, updatedAt: null }) === before) return result;
      archive.updatedAt = new Date().toISOString();
      writeAtomic(archiveFile, JSON.stringify(archive, null, 2));
      return result;
    },

    async putFile(p, buf) { writeAtomic(docFile(p), buf); },

    async getFile(p) {
      try { return fs.readFileSync(docFile(p)); }
      catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    },

    async deleteFile(p) {
      try { fs.unlinkSync(docFile(p)); } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
      try { fs.rmdirSync(path.dirname(docFile(p))); } catch (_) { /* not empty or already gone */ }
      return true;
    },

    async listSnippets() {
      if (!fs.existsSync(snipDir)) return [];
      return fs.readdirSync(snipDir)
        .filter(f => f.endsWith('.md'))
        .map(f => parseSnippet(f.slice(0, -3), fs.readFileSync(path.join(snipDir, f), 'utf8')));
    },

    async getSnippet(id) {
      try {
        return { snippet: parseSnippet(id, fs.readFileSync(snipFile(id), 'utf8')), version: null };
      } catch (e) {
        if (e.code === 'ENOENT') return null;
        throw e;
      }
    },

    async putSnippet(snippet) {
      writeAtomic(snipFile(snippet.id), serializeSnippet(snippet));
    },

    async deleteSnippet(id) {
      try { fs.unlinkSync(snipFile(id)); return true; }
      catch (e) { if (e.code === 'ENOENT') return false; throw e; }
    }
  };
}

module.exports = { createLocalStore };
