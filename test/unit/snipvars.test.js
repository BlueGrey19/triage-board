// public/snipvars.js: {{name}} / {{name:default}} placeholders. Pure functions.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const SV = require('../../public/snipvars');

test('parse: names and defaults', () => {
  assert.deepEqual(SV.parse('a {{org_id}} b {{module:Deals}} c {{x:}} {{a.b-c}}'), [
    { name: 'org_id', def: null }, { name: 'module', def: 'Deals' }, { name: 'x', def: '' }, { name: 'a.b-c', def: null }
  ]);
  assert.deepEqual(SV.parse('{{u:https://x.com/a?b=1}}'), [{ name: 'u', def: 'https://x.com/a?b=1' }]);
});

test('parse: repeats are unique, in first-appearance order, first default wins', () => {
  assert.deepEqual(SV.parse('{{b:one}} {{a}} {{b:two}} {{a:late}} {{b}}'), [
    { name: 'b', def: 'one' }, { name: 'a', def: null }
  ]);
});

test('parse: invalid forms are plain text', () => {
  for (const s of ['{{ x }}', '{{}}', '{"a":{"b":1}}', '{{1abc}}', '{{a b}}', '{{a:b{c}}', '{{a:x\ny}}', '{x}', '{{a}']) {
    assert.deepEqual(SV.parse(s), [], s);
    assert.equal(SV.fill(s, { a: 'Z' }), s, s);
  }
});

test('fill: values replace every occurrence', () => {
  assert.equal(SV.fill('{{a}}-{{b:d}}-{{a}}', { a: '1', b: '2' }), '1-2-1');
});

test('fill: empty uses the first default, else keeps the original text', () => {
  assert.equal(SV.fill('{{m:Deals}} {{m:Other}} {{x}}', { m: '', x: '' }), 'Deals Deals {{x}}');
  assert.equal(SV.fill('{{m:Deals}} {{x}}', {}), 'Deals {{x}}');
  assert.equal(SV.fill('{{m:Deals}}', { m: 'Leads' }), 'Leads');
});

test('fill: values are inserted literally', () => {
  assert.equal(SV.fill('a {{x}} b', { x: '$& $1 $$ $`' }), 'a $& $1 $$ $` b');
});

test('fill: JSON and braces around placeholders survive', () => {
  assert.equal(SV.fill('{"a":{{n}}, "b":{"c":1}}', { n: '5' }), '{"a":5, "b":{"c":1}}');
});

test('split: round-trips to the original text', () => {
  const code = 'x {{a}} y {{b:z}}\n{"q":{"r":1}} {{ no }} {{a}}';
  const segs = SV.split(code);
  assert.equal(segs.map(s => s.ph ? s.raw : s.text).join(''), code);
  assert.equal(segs.filter(s => s.ph).length, 3);
  assert.deepEqual(segs.filter(s => s.ph).map(s => s.name), ['a', 'b', 'a']);
  assert.equal(SV.split('').length, 0);
});
