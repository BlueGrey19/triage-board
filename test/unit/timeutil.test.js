// public/timeutil.js: duration parsing and formatting, rounding, weeks. Pure functions.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const TU = require('../../public/timeutil');

test('parseDuration: the accepted formats', () => {
  const cases = {
    '90': 90, '5': 5, '1h30': 90, '1h 30m': 90, '1h30m': 90, '1 h 30 m': 90, '1.5h': 90, '1,5h': 90, '1:30': 90, '0:45': 45,
    '45m': 45, '45 min': 45, '45 minutes': 45, '2h': 120, '2 hours': 120, '2hr': 120, '0.25h': 15, '  1H30  ': 90,
    '24h': 1440, '1440': 1440, '23:59': 1439, '1h05': 65
  };
  for (const [input, mins] of Object.entries(cases)) assert.equal(TU.parseDuration(input), mins, JSON.stringify(input));
});

test('parseDuration: anything else is null', () => {
  for (const bad of ['', '   ', 'abc', '0', '0m', '0h', '-5', '1h75', '1:75', '25h', '1441', '1.5', 'h', '1h30x', '1h 90m', '1..5h', '12:', ':30', '1h-30', null, undefined, 90, {}]) {
    assert.equal(TU.parseDuration(bad), null, JSON.stringify(bad));
  }
});

test('fmtMins', () => {
  assert.equal(TU.fmtMins(135), '2h 15m');
  assert.equal(TU.fmtMins(45), '45m');
  assert.equal(TU.fmtMins(120), '2h');
  assert.equal(TU.fmtMins(60), '1h');
  assert.equal(TU.fmtMins(1), '1m');
  assert.equal(TU.fmtMins(0), '0m');
  assert.equal(TU.fmtMins(1440), '24h');
  assert.equal(TU.fmtMins(1600), '26h 40m');
});

test('roundUp15', () => {
  assert.deepEqual([1, 14, 15, 16, 29, 30, 31, 45, 46, 60, 61, 1440].map(TU.roundUp15), [15, 15, 15, 30, 30, 30, 45, 45, 60, 60, 75, 1440]);
});

test('localDay and weekStart (Monday to Sunday, local time)', () => {
  // 2026-11-23 is a Monday
  assert.equal(TU.localDay(new Date(2026, 10, 24, 23, 59)), '2026-11-24');
  assert.equal(TU.localDay(new Date(2026, 0, 5, 0, 0)), '2026-01-05');
  assert.equal(TU.weekStart(new Date(2026, 10, 23, 0, 0)), '2026-11-23');   // Monday itself
  assert.equal(TU.weekStart(new Date(2026, 10, 25, 12, 0)), '2026-11-23');  // Wednesday
  assert.equal(TU.weekStart(new Date(2026, 10, 29, 23, 59)), '2026-11-23'); // Sunday night is still that week
  assert.equal(TU.weekStart(new Date(2026, 10, 30, 0, 0)), '2026-11-30');   // Monday morning starts the next
  // month boundary: Wed 1 Apr 2026 belongs to the week of Mon 30 Mar
  assert.equal(TU.weekStart(new Date(2026, 3, 1)), '2026-03-30');
  // year boundary: Fri 1 Jan 2027 belongs to the week of Mon 28 Dec 2026
  assert.equal(TU.weekStart(new Date(2027, 0, 1)), '2026-12-28');
  assert.equal(TU.weekStart(new Date(2024, 2, 3)), '2024-02-26');           // leap year: Sun 3 Mar 2024
  assert.equal(TU.weekStart('2026-11-29'), '2026-11-23');                   // a day string works too
});

test('addDays crosses months and years', () => {
  assert.equal(TU.addDays('2026-11-23', 6), '2026-11-29');
  assert.equal(TU.addDays('2026-11-30', 1), '2026-12-01');
  assert.equal(TU.addDays('2026-12-28', 7), '2027-01-04');
  assert.equal(TU.addDays('2026-03-02', -7), '2026-02-23');
});

test('dayLabel and fmtClock', () => {
  assert.equal(TU.dayLabel('2026-11-24'), 'Tue 24 Nov');
  assert.equal(TU.dayLabel('2026-01-01'), 'Thu 1 Jan');
  assert.equal(TU.dowShort('2026-11-29'), 'Sun');
  assert.equal(TU.fmtClock(0), '0:00');
  assert.equal(TU.fmtClock(42), '0:42');
  assert.equal(TU.fmtClock(754), '12:34');
  assert.equal(TU.fmtClock(3725), '1:02:05');
});
