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
    MOODS: ['idle', 'happy', 'worried', 'cheer', 'gasp', 'sleep', 'thirsty', 'hurt', 'fainted']
  };

  function px(x, y, f, cls) {
    return '<rect' + (cls ? ' class="' + cls + '"' : '') + ' x="' + x + '" y="' + y + '" width="1.03" height="1.03" style="fill:' + f + '"/>';
  }

  // Hoot's palette drains as he gets worse: hurt is halfway to fainted (eye whites stay)
  var HOOT_HURT = { b: '#97775f', w: '#fff7ed', c: '#dfc7ad', y: '#cea054', k: '#2b1a0e' };
  var HOOT_FAINT = { b: '#7d7068', w: '#fff7ed', c: '#c9bdb2', y: '#a8a29e', k: '#2b1a0e' };

  Crew.svg = function (who, mood, size, still) {
    var hoot = who === 'hoot', C = CREW[who];
    var P = hoot && mood === 'hurt' ? HOOT_HURT : hoot && mood === 'fainted' ? HOOT_FAINT : C.pal;
    var body = [], ec = P[C.eye], y = C.eyes, my = C.mouth;
    C.rows.forEach(function (row, ry) {
      row.split('').forEach(function (ch, x) {
        if (!P[ch]) return;
        var isBeacon = C.beacon && C.beacon.some(function (b) { return b[0] === x && b[1] === ry; });
        var isFlick = C.flick && ch === 'F' && ry < 2;
        // Hoot's feet get a side class so the patch's walk cycle can lift them in turn
        body.push(px(x, ry, P[ch], isBeacon ? 'beacon' : isFlick ? 'flick' : hoot && ry >= 10 ? (x < 6 ? 'ftl' : 'ftr') : ''));
      });
    });
    var eyes = [], mouth = [], extra = [], over = [];
    function cells(list, f, dst) { list.forEach(function (p) { (dst || over).push(px(p[0], p[1], f)); }); }
    if (hoot && mood === 'thirsty') { // droopy lids, pale chest, open beak, a sweat drop
      cells([[2, 3], [3, 3], [4, 3], [7, 3], [8, 3], [9, 3]], P.b);
      cells([2, 3, 4, 5, 6, 7, 8, 9].map(function (x) { return [x, 8]; }), '#e7c39b');
      cells([[5, 7], [6, 7]], P.k, mouth);
      extra.push('<g class="drop">' + px(12, 1, '#60a5fa') + px(12, 2, '#60a5fa') + px(11, 2, '#93c5fd') + '</g>');
    }
    if (hoot && mood === 'hurt') { // bruise beside and under the left eye, and half a cracked heart overhead
      cells([[1, 3], [2, 6], [3, 6], [4, 6]], '#a78bfa'); cells([[1, 4], [1, 5]], '#7c3aed');
      var crack = { '3,1': 1, '4,2': 1, '3,3': 1, '3,4': 1 }, outline = { '4,0': 1, '5,0': 1, '6,1': 1, '6,2': 1, '5,3': 1, '4,4': 1 }, hp = [];
      ['.XX.XX.', 'XXXXXXX', 'XXXXXXX', '.XXXXX.', '..XXX..', '...X...'].forEach(function (r, ry) {
        r.split('').forEach(function (ch, rx) {
          var k = rx + ',' + ry, f = crack[k] ? '#1a0f2e' : rx <= 3 || outline[k] ? '#f43f5e' : null;
          if (ch === 'X' && f) hp.push(px(8 / 3 + rx, ry - 14 / 3, f));
        });
      });
      // hflip: the patch mirrors him when he faces left; this keeps the filled half on the left
      extra.push('<g class="hflip"><g class="hbob">' + hp.join('') + '</g></g>');
    }
    [[3, -1], [8, 1]].forEach(function (e) {
      var x = e[0], side = e[1];
      if (hoot && mood === 'thirsty') eyes.push(px(x, y + 1, ec));
      else if (hoot && mood === 'hurt') eyes.push(px(x, y + 1, ec), px(x + side, y, P.b)); // pupil low under a drooping brown lid
      else if (hoot && mood === 'fainted') eyes.push(px(x - 1, y, ec), px(x + 1, y, ec), px(x, y + 1, ec), px(x - 1, y + 2, ec), px(x + 1, y + 2, ec));
      else if (mood === 'happy' || mood === 'cheer') eyes.push(px(x - 1, y + 1, ec), px(x, y, ec), px(x + 1, y + 1, ec));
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
    if (hoot && mood === 'fainted') { // an empty heart blinking overhead
      var eh = [];
      ['.XX.XX.', 'X..X..X', 'X.....X', '.X...X.', '..X.X..', '...X...'].forEach(function (r, ry) {
        r.split('').forEach(function (ch, rx) { if (ch === 'X') eh.push(px(8 / 3 + rx, ry - 14 / 3, '#f43f5e')); });
      });
      extra.push('<g class="beat">' + eh.join('') + '</g>');
    }
    if (mood === 'worried') extra.push('<g class="drop">' + px(12, 2, '#60a5fa') + px(12, 3, '#60a5fa') + '</g>');
    if (mood === 'gasp') extra.push('<g class="bang">' + px(12, -3, '#f59e0b') + px(12, -2, '#f59e0b') + px(12, 0, '#f59e0b') + '</g>');
    if (mood === 'sleep') extra.push('<g class="zz">' + [[10, -3], [11, -3], [12, -3], [11, -2], [10, -1], [11, -1], [12, -1]].map(function (p) { return px(p[0], p[1], 'var(--zz)'); }).join('') + '</g>');
    if (mood === 'cheer') extra.push('<g class="spark">' + [[-1, 2], [-2, 3], [0, 3], [-1, 4]].map(function (p) { return px(p[0], p[1], '#f59e0b'); }).join('') + '</g>' +
      '<g class="spark">' + [[12, 0], [11, 1], [13, 1], [12, 2]].map(function (p) { return px(p[0], p[1], '#f472b6'); }).join('') + '</g>');
    return '<svg class="sp crew ' + mood + (still ? ' still' : '') + '" data-who="' + who + '" data-mood="' + mood + '" style="--g:' + C.g + ';width:' + size + 'px;height:' + size + 'px" width="' + size + '" height="' + size + '" viewBox="-2 -4 16 16" aria-hidden="true"><g class="body"' + (hoot && mood === 'fainted' ? ' transform="rotate(-14 6 6)"' : '') + '>' + body.join('') + over.join('') +
      '<g class="eyes">' + eyes.join('') + '</g>' + mouth.join('') + '</g>' + extra.join('') + '</svg>';
  };

  /* ---------- mood rules (pure) ---------- */
  function allDone(items) { return items.length > 0 && items.every(function (i) { return i.status === 'done'; }); }
  function anyBlocked(items) { return items.some(function (i) { return i.status === 'blocked'; }); }

  /* Hoot on the Timesheet: worried while a timer has run too long, then by how this
     week's two bars stand (TU.weekHealth): fainted, hurt (hearts), thirsty (droplets), happy. */
  Crew.timesheetMood = function (h, longTimer) {
    if (longTimer) return 'worried';
    if (h.board.halves <= 1 || h.log.halves <= 1) return 'fainted';
    if (h.log.halves <= 4) return 'hurt';
    if (h.board.halves <= 4) return 'thirsty';
    return h.board.halves >= 8 && h.log.halves >= 8 ? 'happy' : 'idle';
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
    var still = s.still && !d.live; // a live slot never holds still
    return { html: Crew.svg(d.who, s.mood, d.size, still), sig: s.mood + (still ? ':still' : '') };
  }

  /* Markup for a mood slot; Crew.refresh() redraws it in place when a timer ends. */
  Crew.slotHTML = function (key, who, boardMood, size, live) {
    if (!Crew.enabled()) return '';
    info[key] = { who: who, mood: boardMood, size: size, live: live };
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

  /* ---------- Hoot's patch: a strip of night-time grass he walks across now and then ---------- */
  var SPRITE = 48; // Hoot's svg box in px: 3px per art pixel, 16 art pixels

  /* The next walk for a mood, or null when he just lies there. x, width and spriteW are px. */
  Crew.walkPlan = function (mood, x, width, spriteW, rand) {
    if (mood === 'fainted') return null;
    rand = rand || Math.random;
    var max = width - spriteW, to;
    if (mood === 'worried') to = x < max / 2 ? max * 0.7 + rand() * max * 0.3 : rand() * max * 0.3; // runs to the far side
    else {
      to = rand() * max;
      if (Math.abs(to - x) < 20) to = x < max / 2 ? Math.min(max, x + 20 + rand() * 40) : Math.max(0, x - 20 - rand() * 40);
    }
    to = Math.round(to);
    var speed = { thirsty: 18, hurt: 15, worried: 60 }[mood] || 30;
    return {
      to: to, ms: Math.round(Math.abs(to - x) / speed * 1000),
      rest: mood === 'hurt' ? 800 : 0,
      hop: mood === 'happy' && rand() < 0.5,
      next: Math.round(mood === 'worried' ? 3000 + rand() * 2000 : 20000 + rand() * 20000)
    };
  };

  function sq(x, y, f, cls, delay) {
    return '<rect' + (cls ? ' class="' + cls + '"' : '') + ' x="' + x + '" y="' + y + '" width="3" height="3" style="fill:' + f + (delay ? ';animation-delay:' + delay + 's' : '') + '"/>';
  }

  /* Scenery plus the walker holding Hoot's live slot. '' when the crew is off. */
  Crew.patchHTML = function (mood) {
    if (!Crew.enabled()) return '';
    var s = '<rect x="0" y="50" width="200" height="3" style="fill:#3fd176"/><rect x="0" y="53" width="200" height="3" style="fill:#14532d"/>';
    [[30, 9, '#fde68a', 0], [87, 18, '#cbd5ff', 0.5], [141, 8, '#cbd5ff', 1.1], [176, 21, '#fde68a', 0.8]].forEach(function (t) { s += sq(t[0], t[1], t[2], 'star', t[3]); });
    [24, 102, 171].forEach(function (gx) { s += sq(gx, 47, '#3fd176') + sq(gx + 3, 44, '#22c55e') + sq(gx + 6, 47, '#3fd176') + sq(gx + 3, 47, '#22c55e'); });
    s += sq(66, 47, '#22c55e') + sq(66, 44, '#f472b6'); // the one flower
    return '<svg class="patch-scene" aria-hidden="true" width="200" height="56" viewBox="0 0 200 56" shape-rendering="crispEdges">' + s + '</svg>' +
      '<span class="hoot-walker"><span class="hoot-face">' + Crew.slotHTML('hoot', 'hoot', mood, SPRITE, true) + '</span></span>';
  };

  /* The walker. Position, facing and any walk in progress live here, not in the DOM:
     the Timesheet re-renders the patch often, and each render calls Crew.walk() to pick up where he was. */
  var W = { x: 0, face: 1, nextAt: 0, mv: null }, wtimer = null, whost = null, wlisten = false;

  function paint(w, x) { W.x = x; w.style.transition = 'none'; w.style.transform = 'translateX(' + x + 'px)'; }
  function go(w, to, ms, limp) {
    void w.offsetWidth; // commit the painted start so the transition runs from it
    w.style.transition = 'transform ' + ms + 'ms linear'; w.style.transform = 'translateX(' + to + 'px)';
    w.classList.add('walking'); w.classList.toggle('limp', limp);
  }
  function halt(w) { w.classList.remove('walking', 'limp'); }
  function moodOf(w) { var s = w.querySelector('svg.sp'); return s && s.getAttribute('data-mood'); }

  // Runs the current walk from wherever the clock says he is: leg, rest (hurt), leg, arrival.
  function drive(w) {
    wtimer = null;
    if (!document.contains(w)) return;
    var m = W.mv, e = Date.now() - m.t0, half = m.rest ? m.ms / 2 : m.ms, mid = m.rest ? (m.from + m.to) / 2 : m.to, left;
    if (e < half) { paint(w, m.from + (mid - m.from) * e / half); left = half - e; go(w, mid, left, m.rest > 0); }
    else if (e < half + m.rest) { paint(w, mid); halt(w); left = half + m.rest - e; }
    else if (e < m.ms + m.rest) { paint(w, mid + (m.to - mid) * (e - half - m.rest) / (m.ms - half)); left = m.ms + m.rest - e; go(w, m.to, left, true); }
    else {
      paint(w, m.to); halt(w); W.mv = null; W.nextAt = Date.now() + m.next;
      if (m.hop) { w.classList.add('hop'); w.addEventListener('animationend', function () { w.classList.remove('hop'); }, { once: true }); }
      return later(w);
    }
    wtimer = setTimeout(function () { drive(w); }, left);
  }

  function start(w) {
    wtimer = null;
    if (!document.contains(w)) return;
    var p = Crew.walkPlan(moodOf(w), W.x, whost.clientWidth || 200, SPRITE);
    if (!p) return;
    W.face = p.to > W.x ? 1 : -1; w.firstChild.classList.toggle('left', W.face < 0);
    W.mv = { from: W.x, to: p.to, ms: p.ms, rest: p.rest, hop: p.hop, next: p.next, t0: Date.now() };
    drive(w);
  }

  function later(w) { wtimer = setTimeout(function () { start(w); }, Math.max(0, W.nextAt - Date.now())); }

  /* Call after the patch's markup is (re)written. One pending timer at most; a new call replaces it. */
  Crew.walk = function (host) {
    clearTimeout(wtimer); wtimer = null;
    var w = host && host.querySelector('.hoot-walker');
    if (!w) return;
    whost = host;
    if (!wlisten && typeof document !== 'undefined') {
      wlisten = true;
      document.addEventListener('visibilitychange', function () { if (whost) Crew.walk(whost); });
    }
    var still = moodOf(w) === 'fainted' || document.hidden || (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
    if (still && W.mv) { W.x = W.mv.to; W.mv = null; } // a walk cut short (tab hidden, he fainted) ends where it was heading
    paint(w, W.x);
    w.firstChild.classList.toggle('left', W.face < 0 && moodOf(w) !== 'fainted');
    if (still) return;
    if (W.mv) return drive(w);
    if (!W.nextAt) W.nextAt = Date.now() + 1500 + Math.random() * 1500;
    later(w);
  };

  if (typeof window !== 'undefined') window.Crew = Crew;
  if (typeof module !== 'undefined' && module.exports) module.exports = Crew;
})();
