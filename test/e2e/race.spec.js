// Race (#55): the Race page (track, standings, carried-in hours, phone layout) and "Hours before Triage Board" in Settings.
// Local mode: I am 'me' (the Admin unless the server runs with ADMIN_USERS=).
const fs = require('fs');
const path = require('path');
const { test, checks } = require('./helpers');

const item = (id, title, project, time) => ({ id, title, project, group: '', note: '', prio: 'medium', status: 'open', createdAt: '2026-12-01T00:00:00.000Z', ...(time ? { time } : {}) });
const plain = { body: 0, color: 0, eyes: 'dots', hat: 'none', hatColor: null };
const readJ = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const NOW = new Date().toISOString();
const unit = (id, name, members, body) => ({ id, name, members, createdBy: members[0], createdAt: '2026-12-01T00:00:00.000Z', char: { ...plain, body } });
const wait = async (ok, cond, what) => {
  for (let n = 0; n < 80; n++) { try { if (cond()) return true; } catch (_) { /* not yet */ } await new Promise(r => setTimeout(r, 100)); }
  ok(false, 'timed out: ' + what); return false;
};
const open = async (browser, app, ok, sel, width, url) => {
  const ctx = await browser.newContext({ viewport: { width: width || 1300, height: 900 } });
  const page = await ctx.newPage();
  page.on('pageerror', e => ok(false, 'page error: ' + e.message));
  await page.goto(app.baseURL + (url || ''));
  await page.waitForSelector(sel || '#whoName');
  return page;
};
const settings = async (page, name) => {
  await page.click('[data-nav="project"][data-v="' + name + '"]');
  await page.click('[data-settings]');
  await page.waitForSelector('#psBg.open');
};

test.use({ seed: { projects: ['Plan'], projectColors: {}, items: [item('i-rc-p1', 'Plan task', 'Plan')] } });

test.describe('race', () => {
  test('standings: order, You badge, gold rank, carried-in line, phone layout', async ({ browser, app }, testInfo) => {
    const { ok, done } = checks(testInfo);
    // Alpha (me): a closed project with 30 h logged + 10 h before Triage Board = 40 h. Beta (ipl) already has 50 h.
    fs.writeFileSync(path.join(app.dataDir, 'archive.json'), JSON.stringify({
      items: [item('i-rc-a1', 'Done thing', 'Shipped', [{ id: 't-rc-1', day: '2026-01-06', mins: 1080 }, { id: 't-rc-2', day: '2026-01-07', mins: 720 }])],
      projects: [{ name: 'Shipped', color: '', closedAt: NOW, past: { mins: 600, note: 'old tool' } }]
    }));
    fs.writeFileSync(path.join(app.dataDir, 'units.json'), JSON.stringify({
      units: [unit('u-e2e00001', 'Alpha', ['me'], 1), unit('u-e2e00002', 'Beta', ['ipl'], 2)], people: { ipl: 'se' },
      race: { updatedAt: NOW, years: { [new Date().getFullYear()]: { 'ipl/Big': { name: 'Big', owner: 'ipl', unit: 'u-e2e00002', closedAt: NOW, past: 0, hours: { ipl: 3000 } } } } }
    }));
    const page = await open(browser, app, ok, '#whoName', 1300, '/#race');
    await page.waitForSelector('.rc-tr:not(.rc-th)');
    ok(await page.locator('#navRace').isVisible(), 'Race in the nav');
    await page.waitForFunction(() => document.querySelectorAll('.rc-tr.mine .rc-pn').length && document.querySelector('.rc-tr.mine .rc-pn').textContent === '0.4');
    ok(await page.textContent('#raceTitle') === 'Race ' + new Date().getFullYear(), 'title has the year');
    ok(/Updated/.test(await page.textContent('#raceUpd')), 'updated label');
    const names = await page.locator('.rc-tr:not(.rc-th) .rc-name').allTextContents();
    ok(names.join() === 'Beta,Alpha', 'Beta leads: ' + names);
    const row = n => page.locator('.rc-tr:not(.rc-th)').nth(n);
    ok(await row(0).locator('.rc-rank').textContent() === '1' && await row(0).locator('.rc-rank.lead').count() === 1, 'rank 1 is gold');
    ok(await row(1).locator('.rc-rank').textContent() === '2' && await row(1).locator('.rc-rank.lead').count() === 0, 'rank 2 is not');
    ok(await row(1).locator('.rc-you').count() === 1 && await row(0).locator('.rc-you').count() === 0, 'You badge on my unit only');
    ok(/incl\. 10 h carried in/.test(await row(1).textContent()) && !/carried in/.test(await row(0).textContent()), 'carried-in line only where it applies');
    ok(await row(1).locator('.rc-w').nth(1).textContent().then(t => /^40 h/.test(t)), '40 h');
    ok(await row(0).locator('.rc-pn').textContent() === '0.5', 'Beta 0.5 points');
    ok(await page.locator('.rc-lane').count() === 2 && await page.locator('.rc-lane.mine').count() === 1, 'a lane per unit, mine marked');
    const left = async n => Number((await page.locator('.rc-run').nth(n).getAttribute('style')).match(/left:([\d.]+)%/)[1]);
    ok(await left(0) === 90 && await left(1) === 72, 'leader at 90%, Alpha at 40/50 of it: ' + await left(0) + ' ' + await left(1));
    const box = await page.locator('.rc-run svg').first().boundingBox();
    ok(Math.round(box.width) === 48, 'sprite is 48px wide, not shrunk by the global svg rule');
    ok(await row(0).locator('.rc-sub').isHidden() && await page.locator('.rc-th').isVisible(), 'wide layout: header, no sub line');
    await page.setViewportSize({ width: 400, height: 900 });
    ok(await row(1).locator('.rc-sub').isVisible() && await page.locator('.rc-th').isHidden() && await row(1).locator('.rc-w').first().isHidden(), 'phone layout: sub line, 3 columns');
    ok(/40 h \(incl\. 10 h carried in\)/.test(await row(1).locator('.rc-sub').textContent()), 'phone sub line');
    ok(await page.locator('.rc-lab-c').first().isVisible(), 'phone lane label');
    done();
  });

  test('no unit: the join note shows and nobody has points', async ({ browser, app }, testInfo) => {
    const { ok, done } = checks(testInfo);
    fs.writeFileSync(path.join(app.dataDir, 'units.json'), JSON.stringify({ units: [unit('u-e2e00002', 'Beta', ['ipl'], 2)], people: { ipl: 'se' } }));
    const page = await open(browser, app, ok, '#whoName', 1300, '/#race');
    await page.waitForSelector('.rc-lane');
    ok(await page.locator('#raceNote').isVisible() && /Join a unit to race/.test(await page.textContent('#raceNote')), 'join a unit note');
    ok(/Not updated yet/.test(await page.textContent('#raceUpd')), 'not updated yet');
    ok(await page.locator('.rc-empty').isVisible() && await page.locator('.rc-rank').first().textContent() === '-', 'nobody has points: empty note, no ranks');
    done();
  });

  test('hours before Triage Board: SE and Admin set them, and they carry into the race when the project closes', async ({ browser, app }, testInfo) => {
    const { ok, done } = checks(testInfo);
    fs.writeFileSync(path.join(app.dataDir, 'units.json'), JSON.stringify({ units: [unit('u-e2e00001', 'Alpha', ['me'], 1)], people: {} }));
    const page = await open(browser, app, ok, '.card[data-id="i-rc-p1"]');
    await settings(page, 'Plan');
    ok(await page.locator('#psPastH').isVisible() && /before you started using Triage Board/.test(await page.textContent('#psBody')), 'field and hint for the Admin');
    await page.fill('#psPastH', '10');
    await page.fill('#psPastNote', 'old tool');
    await page.click('#psPastSave');
    await wait(ok, () => { const b = readJ(path.join(app.dataDir, 'board.json')); return b.projectPast && b.projectPast.Plan.mins === 600; }, 'past hours saved');
    ok(await page.inputValue('#psPastH') === '10', 'field keeps the value');
    await page.click('#psClose');
    await page.click('#cOk');
    await wait(ok, () => readJ(path.join(app.dataDir, 'archive.json')).projects[0].past.mins === 600, 'past moved to the archive record');
    await page.click('#navRace');
    await page.waitForFunction(() => /1 project/.test((document.querySelector('.rc-tr.mine .rc-sub') || {}).textContent || ''));
    ok(/incl\. 10 h carried in/.test(await page.textContent('.rc-tr.mine')), 'carried in shows after closing');
    ok(await page.textContent('.rc-tr.mine .rc-pn') === '0.1', '0.1 points');
    done();
  });

  test.describe('as an Agent', () => {
    test.use({ serverEnv: { ADMIN_USERS: '' } });
    test('the hours field is hidden', async ({ browser, app }, testInfo) => {
      const { ok, done } = checks(testInfo);
      fs.writeFileSync(path.join(app.dataDir, 'units.json'), JSON.stringify({ units: [unit('u-e2e00001', 'Alpha', ['me'], 1)], people: { me: 'agent' } }));
      const page = await open(browser, app, ok, '.card[data-id="i-rc-p1"]');
      await settings(page, 'Plan');
      ok(await page.locator('#psPastH').count() === 0 && !/Hours before/.test(await page.textContent('#psBody')), 'no hours field for an Agent');
      done();
    });
  });
});
