const { test, checks } = require('./helpers');

test.use({ seed: { projects: [], projectColors: {}, items: [] } });

const PLAIN = 'info "no placeholders here";\nx = {"a":{"b":1}};';
const WITH = 'org = {{org_id}};\nm = "{{module:Deals}}";\n// again {{org_id}}\nj = {"a":{"b":1}};';

test('placeholders', async ({ browser, app }, testInfo) => {
  const { ok, done } = checks(testInfo);
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const clip = async () => (await page.evaluate(() => navigator.clipboard.readText())).split('\r\n').join('\n'); // Windows adds CRs

  await page.goto(app.baseURL);
  await page.waitForSelector('#board');
  for (const [title, code] of [['Plain one', PLAIN], ['With holders', WITH]]) {
    await page.evaluate(({ title, code }) => fetch('/api/snippets', {
      method: 'POST', headers: { 'X-Triage': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, language: 'deluge', code })
    }), { title, code });
  }
  await page.reload();
  await page.click('#navSnips');
  const open = async title => { await page.locator('.sitem', { hasText: title }).click(); };
  const copyBtn = page.locator('[data-act="copy"]');
  const dlg = page.locator('#phBg');

  // 1. No placeholders: copies straight away
  await open('Plain one');
  ok(await page.locator('.ph-count').count() === 0, 'no chip without placeholders');
  await copyBtn.click();
  ok(!(await dlg.evaluate(e => e.classList.contains('open'))), 'no dialog without placeholders');
  await page.waitForFunction(t => navigator.clipboard.readText().then(x => x.split('\r\n').join('\n') === t), PLAIN, { timeout: 5000 }).catch(() => {});
  ok(await clip() === PLAIN, 'plain snippet copied immediately');

  // 2. Highlighting + chip
  await open('With holders');
  ok(await page.locator('.codebox code .ph').count() === 3, 'three placeholder spans');
  ok(await page.locator('.codebox code .hljs-string .ph').count() >= 1, 'placeholder inside a string is kept');
  ok((await page.locator('.ph-count').textContent()) === '2 placeholders', 'chip says 2 placeholders');
  ok((await page.locator('.codebox code').textContent()) === WITH, 'code text unchanged by highlighting');
  ok((await page.locator('.codebox .gutter').textContent()).trim().split('\n').length === 4, 'gutter has 4 lines');

  // 3. Dialog
  await copyBtn.click();
  ok(await dlg.evaluate(e => e.classList.contains('open')), 'dialog opens');
  const inputs = dlg.locator('input');
  ok(await inputs.count() === 2, 'two fields');
  const labels = await dlg.locator('label').allTextContents();
  ok(labels.join(',') === 'org_id,module', 'fields in order of appearance');
  ok(await inputs.nth(1).inputValue() === 'Deals', 'default prefilled');
  ok(await inputs.nth(1).getAttribute('placeholder') === 'Deals', 'default as placeholder attribute');
  ok(await inputs.nth(0).evaluate(e => e === document.activeElement), 'first field focused');

  // 4. Tab moves on
  await page.keyboard.press('Tab');
  ok(await inputs.nth(1).evaluate(e => e === document.activeElement), 'Tab focuses the second field');
  await inputs.nth(0).focus();

  // 5. Fill and Enter
  await page.keyboard.type('777');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !document.getElementById('phBg').classList.contains('open'));
  const filled = 'org = 777;\nm = "Deals";\n// again 777\nj = {"a":{"b":1}};';
  ok(await clip() === filled, 'filled text copied');
  ok(await copyBtn.evaluate(e => e === document.activeElement), 'focus returns to Copy');

  // 6. Remembered; Esc cancels without copying
  await page.evaluate(() => navigator.clipboard.writeText('UNCHANGED'));
  await copyBtn.click();
  ok(await inputs.nth(0).inputValue() === '777', 'org id remembered');
  await page.keyboard.press('Escape');
  ok(!(await dlg.evaluate(e => e.classList.contains('open'))), 'Esc closes dialog');
  ok(await clip() === 'UNCHANGED', 'Esc copies nothing');

  // 7. Copy as-is
  await copyBtn.click();
  await page.click('#phAsIs');
  ok(await clip() === WITH, 'Copy as-is copies the raw code');

  // 8. Empty field: default used, bare name kept
  await copyBtn.click();
  await inputs.nth(0).fill('');
  await inputs.nth(1).fill('');
  await page.click('#phOk');
  ok(await clip() === WITH.replace('{{module:Deals}}', 'Deals'), 'empty field uses default, else keeps {{name}}');

  // 9. Backdrop click cancels
  await copyBtn.click();
  await dlg.click({ position: { x: 4, y: 4 } });
  ok(!(await dlg.evaluate(e => e.classList.contains('open'))), 'backdrop click cancels');

  ok(errors.length === 0, 'no page errors: ' + errors.join('; '));
  await ctx.close();
  done();
});
