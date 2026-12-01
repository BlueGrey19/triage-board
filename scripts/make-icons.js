/**
 * Draws Blip (the crew mascot, idle mood) as pixel-art PNGs for the installable
 * app: node scripts/make-icons.js  (or: npm run icons). Pure Node, no packages:
 * the PNG is encoded with the built-in zlib. Blip's rows and colours are read
 * from public/mascot.js so the icons can't drift from the mascot.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const OUT = path.join(__dirname, '..', 'public', 'icons');
const BG = [0x0f, 0x14, 0x30];     // the app's dark panel colour
const FEET = [0x4a, 0x4f, 0x86];   // the mascot's feet token, lightened to show on dark
const EYE = '#67e8f9', MOUTH = '#1b1640';

// Blip's pixel rows and palette, straight from the mascot source.
const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'mascot.js'), 'utf8');
const m = /blip: \{[^]*?pal: (\{[^}]*\}),\s*rows: (\[[^\]]*\])/.exec(src);
if (!m) throw new Error('Could not find Blip in public/mascot.js');
const PAL = (0, eval)('(' + m[1] + ')');
const ROWS = (0, eval)('(' + m[2] + ')');

function hex(c) {
  if (c.indexOf('var(') === 0) return FEET;
  return [1, 3, 5].map(i => parseInt(c.substr(i, 2), 16));
}

// Blip as a 12x12 grid of [r,g,b] or null (body, then idle eyes and mouth).
function sprite() {
  const g = ROWS.map(row => row.split('').map(ch => (PAL[ch] ? hex(PAL[ch]) : null)));
  const set = (x, y, c) => { g[y][x] = hex(c); };
  [3, 8].forEach(x => { set(x, 4, EYE); set(x, 5, EYE); });
  set(5, 7, MOUTH); set(6, 7, MOUTH);
  return g;
}

// size: pixels; frac: how much of the icon Blip fills; radius: corner (fraction
// of size, 0 = square); transparent: leave the corners clear instead of filled.
function render(size, frac, radius) {
  const g = sprite();
  const cell = Math.max(1, Math.floor(size * frac / 12));
  const off = Math.floor((size - cell * 12) / 2);
  const buf = Buffer.alloc(size * size * 4);
  const r = radius * size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let col = BG, a = 255;
      const gx = Math.floor((x - off) / cell), gy = Math.floor((y - off) / cell);
      if (gx >= 0 && gx < 12 && gy >= 0 && gy < 12 && g[gy][gx]) col = g[gy][gx];
      if (r > 0) { // rounded corners, with a 1px soft edge
        const cx = Math.min(x + 0.5, size - x - 0.5), cy = Math.min(y + 0.5, size - y - 0.5);
        if (cx < r && cy < r) {
          const d = Math.hypot(r - cx, r - cy);
          a = Math.round(255 * Math.max(0, Math.min(1, r - d + 0.5)));
        }
      }
      const i = (y * size + x) * 4;
      buf[i] = col[0]; buf[i + 1] = col[1]; buf[i + 2] = col[2]; buf[i + 3] = a;
    }
  }
  return png(size, buf);
}

const CRC = (() => {
  const t = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(b) {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

fs.mkdirSync(OUT, { recursive: true });
const files = {
  'icon-192.png': render(192, 0.66, 0.2),
  'icon-512.png': render(512, 0.66, 0.2),
  // Maskable: full-bleed background, Blip well inside the 80% safe circle.
  'icon-maskable-512.png': render(512, 0.5, 0),
  // iOS rounds the corners itself and doesn't like transparency.
  'apple-touch-icon.png': render(180, 0.66, 0),
  'favicon-32.png': render(32, 0.75, 0.2)
};
Object.keys(files).forEach(f => {
  fs.writeFileSync(path.join(OUT, f), files[f]);
  console.log('wrote public/icons/' + f);
});
