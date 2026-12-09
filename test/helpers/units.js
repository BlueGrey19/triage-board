// An in-memory units store (the same logic as the real ones) and a unit builder, for tests.
const path = require('path');
const { makeStore } = require(path.join(__dirname, '..', '..', 'lib', 'units.js'));

let n = 0;
// unit(['me', 'ipl'], { name: 'Code Red', char: { ... } }) -> a valid unit with its own character.
const unit = (members, o = {}) => {
  n++;
  return {
    id: 'u-' + String(n).padStart(8, '0'), name: 'Unit ' + n, members, createdBy: members[0], createdAt: '2026-01-01T00:00:00.000Z',
    char: { body: n % 10, color: 0, eyes: 'dots', hat: 'none', hatColor: null }, ...o
  };
};

function memUnits(units = []) {
  let text = JSON.stringify({ units }), v = 0;
  const store = makeStore({
    async load() { return { text, sha: 's' + v }; },
    async save(t, sha) { if (sha !== 's' + v) throw Object.assign(new Error('conflict'), { status: 409 }); text = t; v++; }
  });
  store.data = () => JSON.parse(text).units;
  return store;
}

module.exports = { unit, memUnits };
