/* Snippet placeholders: {{name}} or {{name:default}}. Shared by the browser
 * (window.SnipVars) and the Node tests (module.exports). Pure functions, no DOM. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SnipVars = api;
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';

  var SRC = '\\{\\{([A-Za-z_][A-Za-z0-9_.-]*)(?::([^{}\\n]*))?\\}\\}';

  // A fresh regex each time so lastIndex state never leaks between callers.
  function re() { return new RegExp(SRC, 'g'); }

  // Text and placeholder pieces, in order. Joining every `text` or `raw` gives back `code`.
  function split(code) {
    code = String(code == null ? '' : code);
    var out = [], last = 0, m, r = re();
    while ((m = r.exec(code))) {
      if (m.index > last) out.push({ text: code.slice(last, m.index) });
      out.push({ ph: true, name: m[1], def: m[2] === undefined ? null : m[2], raw: m[0] });
      last = m.index + m[0].length;
    }
    if (last < code.length) out.push({ text: code.slice(last) });
    return out;
  }

  // Unique names in order of first appearance; the first default wins.
  function parse(code) {
    var out = [], seen = {};
    split(code).forEach(function (seg) {
      if (!seg.ph || Object.prototype.hasOwnProperty.call(seen, seg.name)) return;
      seen[seg.name] = true;
      out.push({ name: seg.name, def: seg.def });
    });
    return out;
  }

  // Replace every placeholder with its value. Empty value: the (first) default if
  // there is one, else the original {{name}} text is kept so the gap stays visible.
  function fill(code, values) {
    values = values || {};
    var defs = {};
    parse(code).forEach(function (p) { defs[p.name] = p.def; });
    return split(code).map(function (seg) {
      if (!seg.ph) return seg.text;
      var v = Object.prototype.hasOwnProperty.call(values, seg.name) ? values[seg.name] : '';
      if (typeof v === 'string' && v !== '') return v;
      var d = defs[seg.name];
      return d !== null && d !== undefined ? d : seg.raw;
    }).join('');
  }

  return { SRC: SRC, re: re, split: split, parse: parse, fill: fill };
});
