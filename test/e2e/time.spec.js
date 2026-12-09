// Time tracking in the browser: the timer, switching, entries in the popup, the 10-hour check,
// offline, and the Timesheet page. Time is controlled with page.clock (the server's clock is real).
const fs = require('fs');
const path = require('path');
const { test, checks } = require('./helpers');

const NOW = new Date('2026-11-25T09:00:00Z'); // a Wednesday; its week is Mon 23 - Sun 29 Nov 2026
const MIN = 60000;

const item = (id, title, project, extra) => Object.assign(
  { id, title, project, group: '', note: '', prio: 'medium', status: 'open', createdAt: '2026-11-01T00:00:00.000Z' }, extra || {});

const CTX = { viewport: { width: 1300, height: 900 }, colorScheme: 'light', timezoneId: 'UTC', permissions: ['clipboard-read', 'clipboard-write'] };

function helpers(page, app) {
  const disk = () => JSON.parse(fs.readFileSync(path.join(app.dataDir, 'board.json'), 'utf8'));
  const saved = () => page.waitForFunction(() => document.querySelector('#boardView [data-sync]').dataset.state === 'ok', null, { timeout: 15000 });
  const card = t => page.locator('.card[aria-label="' + t + '"]');
  const entries = id => (disk().items.find(i => i.id === id) || {}).time || [];
  const bar = page.locator('#timerBar');
  // By default the clock stops once the page is up and only moves when a test moves it, so
  // elapsed times are exact. (The timesheet test lets it run.)
  const open = async (still = true) => {
    await page.clock.install({ time: NOW });
    await page.goto(app.baseURL);
    await page.waitForSelector('#board .card');
    if (still) await page.clock.pauseAt(new Date(NOW.getTime() + MIN));
  };
  return { disk, saved, card, entries, bar, open };
}

/* ---------------------------------------------------------------- the timer and the popup */

test.describe('timer', () => {
  test.use({ seed: { projects: ['Alpha', 'Beta'], projectColors: {}, items: [item('i-tt-aaa1', 'Alpha task', 'Alpha'), item('i-tt-bbb2', 'Beta task', 'Beta')] } });

  test('start, switch, stop, and the popup', async ({ browser, app }, testInfo) => {
    const { ok, done } = checks(testInfo);
    const ctx = await browser.newContext(CTX);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const { disk, saved, card, entries, bar, open } = helpers(page, app);
    await open();
    const txt = async loc => ((await loc.textContent()) || '').replace(/\s+/g, ' ').trim();

    // 1. start on a card: header chip, live counter on the card, saved to disk
    ok(await card('Alpha task').locator('.ttl').count() === 0, 'no total chip before any time');
    await card('Alpha task').locator('[data-act="timer-start"]').click();
    ok(await bar.isVisible(), 'header chip shows');
    ok(/Alpha task/.test(await txt(bar)) && /0:00/.test(await txt(bar)), 'chip: ' + await txt(bar));
    ok(await card('Alpha task').locator('.trun .t-live').count() === 1, 'running card has the live counter + stop');
    ok(await card('Alpha task').locator('[data-act="timer-start"]').count() === 0, 'running card has no start button');
    await saved();
    ok(disk().timer && disk().timer.item === 'i-tt-aaa1' && /^t-/.test(disk().timer.id), 'timer saved on the board');
    await page.clock.runFor(42 * 1000);
    ok(/0:42/.test(await txt(bar.locator('.t-live'))), 'header counts: ' + await txt(bar.locator('.t-live')));
    ok((await txt(card('Alpha task').locator('.t-live'))) === '0:42', 'card counts too');

    // the chip is on every page; clicking the title opens the item
    for (const nav of ['#navSnips', '#navArchive', '#navTimesheet']) {
      await page.click(nav);
      ok(await bar.isVisible(), 'chip visible after ' + nav);
    }
    await bar.locator('.tb-title').click();
    await page.waitForSelector('#detailBg.open');
    ok((await txt(page.locator('#detail h2'))) === 'Alpha task' && await page.locator('#boardView').isVisible(), 'title opens the item on the board');
    ok(await page.locator('#detail .te-run.on').count() === 1, 'popup shows it running');
    await page.keyboard.press('Escape');

    // 2. switch to the other item: the first gets an entry, only one timer runs
    await page.clock.runFor(24 * MIN + 18 * 1000); // 25:00 in total
    await card('Beta task').locator('[data-act="timer-start"]').click();
    ok(/Stopped “Alpha task” \(25m\) · started “Beta task”/.test(await txt(page.locator('.toast'))), 'toast: ' + await txt(page.locator('.toast')));
    ok(await page.locator('.trun').count() === 1 && /Beta task/.test(await txt(bar)), 'one timer, on Beta');
    ok((await txt(card('Alpha task').locator('.ttl'))) === '25m', 'Alpha shows 25m');
    await saved();
    ok(entries('i-tt-aaa1').length === 1 && entries('i-tt-aaa1')[0].mins === 25 && entries('i-tt-aaa1')[0].day === '2026-11-25', 'entry on Alpha saved');
    ok(disk().timer.item === 'i-tt-bbb2', 'timer now on Beta');

    // 3. stop from the header: 3m10s is logged as 4m
    await page.clock.runFor(3 * MIN + 10 * 1000);
    await bar.locator('.tb-stop').click();
    ok(await bar.isHidden(), 'chip hides when stopped');
    await saved();
    ok(entries('i-tt-bbb2').length === 1 && entries('i-tt-bbb2')[0].mins === 4 && disk().timer === undefined, 'stopped: 4m saved, no timer');
    ok(!!entries('i-tt-bbb2')[0].start, 'timer entries keep their start time');

    // 4. popup: total, add (1h30), bad input, edit, delete + undo
    await card('Alpha task').click();
    await page.waitForSelector('#detail #timeSec');
    ok(/25m total/.test(await txt(page.locator('#timeSec .d-labelrow'))), 'popup total: ' + await txt(page.locator('#timeSec .d-labelrow')));
    ok((await txt(page.locator('#timeSec .te-day'))) === 'Wed 25 Nov', 'entry day label');
    await page.fill('#timeSec [data-f="add-dur"]', 'abc');
    await page.keyboard.press('Enter');
    ok(/Couldn’t read that time/.test(await txt(page.locator('#timeSec .te-err[data-where="add"]'))), 'unparseable shows an error');
    await page.fill('#timeSec [data-f="add-dur"]', '1h30');
    ok((await txt(page.locator('#timeSec .te-err[data-where="add"]'))) === '', 'error clears when typing');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /1h 30m/.test(document.querySelector('#timeSec .te-list').textContent));
    ok(/1h 55m total/.test(await txt(page.locator('#timeSec .d-labelrow'))), 'total updated: ' + await txt(page.locator('#timeSec .d-labelrow')));
    ok((await page.inputValue('#timeSec [data-f="add-dur"]')) === '', 'add box cleared');
    await saved();
    const added = entries('i-tt-aaa1').filter(e => e.mins === 90);
    ok(added.length === 1 && added[0].day === '2026-11-25' && /^t-/.test(added[0].id), 'manual entry saved');
    ok((await txt(card('Alpha task').locator('.ttl'))) === '1h 55m', 'card total chip');

    const row90 = () => page.locator('#timeSec .te', { hasText: '1h 30m' });
    await row90().locator('.te-main').click();
    await page.fill('#timeSec [data-f="ed-dur"]', '2h');
    await page.fill('#timeSec [data-f="ed-day"]', '2026-11-24');
    await page.fill('#timeSec [data-f="ed-note"]', 'Spec review');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /Spec review/.test(document.querySelector('#timeSec .te-list').textContent));
    await saved();
    const edited = entries('i-tt-aaa1').filter(e => e.id === added[0].id)[0];
    ok(edited.mins === 120 && edited.day === '2026-11-24' && edited.note === 'Spec review', 'edit saved: ' + JSON.stringify(edited));
    ok((await txt(page.locator('#timeSec .te-day').first())) === 'Wed 25 Nov' && (await txt(page.locator('#timeSec .te-dur').first())) === '25m', 'newest day first');
    await page.locator('#timeSec .te', { hasText: 'Spec review' }).locator('.te-main').click();
    await page.keyboard.press('Escape');
    ok(await page.locator('#detailBg.open').count() === 1 && await page.locator('#timeSec .te-edit').count() === 0, 'Esc cancels the edit, popup stays');

    await page.locator('#timeSec .te', { hasText: 'Spec review' }).locator('.te-rm').click();
    await saved();
    ok(!entries('i-tt-aaa1').some(e => e.id === added[0].id), 'delete saved');
    ok(await page.locator('.toast-btn').isVisible(), 'delete offers Undo');
    await page.locator('.toast-btn').click();
    await saved();
    const back = entries('i-tt-aaa1').filter(e => e.id === added[0].id)[0];
    ok(back && back.mins === 120 && back.note === 'Spec review' && back.day === '2026-11-24', 'undo puts the same entry back');
    ok(await page.locator('#timeSec .te', { hasText: 'Spec review' }).count() === 1, 'and shows it');

    // T starts / stops the timer on the open item
    await page.keyboard.press('t');
    ok(await bar.isVisible() && /Alpha task/.test(await txt(bar)), 'T starts the timer on the open item');
    await page.keyboard.press('t');
    ok(await bar.isHidden(), 'T stops it');
    await saved();

    // a time typed in the add row survives the popup being rebuilt by a save
    await page.fill('#timeSec [data-f="add-dur"]', '15');
    await page.fill('#timeSec [data-f="add-note"]', 'half typed');
    await page.locator('.d-status [data-ds="doing"]').click();
    await saved();
    ok((await page.inputValue('#timeSec [data-f="add-dur"]')) === '15' && (await page.inputValue('#timeSec [data-f="add-note"]')) === 'half typed', 'typing is kept across a rebuild');

    ok(errors.length === 0, 'no page errors ' + errors.join(' | '));
    await ctx.close();
    done();
  });
});

/* ---------------------------------------------------------------- long timers */

test.describe('long timer', () => {
  test.use({ seed: { projects: ['Alpha'], projectColors: {}, items: [item('i-tt-aaa1', 'Alpha task', 'Alpha'), item('i-tt-bbb2', 'Beta task', 'Alpha')] } });

  test('over 10 hours asks first', async ({ browser, app }, testInfo) => {
    const { ok, done } = checks(testInfo);
    const ctx = await browser.newContext(CTX);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const { disk, saved, card, entries, bar, open } = helpers(page, app);
    await open();
    const dlg = page.locator('#longBg');

    // edit the time, then save
    await card('Alpha task').locator('[data-act="timer-start"]').click();
    await saved();
    const day1 = disk().timer.start.slice(0, 10);
    await page.clock.fastForward('11:00:00');
    await bar.locator('.tb-stop').click();
    ok(await dlg.isVisible(), 'dialog opens for 11 hours');
    ok(/11h/.test(await page.textContent('#longMsg')) && (await page.inputValue('#longIn')) === '11h', 'shows the measured time: ' + await page.inputValue('#longIn'));
    ok(await bar.isVisible() && !disk().items[0].time, 'nothing saved yet, timer still running');
    await page.fill('#longIn', 'lots');
    await page.keyboard.press('Enter');
    ok(/Couldn’t read/.test(await page.textContent('#longErr')) && await dlg.isVisible(), 'bad time is refused');
    await page.fill('#longIn', '8h');
    await page.click('#longOk');
    ok(await dlg.isHidden() && await bar.isHidden(), 'dialog closes, timer stopped');
    await saved();
    ok(entries('i-tt-aaa1').length === 1 && entries('i-tt-aaa1')[0].mins === 480 && entries('i-tt-aaa1')[0].day === day1, 'edited 8h saved on the start day');

    // Esc keeps it running
    await card('Alpha task').locator('[data-act="timer-start"]').click();
    await saved();
    await page.clock.fastForward('12:00:00');
    await bar.locator('.tb-stop').click();
    await page.keyboard.press('Escape');
    ok(await dlg.isHidden() && await bar.isVisible(), 'Esc leaves the timer running');
    await bar.locator('.tb-stop').click();
    await page.click('#longCancel');
    ok(await bar.isVisible(), 'Keep running leaves it running');

    // starting another item while the running one is over 10 hours: asked first, then it starts
    await card('Beta task').locator('[data-act="timer-start"]').click();
    ok(await dlg.isVisible(), 'switching away from a very long timer asks first');
    await page.click('#longOk'); // keep the measured time (12h)
    await page.waitForFunction(() => /Beta task/.test(document.querySelector('#timerBar').textContent));
    await saved();
    ok(entries('i-tt-aaa1').some(e => e.mins === 720) && disk().timer.item === 'i-tt-bbb2', '12h logged, Beta now running');

    // discard
    await page.clock.fastForward('13:00:00');
    await bar.locator('.tb-stop').click();
    await page.click('#longDiscard');
    ok(await bar.isHidden(), 'discarded');
    await saved();
    ok(disk().timer === undefined && !entries('i-tt-bbb2').length, 'discard logs nothing');

    // archiving the item that is being timed logs the timer first
    await card('Alpha task').locator('[data-act="timer-start"]').click();
    await saved();
    await page.clock.runFor(7 * MIN);
    await card('Alpha task').locator('[data-act="more"]').click();
    await page.click('#pop [data-a="archive"]');
    await saved();
    ok(disk().timer === undefined && !disk().items.some(i => i.id === 'i-tt-aaa1'), 'timer cleared, item archived');
    const arch = JSON.parse(fs.readFileSync(path.join(app.dataDir, 'archive.json'), 'utf8'));
    const archived = arch.items.find(i => i.id === 'i-tt-aaa1');
    ok(archived && archived.time.some(e => e.mins === 7) && archived.time.length === 3, 'the archived item kept its entries, incl. the 7m just logged');

    ok(errors.length === 0, 'no page errors ' + errors.join(' | '));
    await ctx.close();
    done();
  });
});

/* ---------------------------------------------------------------- offline */

test.describe('offline', () => {
  test.use({ seed: { projects: ['Alpha'], projectColors: {}, items: [item('i-tt-aaa1', 'Alpha task', 'Alpha'), item('i-tt-bbb2', 'Beta task', 'Alpha')] } });

  test('start and stop while offline, saved when back', async ({ browser, app }, testInfo) => {
    const { ok, done } = checks(testInfo);
    const ctx = await browser.newContext(CTX);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const { disk, saved, card, entries, bar, open } = helpers(page, app);
    await open();
    const state = s => page.waitForFunction(s => document.querySelector('#boardView [data-sync]').dataset.state === s, s, { timeout: 15000 });

    await ctx.setOffline(true);
    await card('Beta task').locator('[data-act="timer-start"]').click();
    await state('offline');
    ok(await bar.isVisible() && /Beta task/.test(await bar.textContent()), 'timer shows while offline');
    await page.clock.runFor(5 * MIN);
    await bar.locator('.tb-stop').click();
    await page.waitForFunction(() => /Offline · 2 changes waiting/.test(document.querySelector('#boardView [data-sync]').textContent));
    ok(await bar.isHidden(), 'stopped while offline');
    ok(((await card('Beta task').locator('.ttl').textContent()) || '').trim() === '5m', 'card shows the logged time while offline');
    ok(disk().timer === undefined && !entries('i-tt-bbb2').length, 'nothing on disk yet');
    await ctx.setOffline(false);
    await state('ok');
    await page.waitForTimeout(300);
    ok(entries('i-tt-bbb2').length === 1 && entries('i-tt-bbb2')[0].mins === 5, 'entry saved once back online');
    ok(disk().timer === undefined, 'no timer left behind');

    // a timer started offline survives while offline, and a manual entry queues too
    await ctx.setOffline(true);
    await card('Alpha task').locator('[data-act="timer-start"]').click();
    await card('Alpha task').click();
    await page.fill('#timeSec [data-f="add-dur"]', '20m');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /20m/.test(document.querySelector('#timeSec .te-list').textContent));
    await ctx.setOffline(false);
    await state('ok');
    await page.waitForTimeout(300);
    ok(disk().timer && disk().timer.item === 'i-tt-aaa1', 'timer started offline is running on the board');
    ok(entries('i-tt-aaa1').length === 1 && entries('i-tt-aaa1')[0].mins === 20, 'manual entry added offline saved');
    await saved();

    ok(errors.length === 0, 'no page errors ' + errors.join(' | '));
    await ctx.close();
    done();
  });
});

/* ---------------------------------------------------------------- timesheet */

const tsItems = [
  item('i-ts-a001', 'Build report', 'Alpha', { time: [
    { id: 't-ts-0001', day: '2026-11-23', mins: 20 },
    { id: 't-ts-0002', day: '2026-11-23', mins: 10 },
    { id: 't-ts-0003', day: '2026-11-25', mins: 60 },
    { id: 't-ts-0004', day: '2026-11-29', mins: 95, note: 'Weekend\tpush' },
    { id: 't-ts-0005', day: '2026-11-22', mins: 50 }, // the week before
    { id: 't-ts-0006', day: '2026-11-30', mins: 10 }  // the week after
  ] }),
  item('i-ts-b002', 'Fix login', 'Beta', { time: [
    { id: 't-ts-0007', day: '2026-11-24', mins: 45 },
    { id: 't-ts-0008', day: '2026-11-26', mins: 1, note: 'Call, then "fix"' }
  ] }),
  item('i-ts-c003', 'Misc admin', '', { time: [{ id: 't-ts-0009', day: '2026-11-27', mins: 30 }] })
];
const archivedItem = item('i-ts-z999', 'Old migration', 'Alpha', {
  status: 'done', archivedAt: '2026-11-10T00:00:00.000Z', time: [{ id: 't-ts-0010', day: '2026-11-24', mins: 40 }]
});

test.describe('timesheet', () => {
  test.use({ seed: { projects: ['Alpha', 'Beta'], projectColors: {}, items: tsItems } });

  test('totals, rounding, copy and CSV', async ({ browser, app }, testInfo) => {
    const { ok, done } = checks(testInfo);
    fs.writeFileSync(path.join(app.dataDir, 'archive.json'), JSON.stringify({ items: [archivedItem], projects: [] }));
    const ctx = await browser.newContext(CTX);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const { open } = helpers(page, app);
    await open(false);
    await page.click('#navTimesheet');
    await page.waitForSelector('#tsBody .ts-table');
    const txt = async loc => ((await loc.textContent()) || '').replace(/\s+/g, ' ').trim();
    const rowCells = async loc => (await loc.locator('th, td').allTextContents()).map(s => s.replace(/\s+/g, ' ').trim());
    const rowOf = title => page.locator('#tsBody tr', { has: page.locator('th', { hasText: title }) });

    ok((await txt(page.locator('#tsRange'))) === 'Mon 23 Nov – Sun 29 Nov 2026', 'week range: ' + await txt(page.locator('#tsRange')));
    ok(await page.locator('#tsThis').isDisabled(), 'This week is disabled on this week');
    ok((await page.evaluate(() => location.hash)) === '#timesheet', 'page is in the address');
    ok((await page.getAttribute('#tsHoot svg.sp', 'data-who')) === 'hoot' && (await page.getAttribute('#tsHoot svg.sp', 'data-mood')) === 'worried', 'Hoot leads the Timesheet (mid-week with nothing ticked: both bars at half, worried, not fainted; see health.spec.js)');

    // 1. rounded up to 15 minutes per entry (sum of rounded entries)
    // Build report: Mon 20+10 -> 30+15 = 45; Wed 60; Sun 95 -> 105; total 210 = 3h 30m (Sat is hidden: no time on it)
    const build = await rowCells(rowOf('Build report'));
    ok(build.slice(1).join('|') === '45m|–|1h|–|–|1h 45m|3h 30m', 'Build report row: ' + build.join('|'));
    const fix = await rowCells(rowOf('Fix login'));
    ok(fix.slice(1).join('|') === '–|45m|–|15m|–|–|1h', 'Fix login row (1 minute counts as 15): ' + fix.join('|'));
    const misc = await rowCells(rowOf('Misc admin'));
    ok(misc.slice(1).join('|') === '–|–|–|–|30m|–|30m', 'no-project item row: ' + misc.join('|'));
    // archived item's entries count, and it is marked
    const old = rowOf('Old migration');
    ok((await rowCells(old)).slice(1).join('|') === '–|45m|–|–|–|–|45m' && /Archived/.test(await txt(old)), 'archived item: ' + (await rowCells(old)).join('|'));
    // each project: heading row, its items, then its total row
    const alpha = await rowCells(page.locator('#tsBody tr.ts-ptot', { hasText: 'Alpha' }));
    ok(alpha.slice(1).join('|') === '45m|45m|1h|||1h 45m|4h 15m', 'Alpha subtotal: ' + alpha.join('|'));
    ok((await rowCells(page.locator('#tsBody tr.ts-ptot', { hasText: 'Beta' }))).slice(-1)[0] === '1h', 'Beta subtotal');
    ok(await page.locator('#tsBody tr.ts-proj', { hasText: '(no project)' }).count() === 1, 'no-project group');
    const order = await page.$$eval('#tsBody tbody tr', trs => trs.map(t => t.className.split(' ')[0]).join(','));
    ok(/^ts-proj,(ts-item,)+ts-ptot(,ts-proj,(ts-item,)+ts-ptot)*$/.test(order), 'totals close each group: ' + order);
    // footer
    const foot = await rowCells(page.locator('#tsBody tfoot tr'));
    ok(foot.slice(1).join('|') === '45m|1h 30m|1h|15m|30m|1h 45m|5h 45m', 'day totals and week total: ' + foot.join('|'));
    ok(await page.locator('#tsBody .ts-day.today').count() === 1 && (await txt(page.locator('#tsBody .ts-day.today'))) === 'Wed25', 'today is marked');

    // 2. exact times
    await page.click('#tsExact');
    ok((await page.getAttribute('#tsExact', 'aria-checked')) === 'true', 'toggle on');
    ok((await rowCells(rowOf('Build report'))).slice(1).join('|') === '30m|–|1h|–|–|1h 35m|3h 5m', 'exact Build report: ' + (await rowCells(rowOf('Build report'))).join('|'));
    ok((await rowCells(page.locator('#tsBody tfoot tr'))).slice(-1)[0] === '5h 1m', 'exact week total: ' + (await rowCells(page.locator('#tsBody tfoot tr'))).slice(-1)[0]);
    await page.reload();
    await page.waitForSelector('#tsBody .ts-table');
    ok((await page.getAttribute('#tsExact', 'aria-checked')) === 'true', 'exact choice is remembered');
    await page.click('#tsExact');

    // 3. a cell lists its entries
    await rowOf('Build report').locator('.ts-cell').first().click();
    const pop = await txt(page.locator('#pop'));
    ok(/Build report · Mon 23 Nov/.test(pop) && /20m/.test(pop) && /counts as 30m/.test(pop) && /10m/.test(pop) && /counts as 15m/.test(pop), 'cell popover: ' + pop);
    await page.keyboard.press('Escape');
    ok(await page.locator('#pop').isHidden(), 'Esc closes it');
    await rowOf('Build report').locator('.ts-open').click();
    await page.waitForSelector('#detailBg.open');
    ok((await txt(page.locator('#detail h2'))) === 'Build report', 'item name opens the item');
    await page.keyboard.press('Escape');

    // 4. project filter
    await page.click('#tsProjBtn');
    await page.click('#pop [data-v="Beta"]');
    ok(await page.locator('#tsBody tr.ts-item').count() === 1 && /Fix login/.test(await txt(page.locator('#tsBody tr.ts-item'))), 'filter shows only Beta');
    await page.click('#tsProjBtn');
    await page.click('#pop [data-v="all"]');
    ok(await page.locator('#tsBody tr.ts-item').count() === 4, 'all projects again');

    // 5. Copy: one line per entry, rounded, tab separated
    await page.click('#tsCopy');
    const clip = async () => (await page.evaluate(() => navigator.clipboard.readText())).split('\r\n').join('\n'); // Windows adds CRs
    const tsv = await clip();
    const wantTsv = [
      '2026-11-23\tAlpha\tBuild report\tOther\t0.50\t',
      '2026-11-23\tAlpha\tBuild report\tOther\t0.25\t',
      '2026-11-24\tAlpha\tOld migration\tOther\t0.75\t',
      '2026-11-24\tBeta\tFix login\tOther\t0.75\t',
      '2026-11-25\tAlpha\tBuild report\tOther\t1.00\t',
      '2026-11-26\tBeta\tFix login\tOther\t0.25\tCall, then "fix"',
      '2026-11-27\t\tMisc admin\tOther\t0.50\t',
      '2026-11-29\tAlpha\tBuild report\tOther\t1.75\tWeekend push'
    ].join('\n');
    ok(tsv === wantTsv, 'copied TSV:\n' + JSON.stringify(tsv));
    ok(/Copied 8 entries/.test(await txt(page.locator('.toast'))), 'toast says how many');
    ok((await page.getAttribute('#tsHoot svg.sp', 'data-mood')) === 'cheer', 'copying makes Hoot cheer');
    await page.click('#tsExact');
    await page.click('#tsCopy');
    const exact = (await clip()).split('\n');
    ok(exact[0] === '2026-11-23\tAlpha\tBuild report\tOther\t0.33\t' && exact[5].split('\t')[4] === '0.02', 'exact copy uses the real minutes: ' + exact[0] + ' / ' + exact[5]);
    await page.click('#tsExact');

    // 6. CSV download
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#tsCsv')]);
    ok(dl.suggestedFilename() === 'timesheet-2026-11-23.csv', 'file name: ' + dl.suggestedFilename());
    const csv = fs.readFileSync(await dl.path(), 'utf8');
    const wantCsv = [
      'Date,Project,Item,Category,Hours,Minutes,Note',
      '2026-11-23,Alpha,Build report,Other,0.50,30,',
      '2026-11-23,Alpha,Build report,Other,0.25,15,',
      '2026-11-24,Alpha,Old migration,Other,0.75,45,',
      '2026-11-24,Beta,Fix login,Other,0.75,45,',
      '2026-11-25,Alpha,Build report,Other,1.00,60,',
      '2026-11-26,Beta,Fix login,Other,0.25,15,"Call, then ""fix"""',
      '2026-11-27,,Misc admin,Other,0.50,30,',
      '2026-11-29,Alpha,Build report,Other,1.75,105,Weekend\tpush'
    ].join('\r\n') + '\r\n';
    ok(csv === wantCsv, 'CSV:\n' + JSON.stringify(csv));

    // 7. other weeks
    await page.click('#tsPrev');
    ok((await txt(page.locator('#tsRange'))) === 'Mon 16 Nov – Sun 22 Nov 2026', 'previous week');
    ok((await rowCells(page.locator('#tsBody tfoot tr'))).slice(-1)[0] === '1h' && await page.locator('#tsThis').isEnabled(), 'previous week: 50m counts as 1h');
    await page.click('#tsNext'); await page.click('#tsNext');
    ok((await txt(page.locator('#tsRange'))) === 'Mon 30 Nov – Sun 6 Dec 2026', 'next week crosses the month: ' + await txt(page.locator('#tsRange')));
    ok((await rowCells(page.locator('#tsBody tfoot tr'))).slice(-1)[0] === '15m', 'next week: 10m counts as 15m');
    await page.click('#tsNext');
    ok(await page.locator('#tsBody .ts-table').count() === 0 && /Nothing logged this week/.test(await txt(page.locator('#tsBody'))) && (await page.getAttribute('#tsBody svg.sp', 'data-who')) === 'hoot', 'empty week: a sleeping Hoot and a friendly message');
    await page.clock.runFor(7000); // let the cheer from copying finish
    ok((await page.getAttribute('#tsHoot svg.sp', 'data-mood')) === 'worried', 'empty week: Hoot mood follows the current week, not the one shown');
    ok(await page.locator('#tsCopy').isDisabled() && await page.locator('#tsCsv').isDisabled(), 'nothing to copy or download');
    await page.click('#tsThis');
    ok(await page.locator('#tsBody .ts-table').count() === 1, 'This week brings it back');

    // 8. dark theme and a phone: the table scrolls inside its own box, not the page
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: 390, height: 800 });
    await page.waitForTimeout(200);
    const dims = await page.evaluate(() => {
      const sc = document.querySelector('.ts-scroll');
      return { box: sc.scrollWidth > sc.clientWidth, pageW: document.documentElement.scrollWidth, innerW: window.innerWidth };
    });
    ok(dims.box, 'table scrolls sideways in its own container');
    ok(dims.pageW <= dims.innerW, 'the page itself does not scroll sideways (' + dims.pageW + ' vs ' + dims.innerW + ')');

    ok(errors.length === 0, 'no page errors ' + errors.join(' | '));
    await ctx.close();
    done();
  });
});
