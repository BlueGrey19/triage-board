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
  // Step 3: writes on a shared item or project go to the shared repo's files, never the own board.
  test('writes route to the shared repo', async ({ browser, app }, testInfo) => {
    const { ok, done } = checks(testInfo);
    const dir = path.join(app.dataDir, 'shared', 'matt', 'triage-shared-joint');
    fs.mkdirSync(dir, { recursive: true });
    const sb = () => JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8'));
    const sa = () => JSON.parse(fs.readFileSync(path.join(dir, 'archive.json'), 'utf8'));
    const own = () => JSON.parse(fs.readFileSync(path.join(app.dataDir, 'board.json'), 'utf8'));
    const j1 = item('i-sh-j1', 'Joint task', 'Joint', { subtasks: [{ id: 's-aaa-bbb', text: 'Step one', done: false }] });
    fs.writeFileSync(path.join(dir, 'board.json'), JSON.stringify({ projects: ['Joint'], projectColors: {}, items: [j1] }));
    const wait = async (cond, what) => {
      for (let n = 0; n < 60; n++) { try { if (cond()) return true; } catch (_) { /* not written yet */ } await new Promise(r => setTimeout(r, 100)); }
      ok(false, 'timed out: ' + what); return false;
    };
    const ji = id => sb().items.find(i => i.id === id);

    const ctx = await browser.newContext({ viewport: { width: 1300, height: 900 } });
    const page = await ctx.newPage();
    page.on('pageerror', e => ok(false, 'page error: ' + e.message));
    await page.goto(app.baseURL);
    await page.waitForSelector('.card[data-id="i-sh-j1"]');
    const setSel = (sel, v) => page.evaluate(([q, x]) => { const e = document.querySelector(q); e.value = x; e.dispatchEvent(new Event('change', { bubbles: true })); }, [sel, v]);
    const card = id => page.locator('.card[data-id="' + id + '"]');

    // priority, status (done) and a step tick land in the shared board
    await card('i-sh-j1').locator('[data-act="more"]').click();
    await page.click('#pop [data-a="edit"]');
    const opts = await page.evaluate(() => Array.from(document.getElementById('mProj').options).map(o => o.value));
    ok(opts.length === 1 && opts[0] === 'Joint', 'edit form offers only Joint: ' + opts);
    await setSel('#mPrio', 'critical');
    await page.click('#mSave');
    await wait(() => ji('i-sh-j1').prio === 'critical', 'priority in shared board');
    await card('i-sh-j1').locator('[data-act="more"]').click();
    await page.click('#pop [data-a="open"]');
    await page.locator('#detail .sub').nth(0).locator('.sub-cb').click();
    await wait(() => ji('i-sh-j1').subtasks[0].done === true, 'step tick in shared board');
    await page.keyboard.press('Escape');
    await card('i-sh-j1').locator('[data-act="done"]').click();
    await wait(() => ji('i-sh-j1').status === 'done', 'status in shared board');
    ok(!own().items.some(i => i.id === 'i-sh-j1'), 'shared item never written to the own board');

    // an own item's change still lands in the own board
    await card('i-sh-mine').locator('[data-act="done"]').click();
    await wait(() => own().items.find(i => i.id === 'i-sh-mine').status === 'done', 'own change in own board');

    // add to Joint
    await page.click('#addBtn');
    const addOpts = await page.evaluate(() => Array.from(document.getElementById('mProj').options).map(o => o.value));
    ok(addOpts.indexOf('Joint') >= 0 && addOpts.indexOf('Mine') >= 0, 'add form offers own and shared projects: ' + addOpts);
    await page.fill('#mTitleIn', 'Added to Joint');
    await setSel('#mProj', 'Joint');
    await page.click('#mSave');
    await wait(() => sb().items.some(i => i.title === 'Added to Joint'), 'new item in shared board');
    ok(!own().items.some(i => i.title === 'Added to Joint'), 'new shared item not on the own board');

    // quick add to Joint
    await page.click('#qaBtn');
    await setSel('#qaProj', 'Joint');
    await page.fill('#qaText', 'Quick one\nQuick two');
    await new Promise(r => setTimeout(r, 350));
    await page.click('#qaAdd');
    await wait(() => sb().items.filter(i => /^Quick/.test(i.title)).length === 2, 'quick add in shared board');
    ok(!own().items.some(i => /^Quick/.test(i.title)), 'quick-add items not on the own board');

    // no project list sent to the own board ever contains Joint
    ok(own().projects.indexOf('Joint') < 0, 'own board.json projects leave Joint out');

    // close Joint -> shared archive; reopen -> back in the shared board
    await page.click('#manageProj');
    await page.click('#plist .pcl[data-p="Joint"]');
    await page.click('#cOk');
    await wait(() => sb().projects.indexOf('Joint') < 0 && sa().projects.some(p => p.name === 'Joint') && sa().items.length >= 3, 'closed into the shared archive');
    ok(!fs.existsSync(path.join(app.dataDir, 'archive.json')) || !JSON.stringify(JSON.parse(fs.readFileSync(path.join(app.dataDir, 'archive.json'), 'utf8'))).includes('Joint'), 'own archive has no Joint');
    await page.click('#pClose');
    await page.click('#navArchive');
    await page.waitForSelector('#archList');
    await page.waitForSelector('#archProj option[value="Joint"]', { state: 'attached' });
    await setSel('#archProj', 'Joint');
    await page.click('#archBanner [data-act="reopen"]');
    await page.click('#cOk');
    await wait(() => sb().projects.indexOf('Joint') >= 0 && sb().items.length >= 3, 'reopened into the shared board');
    ok(own().projects.indexOf('Joint') < 0, 'own board still has no Joint');
    done();
  });
  // Step 4: my time and timer on a shared item live in the own board's sharedTime, never the shared repo.
  test('private time and timer on a shared item', async ({ browser, app }, testInfo) => {
    const { ok, done } = checks(testInfo);
    const dir = path.join(app.dataDir, 'shared', 'matt', 'triage-shared-joint');
    fs.mkdirSync(dir, { recursive: true });
    const sb = () => JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8'));
    const own = () => JSON.parse(fs.readFileSync(path.join(app.dataDir, 'board.json'), 'utf8'));
    const st = id => (own().sharedTime || {})[id] || [];
    fs.writeFileSync(path.join(dir, 'board.json'), JSON.stringify({ projects: ['Joint'], projectColors: {},
      items: [item('i-sh-j3', 'Timed task', 'Joint'), item('i-sh-j4', 'Doomed task', 'Joint')] }));
    const wait = async (cond, what) => {
      for (let n = 0; n < 60; n++) { try { if (cond()) return true; } catch (_) { /* not written yet */ } await new Promise(r => setTimeout(r, 100)); }
      ok(false, 'timed out: ' + what); return false;
    };
    const ctx = await browser.newContext({ viewport: { width: 1300, height: 900 } });
    const page = await ctx.newPage();
    page.on('pageerror', e => ok(false, 'page error: ' + e.message));
    await page.goto(app.baseURL);
    await page.waitForSelector('.card[data-id="i-sh-j3"]');
    const card = id => page.locator('.card[data-id="' + id + '"]');
    const noTime = () => sb().items.every(i => !i.time);

    // timer: start, stop
    await card('i-sh-j3').locator('[data-act="timer-start"]').click();
    await wait(() => own().timer && own().timer.shared === 'matt/triage-shared-joint' && own().timer.item === 'i-sh-j3', 'shared timer on own board');
    await page.locator('#timerBar .tb-stop').click();
    await wait(() => st('i-sh-j3').length === 1 && !own().timer, 'timer logged into sharedTime');
    ok(noTime(), 'shared board.json has no time after the timer');

    // popup: manual add, edit, delete
    await card('i-sh-j3').locator('[data-act="more"]').click();
    await page.evaluate(() => document.querySelector('#pop [data-a="open"]').click());
    await page.waitForSelector('#detail #timeSec');
    await page.fill('#timeSec [data-f="add-dur"]', '1h30');
    await page.keyboard.press('Enter');
    await wait(() => st('i-sh-j3').some(e => e.mins === 90), 'manual add in sharedTime');
    await page.locator('#timeSec .te', { hasText: '1h 30m' }).locator('.te-main').click();
    await page.fill('#timeSec [data-f="ed-dur"]', '2h');
    await page.keyboard.press('Enter');
    await wait(() => st('i-sh-j3').some(e => e.mins === 120), 'edit in sharedTime');

    // the Timesheet shows it
    await page.keyboard.press('Escape');
    await page.click('#navTimesheet');
    const row = page.locator('#tsBody tr.ts-item', { hasText: 'Timed task' });
    await row.waitFor();
    ok(/2h/.test(await row.textContent()), 'timesheet shows the shared item time');
    await page.click('#navBoard');

    await card('i-sh-j3').locator('[data-act="more"]').click();
    await page.evaluate(() => document.querySelector('#pop [data-a="open"]').click());
    await page.waitForSelector('#detail #timeSec');
    await page.locator('#timeSec .te', { hasText: '2h' }).locator('.te-rm').click();
    await wait(() => st('i-sh-j3').length === 1, 'delete in sharedTime');
    ok(noTime(), 'shared board.json never got time');
    await page.keyboard.press('Escape');

    // deleting a shared item while its timer runs clears the own timer, as for an own item
    await card('i-sh-j4').locator('[data-act="timer-start"]').click();
    await wait(() => own().timer && own().timer.item === 'i-sh-j4', 'timer on j4');
    await card('i-sh-j4').locator('[data-act="more"]').click();
    await page.click('#pop [data-a="del"]');
    await page.click('#cOk');
    await wait(() => !sb().items.some(i => i.id === 'i-sh-j4') && !own().timer, 'item deleted and own timer cleared');
    ok(await page.locator('#timerBar').isHidden(), 'timer bar gone');
    done();
  });
});
