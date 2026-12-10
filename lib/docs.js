/**
 * Project documents: an uploaded file or a link, listed per project in board.projectDocs.
 * Pure helpers (no I/O) shared by the model, the routes and the tests. The bytes of an uploaded
 * file live next to the board, at docs/<id>/<name> (see the stores' putFile / getFile / deleteFile).
 */

const crypto = require('crypto');

const MAX_DOCS = 50;                      // per project
const MAX_DOC_BYTES = 25 * 1024 * 1024;   // per uploaded file
const DOC_ID_RE = /^d-[a-f0-9]{16}$/;
const newDocId = () => 'd-' + crypto.randomBytes(8).toString('hex');

const oneLine = (v, max) => (typeof v === 'string'
  ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');

// A file name that is safe on disk and in a repo path: no folders, no control or Windows-reserved
// characters, no leading/trailing dots, at most 120 characters with the extension kept.
function cleanFileName(v) {
  let n = oneLine(v, 400).split(/[\\/]/).pop().replace(/[<>:"|?*]/g, '_').replace(/^\.+/, '').replace(/[. ]+$/, '');
  if (n.length > 120) {
    const m = /(\.[A-Za-z0-9]{1,10})$/.exec(n), ext = m ? m[1] : '';
    n = n.slice(0, 120 - ext.length) + ext;
  }
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n)) n = '_' + n;
  return n || 'file';
}

// Only http and https links: never javascript:, data:, file: ...
function cleanUrl(v) {
  if (typeof v !== 'string' || v.length > 2000) return '';
  try {
    const u = new URL(v.trim());
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : '';
  } catch (_) { return ''; }
}

// What the browser may show inline; everything else is always a download.
const INLINE_TYPES = ['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const EXT_TYPES = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

function cleanType(v, name) {
  const t = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (t.length <= 100 && /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(t)) return t;
  const ext = /\.([A-Za-z0-9]+)$/.exec(name || '');
  return (ext && EXT_TYPES[ext[1].toLowerCase()]) || '';
}

// The type the bytes really are (of the inline ones), from the first bytes; '' for anything else.
function sniffType(buf) {
  const head = Buffer.isBuffer(buf) ? buf.subarray(0, 12) : Buffer.alloc(0);
  const at = (bytes, o = 0) => head.length >= o + bytes.length && bytes.every((x, i) => head[o + i] === x);
  const txt = (t, o = 0) => head.toString('latin1', o, o + t.length) === t;
  if (txt('%PDF-')) return 'application/pdf';
  if (at([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (at([0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (txt('GIF8')) return 'image/gif';
  if (txt('RIFF') && txt('WEBP', 8)) return 'image/webp';
  return '';
}

const docPath = d => 'docs/' + d.id + '/' + d.name;

const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
function cleanDocs(list) {
  const out = [];
  (Array.isArray(list) ? list : []).forEach(d => {
    if (!d || typeof d !== 'object' || !DOC_ID_RE.test(d.id) || out.some(x => x.id === d.id) || out.length >= MAX_DOCS) return;
    const at = typeof d.at === 'string' && !isNaN(Date.parse(d.at)) ? new Date(Date.parse(d.at)).toISOString() : '';
    if (!at || typeof d.by !== 'string' || !LOGIN.test(d.by)) return;
    if (d.kind === 'link') {
      const name = oneLine(d.name, 120), url = cleanUrl(d.url);
      if (name && url) out.push({ id: d.id, name, kind: 'link', url, by: d.by, at });
    } else if (d.kind === 'file') {
      const name = cleanFileName(d.name);
      if (Number.isInteger(d.size) && d.size >= 0 && d.size <= MAX_DOC_BYTES) out.push({ id: d.id, name, kind: 'file', size: d.size, type: cleanType(d.type, name), by: d.by, at });
    }
  });
  return out;
}

module.exports = { MAX_DOCS, MAX_DOC_BYTES, DOC_ID_RE, newDocId, oneLine, cleanFileName, cleanUrl, cleanType, INLINE_TYPES, sniffType, docPath, cleanDocs };
