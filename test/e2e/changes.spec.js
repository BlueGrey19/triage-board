// Change indicators: a dot on a shared project when someone else changed it, on the Race entry when a race starts,
// ends or changes leader. Local mode has one user ('me'), so another person's change is written into the shared
// board file the way the server stamps it (item.ch = { at, by }).
const fs = require('fs');
const path = require('path');
const { test, checks } = require('./helpers');

const item = (id, title, project, extra) => ({ id, title, project, group: '', note: '', prio: 'medium', status: 'open', createdAt: '2026-12-01T00:00:00.000Z', ...extra });
const REPO = 'matt/triage-shared-joint';
const plain = { body: 0, color: 0, eyes: 'dots', hat: 'none', hatColor: null };
const wait = async (ok, cond, what) => {
  for (let n = 0; n < 80; n++) { try { if (await cond()) return true; } catch (_) { /* not yet */ } await new Promise(r => setTimeout(r, 100)); }
  ok(false, 'timed out: ' + what); return false;
};
const open = async (browser, app, ok, width) => {
  const ctx = await browser.newContext({ viewport: { width: width || 1300, height: 900 }, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  page.on('pageerror', e => ok(false, 'page error: ' + e.message));
  await page.goto(app.baseURL);
  await page.waitForSelector('#whoName');
  return page;
};
const refresh = page => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

test.describe('change indicators', () => {
  test.use({ seed: {
    projects: ['Mine'], projectColors: {}, items: [item('i-ch-m1', 'Mine task', 'Mine')],
    shared: [{ name: 'Joint', repo: REPO }]
  } });

  test('shared project: dot for someone else, cleared on open with the item marked, never for my own change', async ({ browser, app }, testInfo) => {
    const { ok, done } = checks(testInfo);
    const dir = path.join(app.dataDir, 'shared', 'matt', 'triage-shared-joint');
    fs.mkdirSync(dir, { recursive: true });
    const write = items => fs.writeFileSync(path.join(dir, 'board.json'), JSON.stringify({ projects: ['Joint'], projectColors: {}, items, members: ['matt', 'me'] }));
    const j1 = item('i-ch-j1', 'Joint one', 'Joint'), j2 = item('i-ch-j2', 'Joint two', 'Joint');
    write([j1, j2]);
    const page = await open(browser, app, ok);
    await page.waitForSelector('#navProjects [data-v="Joint"]');
    const dot = page.locator('#navProjects [data-v="Joint"] .chg');
    ok(await dot.count() === 0, 'no dot before anything changed');
    ok(await page.locator('#navProjects [data-v="Mine"] .chg').count() === 0, 'never on a private project');

    // my own change through the app: no dot
    await page.evaluate(() => fetch('/api/s/matt/triage-shared-joint/items/i-ch-j2', { method: 'PATCH', headers: { 'X-Triage': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ prio: 'high' }) }));
    await refresh(page);
    await page.waitForSelector('.card[data-id="i-ch-j2"]', { state: 'attached' });
    await wait(ok, () => JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8')).items[1].ch, 'my change stamped');
    await refresh(page);
    await page.waitForTimeout(500);
    ok(await dot.count() === 0, 'my own change does not light the dot');

    // matt's change
    const at = new Date(Date.now() + 1000).toISOString();
    write([{ ...j1, title: 'Joint one (edited)', ch: { at, by: 'matt' } }, j2]);
    await refresh(page);
    await dot.waitFor({ timeout: 5000 });
    ok(await dot.getAttribute('aria-label') === 'New changes', 'dot has a label');

    // opening the project clears it and marks the changed item
    await page.click('#navProjects [data-v="Joint"]');
    await page.waitForSelector('.card[data-id="i-ch-j1"]');
    ok(await dot.count() === 0, 'dot gone once opened');
    const mark = page.locator('.card[data-id="i-ch-j1"] .tdot');
    ok(await mark.count() === 1 && await mark.getAttribute('title') === 'Changed by @matt', 'changed item is marked, says who');
    ok(await page.locator('.card[data-id="i-ch-j2"] .tdot').count() === 0, 'the item I changed is not marked');
    const own = () => JSON.parse(fs.readFileSync(path.join(app.dataDir, 'board.json'), 'utf8'));
    ok(await wait(ok, () => own().seen && own().seen[REPO] === at, 'seen saved on my own board'), 'seen is stored on my own board');

    // a change that arrives while I'm looking does not light the dot
    write([{ ...j1, title: 'Joint one (edited)', ch: { at, by: 'matt' } }, { ...j2, ch: { at: new Date(Date.now() + 2000).toISOString(), by: 'matt' } }]);
    await refresh(page);
    await page.waitForSelector('.card[data-id="i-ch-j2"] .tdot', { timeout: 5000 });
    await page.click('#navBoard');
    await page.waitForTimeout(300);
    ok(await dot.count() === 0, 'seen up to date after viewing');

    // next visit: highlights are gone
    await page.click('#navProjects [data-v="Joint"]');
    await page.waitForSelector('.card[data-id="i-ch-j1"]');
    ok(await page.locator('.card .tdot').count() === 0, 'highlight is gone on the next visit');
    done();
  });

  test.describe('race', () => {
    test.use({ serverEnv: { ADMIN_USERS: '' } });
    test('Race dot: a race event lights it for a non-admin, opening Race clears it', async ({ browser, app }, testInfo) => {
      const { ok, done } = checks(testInfo);
      const file = path.join(app.dataDir, 'units.json');
      const units = [{ id: 'u-e2e00001', name: 'Alpha', members: ['me'], createdBy: 'me', createdAt: '2026-12-01T00:00:00.000Z', char: plain }];
      const race = events => ({ current: 'r-e2e00001', updatedAt: new Date().toISOString(), events, list: [{ id: 'r-e2e00001', name: 'Race', year: 2026, startedAt: '2026-01-01T00:00:00.000Z', from: '2026-01-01T00:00:00.000Z', endedAt: null, records: {}, final: null }] });
      fs.writeFileSync(file, JSON.stringify({ units, people: { me: 'se' } }));
      const page = await open(browser, app, ok);
      await page.waitForSelector('#navRace', { state: 'visible' });
      const dot = page.locator('#navRace .chg');
      ok(await dot.isHidden(), 'no dot with no race');
      fs.writeFileSync(file, JSON.stringify({ units, people: { me: 'se' }, race: race([{ at: new Date().toISOString(), kind: 'start' }]) }));
      await refresh(page);
      await dot.waitFor({ state: 'visible', timeout: 5000 });
      ok(await dot.getAttribute('aria-label') === 'New race activity', 'dot has a label');
      await page.click('#navRace');
      await page.waitForSelector('#raceView:not([hidden])');
      await dot.waitFor({ state: 'hidden' });
      await page.click('#navBoard');
      await page.waitForTimeout(500);
      ok(await dot.isHidden(), 'stays cleared after leaving the Race page');
      const own = () => JSON.parse(fs.readFileSync(path.join(app.dataDir, 'board.json'), 'utf8'));
      await wait(ok, () => own().seen && own().seen.race, 'seen.race saved');

      // the race ends: lit again
      fs.writeFileSync(file, JSON.stringify({ units, people: { me: 'se' }, race: race([{ at: new Date().toISOString(), kind: 'start' }, { at: new Date(Date.now() + 5000).toISOString(), kind: 'end' }]) }));
      await refresh(page);
      await dot.waitFor({ state: 'visible', timeout: 5000 });
      // phone layout: the dot is there too
      await page.setViewportSize({ width: 400, height: 800 });
      await page.click('#menuBtn');
      const box = await dot.boundingBox();
      ok(box && box.width === 8 && box.x >= 0 && box.x + box.width <= 400, 'phone layout: an 8px dot inside the menu (not stretched by the svg rule)');
      done();
    });
  });
});
