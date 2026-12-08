// lib/model.js, time tracking: time entries and the running timer.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const m = require('../../lib/model');

const { sanitizeTimeEntry, sanitizeItem, normalizeBoard, TIME_ID_RE } = m;

test('sanitizeTimeEntry: a valid entry, with a good client id kept', () => {
  const e = sanitizeTimeEntry({ id: 't-abc-123', day: '2026-11-24', mins: 90, note: '  Call with\nclient ', start: '2026-11-24T09:00:00Z' }, null);
  assert.deepEqual(e, { id: 't-abc-123', day: '2026-11-24', mins: 90, note: 'Call with client', start: '2026-11-24T09:00:00.000Z' });
});

test('sanitizeTimeEntry: a bad or missing id is replaced; no note/start keys when empty', () => {
  const e = sanitizeTimeEntry({ id: 'nope', day: '2026-11-24', mins: 5, note: '   ', start: 'not a date' }, null);
  assert.match(e.id, TIME_ID_RE);
  assert.deepEqual(Object.keys(e), ['id', 'day', 'mins']);
});

test('sanitizeTimeEntry: day and mins must be valid', () => {
  const ok = { day: '2026-11-24', mins: 10 };
  assert.ok(sanitizeTimeEntry(ok, null));
  for (const day of [undefined, '', '2026-13-01', '2026-02-30', '24/11/2026', '2026-11-24T00:00', 20261124]) {
    assert.equal(sanitizeTimeEntry({ ...ok, day }, null), null, 'day ' + day);
  }
  for (const mins of [undefined, 0, -1, 1441, 1.5, '90', NaN, null]) {
    assert.equal(sanitizeTimeEntry({ ...ok, mins }, null), null, 'mins ' + mins);
  }
  assert.ok(sanitizeTimeEntry({ ...ok, mins: 1440 }, null));
  assert.ok(sanitizeTimeEntry({ ...ok, day: '2024-02-29' }, null)); // leap day
});

test('sanitizeTimeEntry: the note is cut at 200 characters', () => {
  assert.equal(sanitizeTimeEntry({ day: '2026-11-24', mins: 5, note: 'x'.repeat(500) }, null).note.length, 200);
});

test('sanitizeTimeEntry: editing changes only the fields sent; id and start never change', () => {
  const cur = { id: 't-a-b', day: '2026-11-24', mins: 30, note: 'old', start: '2026-11-24T09:00:00.000Z' };
  assert.deepEqual(sanitizeTimeEntry({ mins: 45 }, cur), { ...cur, mins: 45 });
  assert.deepEqual(sanitizeTimeEntry({ day: '2026-11-25' }, cur), { ...cur, day: '2026-11-25' });
  assert.deepEqual(sanitizeTimeEntry({ note: '' }, cur), { id: 't-a-b', day: '2026-11-24', mins: 30, start: cur.start });
  assert.deepEqual(sanitizeTimeEntry({ id: 't-x-y', start: '2020-01-01T00:00:00Z' }, cur), cur);
  assert.equal(sanitizeTimeEntry({ mins: 0 }, cur), null);
  assert.equal(sanitizeTimeEntry({ day: 'soon' }, cur), null);
  assert.deepEqual(cur, { id: 't-a-b', day: '2026-11-24', mins: 30, note: 'old', start: '2026-11-24T09:00:00.000Z' }, 'input untouched');
});

test('sanitizeItem: time comes only through the time routes', () => {
  const entries = [{ id: 't-a-b', day: '2026-11-24', mins: 30 }];
  const existing = sanitizeItem({ id: 'i-a-b', title: 'T' }, null);
  existing.time = entries;
  // a PATCH body with a time field: ignored, existing entries kept
  const patched = sanitizeItem({ title: 'T2', time: [{ id: 't-evil-1', day: '2026-01-01', mins: 999 }] }, existing);
  assert.equal(patched.title, 'T2');
  assert.deepEqual(patched.time, entries);
  assert.deepEqual(sanitizeItem({ time: [] }, existing).time, entries);
  // a new item can't bring entries either
  assert.equal('time' in sanitizeItem({ title: 'New', time: [{ id: 't-a-b', day: '2026-11-24', mins: 5 }] }, null), false);
});

test('normalizeBoard: a valid timer is kept, an invalid one dropped', () => {
  const items = [{ id: 'i-a-b', title: 'A' }];
  const good = { item: 'i-a-b', start: '2026-11-24T09:00:00.000Z', id: 't-a-b' };
  assert.deepEqual(normalizeBoard({ projects: [], items, timer: good }).timer, good);
  // start is normalised to an ISO string
  assert.equal(normalizeBoard({ items, timer: { ...good, start: '2026-11-24T10:00:00+01:00' } }).timer.start, '2026-11-24T09:00:00.000Z');
  const bad = [
    null, 'x', 5, {}, { ...good, item: '' }, { ...good, item: 7 }, { ...good, item: 'i-gone-1' }, // item missing from the board
    { ...good, id: 'x' }, { ...good, id: undefined }, { ...good, start: 'yesterday' }, { ...good, start: undefined }
  ];
  bad.forEach(timer => assert.equal('timer' in normalizeBoard({ items, timer }), false, JSON.stringify(timer)));
});

test('normalizeBoard: old boards (no timer, no time) load unchanged', () => {
  const old = { projects: ['P'], projectColors: {}, items: [{ id: 'i-a-b', title: 'A', project: 'P' }], updatedAt: null };
  const before = JSON.stringify(old);
  const b = normalizeBoard(JSON.parse(before));
  assert.equal('timer' in b, false);
  assert.equal('time' in b.items[0], false);
  assert.deepEqual(b.items, old.items);
  assert.equal('timer' in normalizeBoard(null), false);
});

test('normalizeBoard: coTicks keeps only valid days, projects and minutes; companyLog is dropped', () => {
  assert.deepEqual(normalizeBoard({ items: [] }).coTicks, {});
  assert.deepEqual(normalizeBoard({ items: [], coTicks: [1] }).coTicks, {});
  assert.equal('companyLog' in normalizeBoard({ items: [], companyLog: { '2026-12-07': 60 } }), false);
  const long = 'x'.repeat(201);
  const b = normalizeBoard({ items: [], coTicks: {
    '2026-12-07': { Alpha: 360, ' Beta ': 15, '': 30, '  ': 30, [long]: 30, Zero: 0, Big: 1441, Frac: 1.5, Str: '60', Max: 1440 },
    '2026-02-30': { Alpha: 60 }, x: { Alpha: 60 }, '2026-12-08': { Zero: 0 }, '2026-12-09': [5], '2026-12-10': 7 } });
  assert.deepEqual(b.coTicks, { '2026-12-07': { Alpha: 360, Beta: 15, Max: 1440 } });
});
