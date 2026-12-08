// public/mascot.js: the crew's mood rules and sprite markup (no browser needed).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Crew = require('../../public/mascot.js');

const it = (...statuses) => statuses.map(status => ({ status }));

test('boardMood: empty board is idle', () => {
  assert.equal(Crew.boardMood([]), 'idle');
});

test('boardMood: everything done cheers', () => {
  assert.equal(Crew.boardMood(it('done')), 'cheer');
  assert.equal(Crew.boardMood(it('done', 'done', 'done')), 'cheer');
});

test('boardMood: any Blocked item worries Blip', () => {
  assert.equal(Crew.boardMood(it('open', 'blocked')), 'worried');
  assert.equal(Crew.boardMood(it('done', 'done', 'done', 'done', 'blocked')), 'worried');
});

test('boardMood: an open Critical item on its own does not worry Blip', () => {
  const items = [{ status: 'open', prio: 'critical' }, { status: 'doing', prio: 'critical' }];
  assert.equal(Crew.boardMood(items), 'idle');
});

test('boardMood: happy only above 75% done', () => {
  assert.equal(Crew.boardMood(it('done', 'done', 'done', 'open')), 'idle'); // exactly 75%
  assert.equal(Crew.boardMood(it('done', 'done', 'done', 'done', 'open')), 'happy'); // 80%
  assert.equal(Crew.boardMood(it('done', 'open', 'open', 'open')), 'idle');
});

test('bandMood: all done cheers, Blocked worries, otherwise the default', () => {
  assert.equal(Crew.bandMood(it('done', 'done'), 'siren'), 'cheer');
  assert.equal(Crew.bandMood(it('open', 'blocked'), 'ember'), 'worried');
  assert.equal(Crew.bandMood(it('open', 'doing'), 'siren'), 'idle');
  assert.equal(Crew.bandMood(it('open'), 'mint'), 'idle');
});

test('bandMood: empty band uses the default, and Drift sleeps', () => {
  assert.equal(Crew.bandMood([], 'siren'), 'idle');
  assert.equal(Crew.bandMood([], 'drift'), 'sleep');
  assert.equal(Crew.bandMood(it('open'), 'drift'), 'sleep');
  assert.equal(Crew.bandMood(it('done'), 'drift'), 'cheer');
  assert.equal(Crew.bandMood(it('blocked'), 'drift'), 'worried');
});

test('BAND maps the four priorities to their crew members', () => {
  assert.deepEqual(Crew.BAND, { critical: 'siren', high: 'ember', medium: 'mint', low: 'drift' });
});

test('svg: marked up for every member and mood', () => {
  for (const who of ['blip', 'blipo', 'siren', 'ember', 'mint', 'drift']) {
    for (const mood of Crew.MOODS) {
      const s = Crew.svg(who, mood, 30, false);
      assert.match(s, /^<svg /);
      assert.match(s, /aria-hidden="true"/);
      assert.match(s, new RegExp('class="sp crew ' + mood + '"'));
      assert.match(s, new RegExp('data-who="' + who + '"'));
      assert.match(s, new RegExp('data-mood="' + mood + '"'));
      assert.match(s, /width="30" height="30"/);
      assert.ok(s.endsWith('</svg>'));
    }
  }
});

test('svg: still adds the still class', () => {
  assert.match(Crew.svg('blip', 'idle', 20, true), /class="sp crew idle still"/);
  assert.doesNotMatch(Crew.svg('blip', 'idle', 20, false), /still/);
});

test('enabled: defaults to on when there is no storage', () => {
  assert.equal(Crew.enabled(), true);
});

test('reactions: overlapping reactions each settle to still on a timer', async () => {
  const saved = Crew.ANIM;
  Crew.ANIM = 60;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const state = key => (Crew.slotHTML(key, 'blip', 'idle', 10).match(/data-sig="([^"]+)"/) || [])[1];
  // Each wake re-reads the slots, like Crew.refresh() does in the browser.
  const seen = {};
  Crew.onWake(() => { seen.ra = state('ra'); seen.rb = state('rb'); });
  state('ra'); state('rb');
  await wait(90); // first appearance has settled
  Crew.react('ra', 'cheer');
  assert.equal(state('ra'), 'cheer');
  await wait(30);
  Crew.react('rb', 'gasp'); // ends ~30ms after ra's reaction
  assert.equal(state('rb'), 'gasp');
  await wait(160);
  // Only the wake timer has looked since, so this proves rb's end was scheduled.
  assert.equal(seen.ra, 'idle:still');
  assert.equal(seen.rb, 'idle:still');
  Crew.ANIM = saved;
});

test('timesheetMood: Hoot', () => {
  const h = (b, l) => ({ board: { halves: b }, log: { halves: l } });
  assert.equal(Crew.timesheetMood(h(10, 10), false), 'happy');
  assert.equal(Crew.timesheetMood(h(10, 10), true), 'worried');
  assert.equal(Crew.timesheetMood(h(0, 0), true), 'worried');
  assert.equal(Crew.timesheetMood(h(1, 10), false), 'fainted');
  assert.equal(Crew.timesheetMood(h(10, 1), false), 'fainted');
  assert.equal(Crew.timesheetMood(h(3, 3), false), 'hurt'); // hurt beats thirsty
  assert.equal(Crew.timesheetMood(h(3, 5), false), 'thirsty');
  assert.equal(Crew.timesheetMood(h(7, 9), false), 'idle');
  assert.equal(Crew.timesheetMood(h(8, 8), false), 'happy');
});

test('svg: Hoot draws every mood and has no mouth pixels', () => {
  for (const mood of Crew.MOODS) {
    const s = Crew.svg('hoot', mood, 30, false);
    assert.match(s, /data-who="hoot"/);
    assert.doesNotMatch(s, /NaN|undefined/);
  }
  // The beak row stays as drawn: nothing dark painted over it in idle.
  const idle = Crew.svg('hoot', 'idle', 30, false);
  assert.doesNotMatch(idle, /x="5" y="null"/);
});
