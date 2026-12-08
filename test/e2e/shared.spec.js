// Shared projects, read path: a shared repo's project and items merge into the board, show a Shared badge,
// carry only MY time, hide snippet links, and refresh when the page becomes visible.
const fs = require('fs');
const path = require('path');
const { test, checks } = require('./helpers');

const pad = n => String(n).padStart(2, '0');
const d = new Date();
const TODAY = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const item = (id, title, project, extra) => Object.assign(
  { id, title, project, group: '', note: '', prio: 'medium', status: 'open', createdAt: '2026-12-01T00:00:00.000Z' }, extra || {});

test.describe('shared', () => {
  test.use({ seed: {
    projects: ['Mine'], projectColors: {}, items: [item('i-sh-mine', 'My own task', 'Mine')],
    shared: [{ name: 'Joint', repo: 'matt/triage-shared-joint' }, { name: 'Ghost', repo: 'matt/triage-shared-ghost' }],
    sharedTime: { 'i-sh-j1': [{ id: 't-sh-0001', day: TODAY, mins: 30, cat: 'Build' }] }
  } });

  test('merge, badge, my time only, no snippets, refresh', async ({ browser, app }, testInfo) => {
    const { ok, done } = checks(testInfo);
    const dir = path.join(app.dataDir, 'shared', 'matt', 'triage-shared-joint');
    fs.mkdirSync(dir, { recursive: true });
    const sharedBoard = items => ({ projects: ['Joint'], projectColors: {}, items });
    const j1 = item('i-sh-j1', 'Joint task', 'Joint', { time: [{ id: 't-sh-theirs', day: TODAY, mins: 120, cat: 'Build' }] });
    fs.writeFileSync(path.join(dir, 'board.json'), JSON.stringify(sharedBoard([j1])));

    const ctx = await browser.newContext({ viewport: { width: 1300, height: 900 } });
    const page = await ctx.newPage();
    page.on('pageerror', e => ok(false, 'page error: ' + e.message));
    await page.goto(app.baseURL);
    await page.waitForSelector('.card[data-id="i-sh-j1"]');

    ok(await page.locator('.card[data-id="i-sh-mine"]').count() === 1, 'own item still shows');
    const nav = page.locator('#navProjects [data-v="Joint"]');
    ok(await nav.count() === 1, 'Joint is in the sidebar');
    ok(await nav.locator('.sbadge').getAttribute('title') === 'Shared with @matt', 'badge says who shared it');
    ok(await page.locator('#navProjects [data-v="Mine"] .sbadge').count() === 0, 'no badge on a private project');
    ok(await page.locator('#navProjects [data-v="Ghost"]').count() === 0, 'a repo with no folder adds nothing and breaks nothing');

    // Timesheet: 30m (mine), not 2h30
    await page.click('#navTimesheet');
    await page.waitForSelector('#tsBody .ts-table');
    const row = page.locator('#tsBody tr.ts-item', { hasText: 'Joint task' });
    await row.waitFor();
    const txt = await row.textContent();
    ok(/30m/.test(txt) && !/2h/.test(txt), 'timesheet counts only my 30m: ' + txt);

    // popup: no snippets section
    await page.click('#navBoard');
    await page.locator('.card[data-id="i-sh-j1"] [data-act="more"]').click();
    await page.evaluate(() => document.querySelector('#pop [data-a="open"]').click());
    await page.waitForSelector('.d-section');
    ok(await page.locator('.d-section', { hasText: 'Linked snippets' }).count() === 0 &&
       await page.locator('[data-dact="linksnip"]').count() === 0, 'no snippets section on a shared item');
    await page.keyboard.press('Escape');

    // refresh: an item written straight into the shared board shows after visibilitychange
    fs.writeFileSync(path.join(dir, 'board.json'), JSON.stringify(sharedBoard([j1, item('i-sh-j2', 'Added by Matt', 'Joint')])));
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForSelector('.card[data-id="i-sh-j2"]', { timeout: 5000 });
    ok(true, 'new shared item appears after refresh');
    done();
  });
});
