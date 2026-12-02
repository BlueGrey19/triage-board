/**
 * Builds every app icon PNG from the two logo SVGs in public/icons/logo/:
 *   logo-stack.svg  the priority stack: menu mark, favicon
 *   logo-blip.svg   flat Blip: home-screen / app icon, GitHub App logo
 * Run: npm run icons. Edit the SVGs, then re-run this to update the PNGs.
 * Renders with Playwright (a dev dependency): Edge if installed, else Playwright's Chromium.
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('@playwright/test');

const ICONS = path.join(__dirname, '..', 'public', 'icons');
const LOGO = path.join(ICONS, 'logo');
const NAVY = '#0f1430';
const stack = fs.readFileSync(path.join(LOGO, 'logo-stack.svg'), 'utf8');
const blip = fs.readFileSync(path.join(LOGO, 'logo-blip.svg'), 'utf8');

// [svg, size, output file, scale of the artwork inside a navy square]
const JOBS = [
  ...[16, 32, 64, 128, 256, 512].map(s => [stack, s, 'logo/logo-stack-' + s + '.png', 1]),
  ...[180, 192, 256, 512, 1024].map(s => [blip, s, 'logo/logo-blip-' + s + '.png', 1]),
  [stack, 32, 'favicon-32.png', 1],
  [blip, 192, 'icon-192.png', 1],
  [blip, 512, 'icon-512.png', 1],
  [blip, 180, 'apple-touch-icon.png', 1],
  // Android crops maskable icons to a circle: keep Blip inside the middle 80%.
  [blip, 512, 'icon-maskable-512.png', 0.72]
];

async function launch() {
  try { return await chromium.launch({ channel: 'msedge' }); } catch (_) { return chromium.launch(); }
}

(async () => {
  const browser = await launch();
  const page = await browser.newPage({ viewport: { width: 1100, height: 1100 } });
  for (const [svg, size, file, scale] of JOBS) {
    const inner = Math.round(size * scale);
    await page.setContent('<style>html,body{margin:0}#c{width:' + size + 'px;height:' + size + 'px;background:' + NAVY +
      ';display:grid;place-items:center}svg{display:block;width:' + inner + 'px;height:' + inner + 'px}</style><div id="c">' + svg + '</div>');
    await page.locator('#c').screenshot({ path: path.join(ICONS, file) });
    console.log('wrote public/icons/' + file);
  }
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
