/* The crew: pixel-art mascots (Blip and the four priority members), their mood
 * rules and the timing that makes them animate for a few seconds and then hold
 * still. Plain script: exposes window.Crew, and module.exports for Node tests. */
(function () {
  'use strict';

  var CREW = {
    blip: { g: '#c084fc', def: 'idle',
      pal: { a: '#e879f9', p: '#8b7cf6', P: '#6d5ae6', v: '#1e1b4b', h: '#d946ef', m: '#e879f9', f: 'var(--feet)', e: '#67e8f9', k: '#1b1640' },
      rows: ['.....a......', '.....p......', '...pppppp...', '..pppppppp..', '.hvvvvvvvvh.', '.hvvvvvvvvh.', '.hpppppppph.', '..pppppppPm.', '..ppppppPP..', '...PPPPPP...', '...f....f...', '..ff....ff..'],
      eye: 'e', eyes: 4, mouth: 7, beacon: [[5, 0]] },
    blipo: { g: '#fb923c', def: 'idle',
      pal: { a: '#fde047', p: '#fb923c', P: '#ea580c', v: '#431407', h: '#f97316', m: '#fde047', f: 'var(--feet)', e: '#67e8f9', k: '#431407' },
      rows: null, eye: 'e', eyes: 4, mouth: 7, beacon: [[5, 0]] },
    siren: { g: '#fb7185', def: 'idle',
      pal: { b: '#fde047', r: '#f43f5e', R: '#be123c', f: 'var(--feet)', k: '#3b0712' },
      rows: ['.....bb.....', '.....RR.....', '.r..rrrr..r.', '.rr.rrrr.rr.', '..rrrrrrrr..', '.rrrrrrrrrr.', '.rrrrrrrrrr.', '.rrrrrrrrrr.', '.rrrrrrrrrr.', '..RRRRRRRR..', '..f......f..', '.ff......ff.'],
      eye: 'k', eyes: 5, mouth: 8, beacon: [[5, 0], [6, 0]] },
    ember: { g: '#fbbf24', def: 'idle',
      pal: { F: '#f97316', o: '#fbbf24', O: '#d97706', f: 'var(--feet)', k: '#3a1d02' },
      rows: ['.....F......', '....FF..F...', '...FoFFFF...', '...FooooF...', '..oooooooo..', '.oooooooooo.', '.oooooooooo.', '.oooooooooo.', '.oooooooooo.', '..OOOOOOOO..', '..f......f..', '.ff......ff.'],
      eye: 'k', eyes: 5, mouth: 8, flick: true },
    mint: { g: '#2dd4bf', def: 'idle',
      pal: { t: '#2dd4bf', T: '#0d9488', w: '#ccfbf1', c: '#fda4af', k: '#042f2e' },
      rows: ['............', '............', '....tttt....', '..tttttttt..', '.twtttttttt.', '.tttttttttt.', 'tttttttttttt', 'tttttttttttt', 'tctttttttctt', '.tttttttttt.', '..TTTTTTTT..', '............'],
      eye: 'k', eyes: 6, mouth: 9 },
    drift: { g: '#94a3b8', def: 'sleep', halfEyes: true,
      pal: { g: '#94a3b8', G: '#64748b', w: '#e2e8f0', k: '#1e293b' },
      rows: ['............', '............', '............', '............', '............', '....gggg....', '..gggggggg..', '.gwgggggggg.', 'gggggggggggg', 'gggggggggggg', 'GGGGGGGGGGGG', '............'],
      eye: 'k', eyes: 7, mouth: 9 },
    // The Timesheet's night owl. No mouth: the beak does the job.
    hoot: { g: '#d6a77a', def: 'idle',
      pal: { b: '#b07d56', w: '#fff7ed', c: '#f5d0a9', y: '#f59e0b', k: '#2b1a0e' },
      rows: ['.b........b.', '.bb......bb.', '.bbbbbbbbbb.', 'bbwwwbbwwwbb', 'bbwwwbbwwwbb', 'bbwwwbbwwwbb', '.bbbbyybbbb.', '.bbccccccbb.', '.bccccccccb.', '.bbccccccbb.', '...y....y...', '..yy....yy..'],
      eye: 'k', eyes: 3, mouth: null }
  };
  CREW.blipo.rows = CREW.blip.rows;

  var Crew = {
    ANIM: 6000,
    BAND: { critical: 'siren', high: 'ember', medium: 'mint', low: 'drift' },
    MOODS: ['idle', 'happy', 'worried', 'cheer', 'gasp', 'sleep']
  };

  function px(x, y, f, cls) {
    return '<rect' + (cls ? ' class="' + cls + '"' : '') + ' x="' + x + '" y="' + y + '" width="1.03" height="1.03" style="fill:' + f + '"/>';
  }

  Crew.svg = function (who, mood, size, still) {
    var C = CREW[who], P = C.pal, body = [], ec = P[C.eye], y = C.eyes, my = C.mouth;
    C.rows.forEach(function (row, ry) {
      row.split('').forEach(function (ch, x) {
        if (!P[ch]) return;
        var isBeacon = C.beacon && C.beacon.some(function (b) { return b[0] === x && b[1] === ry; });
        var isFlick = C.flick && ch === 'F' && ry < 2;
        body.push(px(x, ry, P[ch], isBeacon ? 'beacon' : isFlick ? 'flick' : ''));
      });
    });
    var eyes = [], mouth = [], extra = [];
    [[3, -1], [8, 1]].forEach(function (e) {
      var x = e[0], side = e[1];
      if (mood === 'happy' || mood === 'cheer') eyes.push(px(x - 1, y + 1, ec), px(x, y, ec), px(x + 1, y + 1, ec));
      else if (mood === 'sleep') eyes.push(px(x, y + 1, ec), px(x - side, y + 1, ec));
      else if (mood === 'gasp') eyes.push(px(x, y, ec), px(x, y + 1, ec), px(x - side, y, ec), px(x - side, y + 1, ec));
      else if (mood === 'idle' && C.halfEyes) eyes.push(px(x, y + 1, ec), px(x - side, y + 1, ec), px(x, y, P.G || ec));
      else eyes.push(px(x, y, ec), px(x, y + 1, ec));
      if (mood === 'worried') eyes.push(px(x - side, y - 1, ec));
    });
    var k = P.k;
    if (my != null) { // Hoot has no mouth
      if (mood === 'idle') mouth.push(px(5, my, k), px(6, my, k));
      if (mood === 'happy') mouth.push(px(4, my, k), px(7, my, k), px(5, my + 1, k), px(6, my + 1, k));
      if (mood === 'worried') mouth.push(px(5, my, k), px(6, my, k), px(4, my + 1, k), px(7, my + 1, k));
      if (mood === 'cheer') mouth.push(px(4, my, k), px(5, my, k), px(6, my, k), px(7, my, k), px(5, my + 1, k), px(6, my + 1, k));
      if (mood === 'gasp') mouth.push(px(5, my, k), px(6, my, k), px(5, my + 1, k), px(6, my + 1, k));
    }
    if (mood === 'worried') extra.push('<g class="drop">' + px(12, 2, '#60a5fa') + px(12, 3, '#60a5fa') + '</g>');
    if (mood === 'gasp') extra.push('<g class="bang">' + px(12, -3, '#f59e0b') + px(12, -2, '#f59e0b') + px(12, 0, '#f59e0b') + '</g>');
    if (mood === 'sleep') extra.push('<g class="zz">' + [[10, -3], [11, -3], [12, -3], [11, -2], [10, -1], [11, -1], [12, -1]].map(function (p) { return px(p[0], p[1], 'var(--zz)'); }).join('') + '</g>');
    if (mood === 'cheer') extra.push('<g class="spark">' + [[-1, 2], [-2, 3], [0, 3], [-1, 4]].map(function (p) { return px(p[0], p[1], '#f59e0b'); }).join('') + '</g>' +
      '<g class="spark">' + [[12, 0], [11, 1], [13, 1], [12, 2]].map(function (p) { return px(p[0], p[1], '#f472b6'); }).join('') + '</g>');
    return '<svg class="sp crew ' + mood + (still ? ' still' : '') + '" data-who="' + who + '" data-mood="' + mood + '" style="--g:' + C.g + ';width:' + size + 'px;height:' + size + 'px" width="' + size + '" height="' + size + '" viewBox="-2 -4 16 16" aria-hidden="true"><g class="body">' + body.join('') +
      '<g class="eyes">' + eyes.join('') + '</g>' + mouth.join('') + '</g>' + extra.join('') + '</svg>';
  };

  /* ---------- mood rules (pure) ---------- */
  function allDone(items) { return items.length > 0 && items.every(function (i) { return i.status === 'done'; }); }
  function anyBlocked(items) { return items.some(function (i) { return i.status === 'blocked'; }); }

  /* Hoot on the Timesheet: worried while a timer has run too long, happy when the
     week shown has time logged, asleep on an empty week. */
  Crew.timesheetMood = function (weekMins, longTimer) {
    if (longTimer) return 'worried';
    return weekMins > 0 ? 'happy' : 'sleep';
  };

  Crew.boardMood = function (items) {
    items = items || [];
    if (allDone(items)) return 'cheer';
    if (anyBlocked(items)) return 'worried';
    var done = items.filter(function (i) { return i.status === 'done'; }).length;
    if (items.length && done / items.length > 0.75) return 'happy';
    return 'idle';
  };

  Crew.bandMood = function (items, who) {
    items = items || [];
    if (allDone(items)) return 'cheer';
    if (anyBlocked(items)) return 'worried';
    return CREW[who] ? CREW[who].def : 'idle';
  };

  /* ---------- preference (per browser) ---------- */
  var KEY = 'triage.crew';
  Crew.enabled = function () {
    try { return localStorage.getItem(KEY) !== 'off'; } catch (_) { return true; }
  };
  Crew.setEnabled = function (on) {
    try { localStorage.setItem(KEY, on ? 'on' : 'off'); } catch (_) {}
  };

  /* ---------- slots: animate on change or reaction, then hold still ---------- */
  var slots = {}, reactions = {}, info = {}, wake = null, wakers = [];
  function now() { return Date.now(); }

  function schedule(ms) {
    var at = now() + ms;
    if (wake && wake.at <= at) return;
    if (wake) clearTimeout(wake.t);
    wake = { at: at, t: setTimeout(function () { wake = null; wakers.forEach(function (fn) { fn(); }); }, ms) };
  }

  Crew.onWake = function (fn) { wakers.push(fn); };

  Crew.react = function (key, mood) {
    reactions[key] = { mood: mood, until: now() + Crew.ANIM };
    schedule(Crew.ANIM + 20);
  };

  function slot(key, boardMood) {
    var t = now(), r = reactions[key];
    if (r && t < r.until) {
      slots[key] = { mood: r.mood, react: true };
      schedule(r.until - t + 20); // an earlier timer may fire first; make sure this reaction's end is still due
      return { mood: r.mood, still: false };
    }
    var s = slots[key];
    if (!s) s = slots[key] = { mood: boardMood, since: t };
    else if (s.react) s = slots[key] = { mood: boardMood, since: 0 };
    else if (s.mood !== boardMood) s = slots[key] = { mood: boardMood, since: t };
    var left = s.since + Crew.ANIM - t;
    if (left > 0) schedule(left + 20);
    return { mood: boardMood, still: left <= 0 };
  }

  function slotInner(key) {
    var d = info[key], s = slot(key, d.mood);
    return { html: Crew.svg(d.who, s.mood, d.size, s.still), sig: s.mood + (s.still ? ':still' : '') };
  }

  /* Markup for a mood slot; Crew.refresh() redraws it in place when a timer ends. */
  Crew.slotHTML = function (key, who, boardMood, size) {
    if (!Crew.enabled()) return '';
    info[key] = { who: who, mood: boardMood, size: size };
    var r = slotInner(key);
    return '<span class="crew-slot" data-crew-slot="' + key + '" data-sig="' + r.sig + '">' + r.html + '</span>';
  };

  Crew.refresh = function () {
    if (typeof document === 'undefined') return;
    var els = document.querySelectorAll('[data-crew-slot]');
    for (var i = 0; i < els.length; i++) {
      var el = els[i], key = el.getAttribute('data-crew-slot');
      if (!info[key]) continue;
      var r = slotInner(key);
      if (el.getAttribute('data-sig') !== r.sig) { el.innerHTML = r.html; el.setAttribute('data-sig', r.sig); }
    }
  };

  /* A fixed sprite (lineup, empty-column hint). Nothing when the crew is off. */
  Crew.sprite = function (who, mood, size, still) {
    return Crew.enabled() ? Crew.svg(who, mood, size, still) : '';
  };

  /* Sprite plus speech bubble (the sprite animates once, then holds still).
     Without the crew it's just the text. */
  Crew.bubble = function (who, mood, size, html) {
    if (!Crew.enabled()) return '<p class="empty">' + html + '</p>';
    return '<div class="bubble-row">' + Crew.slotHTML('bubble-' + who, who, mood, size) + '<p class="bubble empty">' + html + '</p></div>';
  };

  if (typeof window !== 'undefined') window.Crew = Crew;
  if (typeof module !== 'undefined' && module.exports) module.exports = Crew;
})();
