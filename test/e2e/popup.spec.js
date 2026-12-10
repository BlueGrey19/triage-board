// The item popup always fits the screen (header + footer stay, the middle scrolls) and lists only the latest 5 time entries.
const { test, checks } = require('./helpers');

const time = Array.from({ length: 12 }, (_, i) => ({ id: 't-pp-' + i, day: '2026-11-' + String(10 + i).padStart(2, '0'), mins: 10 + i }));
const items = [{ id: 'i-pp-1', title: 'Busy task', project: 'Alpha', group: '', note: 'Notes', prio: 'medium', status: 'open', createdAt: '2026-11-01T00:00:00.000Z', time }];

test.describe('item popup', () => {
  test.use({ seed: { projects: ['Alpha'], projectColors: {}, items } });

  for (const vp of [{ width: 1300, height: 700 }, { width: 390, height: 640 }]) {
    test('fits the viewport with many time entries at ' + vp.width, async ({ browser, app }, testInfo) => {
      const { ok, done } = checks(testInfo);
      const ctx = await browser.newContext({ viewport: vp, timezoneId: 'UTC' });
      const page = await ctx.newPage();
      await page.goto(app.baseURL);
      await page.waitForSelector('#board .card');
      await page.click('.card[aria-label="Busy task"]');
      await page.waitForSelector('#detail #timeSec');
      const inView = async sel => { const b = await page.locator(sel).boundingBox(); return !!b && b.y >= 0 && b.y + b.height <= vp.height; };
      ok(await inView('#detail .d-foot [data-dact="edit"]') && await inView('#detail .d-foot [data-dact="del"]'), 'footer buttons visible');
      ok(await inView('#detail .d-status button[data-s="open"]'), 'status buttons visible');
      ok(await inView('#detail'), 'dialog fits the viewport');
      // 12 entries, latest 5 shown (the Earlier fold counts too), toggle works
      const shown = () => page.locator('#timeSec .te').count();
      ok(await shown() === 5, 'shows 5, got ' + await shown());
      ok((await page.locator('#timeSec .te-more').textContent()) === 'Show all (12)', 'Show all (12)');
      await page.click('#timeSec .te-more');
      ok(await shown() === 12 && (await page.locator('#timeSec .te-more').textContent()) === 'Show less', 'all 12 + Show less');
      ok(await inView('#detail .d-foot [data-dact="edit"]'), 'footer still visible when expanded');
      await page.click('#timeSec .te-more');
      ok(await shown() === 5, 'back to 5');
      await ctx.close();
      done();
    });
  }
});
