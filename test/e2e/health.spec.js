// Hoot's health on the Timesheet: droplets (board time) and hearts (hours logged in the company
// system) for the current week, his mood, the nudge, and the company-system row.
const fs = require('fs');
const path = require('path');
const { test, checks } = require('./helpers');

const NOW = new Date('2026-12-09T09:00:00Z'); // a Wednesday; its week is Mon 7 - Sun 13 Dec 2026
const item = (id, title, project, extra) => Object.assign(
  { id, title, project, group: '', note: '', prio: 'medium', status: 'open', createdAt: '2026-12-01T00:00:00.000Z' }, extra || {});

test.describe('health', () => {
  // Board: Mon 6h, Tue 3h. Company system: Mon 2h only.
  test.use({ seed: { projects: ['Alpha'], projectColors: {}, companyLog: { '2026-12-07': 120 }, items: [
    item('i-hh-aaa1', 'Alpha task', 'Alpha', { time: [
      { id: 't-hh-0001', day: '2026-12-07', mins: 360, cat: 'Build' },
      { id: 't-hh-0002', day: '2026-12-08', mins: 180, cat: 'Build' }
    ] })
  ] } });

  test('bars, mood, nudge and the company row', async ({ browser, app }, testInfo) => {
    const { ok, done } = checks(testInfo);
    const ctx = await browser.newContext({ viewport: { width: 1300, height: 900 }, colorScheme: 'light', timezoneId: 'UTC' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const disk = () => JSON.parse(fs.readFileSync(path.join(app.dataDir, 'board.json'), 'utf8'));
    const saved = () => page.waitForFunction(() => document.querySelector('#boardView [data-sync]').dataset.state === 'ok', null, { timeout: 15000 });
    await page.clock.install({ time: NOW });
    await page.goto(app.baseURL);
    await page.waitForSelector('#board .card');
    await page.clock.pauseAt(new Date(NOW.getTime() + 60000));
    await page.click('#navTimesheet');
    await page.waitForSelector('#tsBody .ts-table');

    const label = kind => page.getAttribute('#tsHealth svg[aria-label^="' + kind + '"]', 'aria-label');
    const mood = () => page.getAttribute('#tsHoot svg.sp', 'data-mood');
    const nudge = async () => ((await page.locator('#tsHealth .ts-nudge').textContent()) || '').trim();
    const nums = () => page.locator('#tsHealth .ts-bar-num').allTextContents();
    const co = d => page.locator('#tsCo input[data-day="' + d + '"]');
    const shortOf = async () => (await page.locator('#tsHealth .ts-bar-ico.shake').count());

    ok(await label('Droplets') === 'Droplets 3.5 of 5', 'droplets: ' + await label('Droplets'));
    ok(await label('Hearts') === 'Hearts 0.5 of 5', 'hearts: ' + await label('Hearts'));
    ok((await nums()).join('|') === '9h of 12h|2h of 12h', 'numbers: ' + (await nums()).join('|'));
    ok(await mood() === 'fainted', 'Hoot has fainted: ' + await mood());
    ok(await nudge() === 'Tuesday is 6h short in the company system and 3h short on the board.', 'nudge: ' + await nudge());
    ok(await shortOf() === 1, 'the near-empty bar shakes');
    ok((await page.locator('#tsHealth svg[shape-rendering="crispEdges"]').count()) === 2, 'two pixel bars');
    ok((await co('2026-12-07').inputValue()) === '2h' && (await co('2026-12-08').inputValue()) === '', 'company row shows the stored hours');
    ok((await co('2026-12-08').getAttribute('aria-label')) === 'Tuesday hours logged in company system', 'input is labelled');

    // the bars are always this week, whatever week the table shows
    await page.click('#tsPrev');
    ok(await label('Hearts') === 'Hearts 0.5 of 5' && (await co('2026-11-30').count()) === 1, 'bars stay on this week; the row follows the week shown');
    await page.click('#tsThis');

    // typing hours: Tuesday 6h -> hearts rise, Hoot recovers
    await co('2026-12-08').fill('6');
    await co('2026-12-08').press('Enter');
    await saved();
    ok(disk().companyLog['2026-12-08'] === 360, 'saved on disk: ' + JSON.stringify(disk().companyLog));
    ok((await co('2026-12-08').inputValue()) === '6h', 'shown formatted');
    ok(await label('Hearts') === 'Hearts 3 of 5', 'hearts: ' + await label('Hearts'));
    ok(await mood() === 'idle', 'Hoot has recovered: ' + await mood());
    ok(await nudge() === 'Monday is 4h short in the company system.', 'nudge: ' + await nudge());

    // Monday topped up with a form of duration the time inputs also take
    await co('2026-12-07').fill('6h');
    await co('2026-12-07').press('Tab');
    await saved();
    ok(disk().companyLog['2026-12-07'] === 360, 'Monday saved');
    ok(await label('Hearts') === 'Hearts 5 of 5', 'hearts full: ' + await label('Hearts'));
    ok(await mood() === 'idle', 'Hoot is fine: ' + await mood());
    ok(await nudge() === 'Tuesday is 3h short on the board.', 'nudge: ' + await nudge());

    // junk is refused, empty clears
    await co('2026-12-09').fill('lots');
    await co('2026-12-09').press('Enter');
    ok((await co('2026-12-09').inputValue()) === '' && disk().companyLog['2026-12-09'] === undefined, 'junk is refused');
    await co('2026-12-08').fill('');
    await co('2026-12-08').press('Enter');
    await saved();
    ok(disk().companyLog['2026-12-08'] === undefined, 'cleared');

    await page.reload();
    await page.waitForSelector('#tsCo input');
    ok(await label('Hearts') === 'Hearts 2.5 of 5', 'persists across a reload: ' + await label('Hearts'));

    // crew off: no Hoot, the bars and nudge stay
    await page.evaluate(() => localStorage.setItem('triage.crew', 'off'));
    await page.reload();
    await page.waitForSelector('#tsHealth svg');
    ok(await page.locator('#tsHoot svg').count() === 0 && await page.locator('#tsHealth .ts-nudge').count() === 1, 'bars and nudge without the crew');
    ok(errors.length === 0, 'no page errors: ' + errors.join('; '));
    await ctx.close();
    done();
  });
});
