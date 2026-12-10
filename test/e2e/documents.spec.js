// Project documents: the Documents dialog (links, uploads, preview, download, remove, the 10 MB limit) and the Agent view of a shared project.
// Local mode: I am 'me' (the Admin unless the server runs with ADMIN_USERS= and units.json says otherwise).
const fs = require('fs');
const path = require('path');
const { test, checks } = require('./helpers');

const item = (id, title, project) => ({ id, title, project, group: '', note: '', prio: 'medium', status: 'open', createdAt: '2026-12-01T00:00:00.000Z' });
const plain = { body: 0, color: 0, eyes: 'dots', hat: 'none', hatColor: null };
const readJ = f => JSON.parse(fs.readFileSync(f, 'utf8'));
// A tiny but valid one-page PDF.
const tinyPdf = () => {
  const objs = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>'];
  let out = '%PDF-1.4\n', xref = [];
  objs.forEach((o, i) => { xref.push(out.length); out += (i + 1) + ' 0 obj\n' + o + '\nendobj\n'; });
  const at = out.length;
  out += 'xref\n0 4\n0000000000 65535 f \n' + xref.map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('') + 'trailer\n<</Size 4/Root 1 0 R>>\nstartxref\n' + at + '\n%%EOF\n';
  return Buffer.from(out);
};
const open = async (browser, app, ok, width) => {
  const ctx = await browser.newContext({ viewport: { width: width || 1300, height: 900 } });
  const page = await ctx.newPage();
  page.on('pageerror', e => ok(false, 'page error: ' + e.message));
  await page.goto(app.baseURL);
  await page.waitForSelector('#whoName');
  return page;
};
const toProject = async (page, name) => { await page.click('[data-nav="project"][data-v="' + name + '"]'); await page.waitForSelector('[data-docs]'); };
const docsBtn = page => page.locator('[data-docs]');
const wait = async (ok, cond, what) => {
  for (let n = 0; n < 80; n++) { try { if (cond()) return true; } catch (_) { /* not yet */ } await new Promise(r => setTimeout(r, 100)); }
  ok(false, 'timed out: ' + what); return false;
};

test.use({ seed: { projects: ['Plan'], projectColors: {}, items: [item('i-dx-p1', 'Plan task', 'Plan')] } });

test.describe('documents', () => {
  test('links and uploads on a private project, preview, download, remove', async ({ browser, app }, testInfo) => {
    const { ok, done } = checks(testInfo);
    const page = await open(browser, app, ok);
    await toProject(page, 'Plan');
    ok(/Documents\s*0/.test(await docsBtn(page).textContent()), 'the button shows 0');
    const order = await page.locator('#stageBar .btn').allTextContents();
    ok(order.findIndex(t => /Documents/.test(t)) === order.findIndex(t => /Settings/.test(t)) - 1, 'Documents sits right before Settings');
    await docsBtn(page).click();
    await page.waitForSelector('#docBg.open');
    ok(/No documents yet/.test(await page.locator('#docBody').textContent()), 'empty state');
    ok(/Only you can see these/.test(await page.locator('#docBody').textContent()), 'private note');

    // a link: bad addresses are refused, a good one lands
    await page.click('#docBody [data-doc-mode="link"]');
    await page.fill('#docLinkName', 'Project plan');
    await page.fill('#docLinkUrl', 'javascript:alert(1)');
    await page.click('[data-doc-addlink]');
    ok(/must start with http/.test(await page.locator('.dx-err').textContent()), 'javascript: link refused in the browser');
    await page.fill('#docLinkName', 'Project plan');
    await page.fill('#docLinkUrl', 'https://workdrive.zoho.com/file/abc123');
    await page.click('[data-doc-addlink]');
    await page.waitForSelector('.dx-row');
    const row = page.locator('.dx-row').first();
    ok(/workdrive\.zoho\.com · Added by @me/.test(await row.textContent()), 'link row: host and who');
    const open_ = row.locator('a[target="_blank"]');
    ok(await open_.getAttribute('rel') === 'noopener noreferrer' && await open_.getAttribute('href') === 'https://workdrive.zoho.com/file/abc123', 'Open goes to a new tab, safely');
    ok(await row.locator('[data-doc-view]').count() === 0, 'no Preview on a link');

    // a PDF upload
    const pdf = tinyPdf();
    await page.click('#docBody [data-doc-mode="file"]');
    await page.setInputFiles('#docFile', { name: 'SOW v2.pdf', mimeType: 'application/pdf', buffer: pdf });
    await page.waitForSelector('.dx-row:has-text("SOW v2.pdf")');
    ok(/Documents\s*2/.test(await docsBtn(page).textContent()), 'count is 2');
    const meta = readJ(path.join(app.dataDir, 'board.json')).projectDocs.Plan;
    const doc = meta.find(d => d.kind === 'file');
    ok(doc && doc.size === pdf.length && doc.type === 'application/pdf' && doc.by === 'me', 'metadata on the board');
    ok(fs.readFileSync(path.join(app.dataDir, 'docs', doc.id, 'SOW v2.pdf')).equals(pdf), 'bytes stored under docs/');

    // preview: an iframe on the file route, with Download and Open in new tab
    await page.click('[data-doc-view="' + doc.id + '"]');
    await page.waitForSelector('#docViewBg.open iframe');
    ok((await page.locator('#dvBody iframe').getAttribute('src')).endsWith('/docs/' + doc.id + '/file'), 'iframe points at the file route');
    ok(await page.locator('#dvDown').isVisible() && await page.locator('#dvOpen').isVisible() && await page.locator('#dvClose').isVisible(), 'Download, Open and Close are there');
    ok(await page.locator('#dvTitle').textContent() === 'SOW v2.pdf', 'file name in the header');
    const inline = await page.request.get(app.baseURL + '/api/projects/Plan/docs/' + doc.id + '/file');
    ok(inline.headers()['content-type'] === 'application/pdf' && /^inline/.test(inline.headers()['content-disposition']) && inline.headers()['x-content-type-options'] === 'nosniff', 'served inline as a PDF with nosniff');
    await page.keyboard.press('Escape');
    ok(!(await page.locator('#docViewBg.open').count()) && await page.locator('#docBg.open').count() === 1, 'Escape closes the preview, not the dialog');

    // download
    const href = await page.locator('.dx-row:has-text("SOW v2.pdf") a[download]').getAttribute('href');
    ok(href.endsWith('/file?download=1'), 'download link');
    const dl = await page.request.get(app.baseURL + href);
    ok(/^attachment/.test(dl.headers()['content-disposition']) && (await dl.body()).equals(pdf), 'download serves the same bytes as an attachment');
    ok(await page.locator('.dx-row:has-text("SOW v2.pdf") a[download]').count() === 1, 'the link is a download link'); // clicking it leaves a stray Playwright download error at teardown

    // remove, with a confirm that names the project
    await page.click('[data-doc-rm="' + doc.id + '"]');
    ok(/Remove SOW v2\.pdf from Plan\? Everyone on the project loses access to it\./.test(await page.locator('#cMsg').textContent()), 'confirm text');
    await page.click('#cOk');
    await wait(ok, () => !readJ(path.join(app.dataDir, 'board.json')).projectDocs.Plan.some(d => d.id === doc.id), 'removed from the board');
    ok(!fs.existsSync(path.join(app.dataDir, 'docs', doc.id)), 'file deleted from disk');
    await page.click('[data-doc-done]');
    ok(/Documents\s*1/.test(await docsBtn(page).textContent()), 'count back to 1');
    done();
  });

  test('a file over 10 MB: clear message and a way to add it as a link instead', async ({ browser, app }, testInfo) => {
    const { ok, done } = checks(testInfo);
    const page = await open(browser, app, ok);
    await toProject(page, 'Plan');
    await docsBtn(page).click();
    await page.click('#docBody [data-doc-mode="file"]');
    await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.items.add(new File([new ArrayBuffer(14 * 1024 * 1024)], 'SOW-final.pdf', { type: 'application/pdf' })); // stubbed: never sent
      const inp = document.getElementById('docFile'); inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.waitForSelector('.dx-err');
    ok(/SOW-final\.pdf is 14 MB\. The limit is 10 MB\. Link to it instead\?/.test(await page.locator('.dx-err').textContent()), 'inline error text');
    await page.click('.dx-err [data-doc-mode="link"]');
    ok(await page.locator('#docLinkUrl').isVisible(), 'Add as a link opens the link form');
    ok(!fs.existsSync(path.join(app.dataDir, 'docs')), 'nothing was uploaded');
    done();
  });
});

test.describe('documents on a shared project', () => {
  const setup = (app, withUnits) => {
    const dir = path.join(app.dataDir, 'shared', 'matt', 'triage-shared-joint');
    fs.mkdirSync(dir, { recursive: true });
    const doc = { id: 'd-0123456789abcdef', name: 'SOW v2.pdf', kind: 'file', size: 1843000, type: 'application/pdf', by: 'matt', at: '2026-12-03T10:00:00.000Z' };
    fs.mkdirSync(path.join(dir, 'docs', doc.id), { recursive: true });
    fs.writeFileSync(path.join(dir, 'docs', doc.id, doc.name), tinyPdf());
    fs.writeFileSync(path.join(dir, 'board.json'), JSON.stringify({ projects: ['Joint'], projectColors: {}, items: [item('i-dx-j1', 'Joint task', 'Joint')], members: ['matt', 'me'], projectDocs: { Joint: [doc] } }));
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ description: 'Joint', owner: 'matt', collaborators: ['me'] }));
    const own = path.join(app.dataDir, 'board.json'), b = readJ(own);
    b.shared = [{ name: 'Joint', repo: 'matt/triage-shared-joint' }];
    fs.writeFileSync(own, JSON.stringify(b));
    if (withUnits) fs.writeFileSync(path.join(app.dataDir, 'units.json'), JSON.stringify({ units: [{ id: 'u-e2e00001', name: 'Code Red', members: ['me'], createdBy: 'me', createdAt: '2026-12-01T00:00:00.000Z', char: plain }], people: { me: 'agent' } }));
    return dir;
  };

  test('an Admin sees Remove; everyone sees the shared note', async ({ browser, app }, testInfo) => {
    const { ok, done } = checks(testInfo);
    setup(app, false);
    const page = await open(browser, app, ok);
    await toProject(page, 'Joint');
    ok(/Documents\s*1/.test(await docsBtn(page).textContent()), 'count from the shared board');
    await docsBtn(page).click();
    ok(/Everyone on this project can see these\./.test(await page.locator('#docBody').textContent()), 'shared note');
    ok(await page.locator('[data-doc-rm]').count() === 1, 'Remove is offered');
    done();
  });

  test.describe('as an Agent', () => {
    test.use({ serverEnv: { ADMIN_USERS: '' } });
    test('can add a link and see the file, but has no Remove', async ({ browser, app }, testInfo) => {
      const { ok, done } = checks(testInfo);
      const dir = setup(app, true);
      const page = await open(browser, app, ok);
      await toProject(page, 'Joint');
      await docsBtn(page).click();
      await page.waitForSelector('.dx-row');
      ok(await page.locator('[data-doc-view]').count() === 1 && await page.locator('#docBody a[download]').count() === 1, 'Preview and Download are there');
      ok(await page.locator('[data-doc-rm]').count() === 0, 'no Remove for an Agent on a shared project');
      await page.click('#docBody [data-doc-mode="link"]');
      await page.fill('#docLinkName', 'Plan');
      await page.fill('#docLinkUrl', 'https://example.com/plan');
      await page.click('[data-doc-addlink]');
      await page.waitForSelector('.dx-row:has-text("example.com")');
      ok(await page.locator('[data-doc-rm]').count() === 0, 'still no Remove');
      ok(readJ(path.join(dir, 'board.json')).projectDocs.Joint.length === 2 && readJ(path.join(dir, 'board.json')).log.length === 1, 'added to the shared board, with a change stamp');
      const r = await page.request.delete(app.baseURL + '/api/s/matt/triage-shared-joint/projects/Joint/docs/d-0123456789abcdef', { headers: { 'X-Triage': '1' } });
      ok(r.status() === 403 && (await r.json()).code === 'role', 'the server refuses the removal too');
      done();
    });
  });
});
