// In-house items as year-long buckets (ongoing, no progress, a new-year reset) and the
// Timesheet Category on time entries (picked in the popup, remembered per item, folded history).
const fs = require('fs');
const path = require('path');
const { test, checks } = require('./helpers');

const item = (id, title, project, extra) => Object.assign(
  { id, title, project, group: '', note: '', prio: 'medium', status: 'open', createdAt: '2026-01-05T00:00:00.000Z' }, extra || {});
const CTX = { viewport: { width: 1300, height: 900 }, colorScheme: 'light', timezoneId: 'UTC' };

function setup(page, app) {
  const disk = () => JSON.parse(fs.readFileSync(path.join(app.dataDir, 'board.json'), 'utf8'));
  const arc = () => JSON.parse(fs.readFileSync(path.join(app.dataDir, 'archive.json'), 'utf8'));
  const saved = () => page.waitForFunction(() => document.querySelector('#boardView [data-sync]').dataset.state === 'ok', null, { timeout: 15000 });
  const card = t => page.locator('.card[aria-label="' + t + '"]');
  const txt = async loc => ((await loc.textContent()) || '').replace(/\s+/g, ' ').trim();
  const open = async now => {
    await page.clock.install({ time: now });
    await page.goto(app.baseURL);
    await page.waitForSelector('#board .card');
    await page.clock.pauseAt(new Date(now.getTime() + 60000));
  };
  return { disk, arc, saved, card, txt, open };
}

test.describe('in-house and categories', () => {
  test.use({ seed: { projects: ['Alpha'], projectColors: {}, items: [
    item('i-ih-adm1', 'Admin', 'In-house', { time: [
      { id: 't-ih-0001', day: '2026-11-25', mins: 30 },                       // this week (before categories: counts as Other)
      { id: 't-ih-0002', day: '2026-11-10', mins: 60, cat: 'Internal Meetings' },
      { id: 't-ih-0003', day: '2026-10-02', mins: 45, cat: 'Internal Meetings' }
    ] }),
    item('i-ih-cli1', 'Client task', 'Alpha', { status: 'done' }),
    item('i-ih-cli2', 'Client task 2', 'Alpha')
  ] } });

  test('ongoing cards, no progress, categories and folded history', async ({ browser, app }, testInfo) => {
    const { ok, done } = checks(testInfo);
    const ctx = await browser.newContext(CTX);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const { disk, saved, card, txt, open } = setup(page, app);
    await open(new Date('2026-11-25T09:00:00Z')); // Wednesday; the week starts Mon 23 Nov

    // ongoing card: no done tick or status menu, this week's time only
    ok(await card('Admin').locator('[data-act="done"]').count() === 0 && await card('Admin').locator('.check.ongoing').count() === 1, 'no done tick');
    ok((await txt(card('Admin').locator('.pill'))) === 'Ongoing' && await card('Admin').locator('[data-act="status"]').count() === 0, 'Ongoing instead of a status');
    ok((await txt(card('Admin').locator('.ttl'))) === '30m', 'card shows this week’s time: ' + await txt(card('Admin').locator('.ttl')));
    // In-house left out of the done count: 1 of 2 client items
    ok((await txt(page.locator('.progtxt'))).startsWith('1 of 2 done'), 'progress ignores In-house: ' + await txt(page.locator('.progtxt')));
    await page.click('[data-nav="project"][data-v="In-house"]');
    ok(await page.locator('.hero-foot').isHidden(), 'no progress or status filters on the In-house view');
    ok(await page.locator('[data-newyear]').count() === 0, 'no new-year button while all time is this year');

    // popup: status is Ongoing, add row first, older entries folded by month
    await card('Admin').click();
    await page.waitForSelector('#detail #timeSec');
    ok(await page.locator('#detail .d-status').count() === 0 && /Ongoing/.test(await txt(page.locator('#detail .d-body'))), 'popup says Ongoing');
    const order = await page.$$eval('#timeSec > *', els => els.map(e => e.className.split(' ')[0]));
    ok(order.indexOf('te-add') < order.indexOf('te-list') && order.indexOf('te-list') < order.indexOf('te-older'), 'add row, then this week, then Earlier: ' + order.join(','));
    ok(await page.locator('#timeSec > .te-list .te').count() === 1, 'only this week’s entry is listed');
    ok((await txt(page.locator('#timeSec .te-older > summary'))) === 'Earlier: 2 entries, 1h 45m', 'Earlier summary: ' + await txt(page.locator('#timeSec .te-older > summary')));
    ok(!(await page.locator('#timeSec .te-older').evaluate(d => d.open)), 'Earlier starts folded');
    await page.click('#timeSec .te-older > summary');
    ok((await page.locator('#timeSec .te-month').allTextContents()).map(s => s.replace(/\s+/g, ' ').trim()).join('|') === 'November 2026 1h|October 2026 45m', 'grouped by month');
    ok((await txt(page.locator('#timeSec > .te-list .te-cat'))) === 'Other', 'an entry from before categories shows as Other');

    // the add row defaults to the item's last category; a pick is kept for the next entry
    ok((await page.inputValue('#timeSec [data-f="add-cat"]')) === 'Internal Meetings', 'default: last used category');
    await page.fill('#timeSec [data-f="add-dur"]', '45m');
    await page.selectOption('#timeSec [data-f="add-cat"]', 'Research');
    await page.keyboard.press('Enter');
    await saved();
    const added = disk().items.find(i => i.id === 'i-ih-adm1').time.slice(-1)[0];
    ok(added.mins === 45 && added.cat === 'Research', 'saved with its category: ' + JSON.stringify(added));
    ok((await page.inputValue('#timeSec [data-f="add-cat"]')) === 'Research', 'next entry defaults to the one just used');
    ok(await page.locator('#timeSec .te-older').evaluate(d => d.open), 'Earlier stays open after a save');

    // edit the category of an entry
    await page.locator('#timeSec > .te-list .te-main', { hasText: 'Other' }).click();
    await page.selectOption('#timeSec [data-f="ed-cat"]', 'Brainstorms');
    await page.click('#timeSec [data-dact="time-save"]');
    await saved();
    ok(disk().items.find(i => i.id === 'i-ih-adm1').time.find(e => e.id === 't-ih-0001').cat === 'Brainstorms', 'category edited');

    ok(errors.length === 0, 'no page errors ' + errors.join(' | '));
    await ctx.close();
    done();
  });

  test('a new year moves last year’s In-house time to the Archive', async ({ browser, app }, testInfo) => {
    const { ok, done } = checks(testInfo);
    const ctx = await browser.newContext(CTX);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const { disk, arc, card, txt, open } = setup(page, app);
    await open(new Date('2027-01-06T09:00:00Z'));
    await page.click('[data-nav="project"][data-v="In-house"]');
    ok((await txt(page.locator('[data-newyear]'))) === 'Start 2027', 'button offered in the new year');
    await page.click('[data-newyear]');
    await page.waitForSelector('#confirmBg.open');
    await page.click('#cOk');
    await page.waitForSelector('[data-newyear]', { state: 'detached' });
    ok(!disk().items.find(i => i.id === 'i-ih-adm1').time, 'Admin starts 2027 with no time');
    ok(await card('Admin').count() === 1, 'Admin stays on the board');
    const copy = arc().items.find(i => i.title === 'Admin (2026)');
    ok(copy && copy.time.length === 3 && copy.status === 'done', 'last year in the Archive as Admin (2026)');
    ok(errors.length === 0, 'no page errors ' + errors.join(' | '));
    await ctx.close();
    done();
  });
});
