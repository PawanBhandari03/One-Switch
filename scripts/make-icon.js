// Draws the app icon, the One Switch logo (a yellow button ring with a smile, on a dark rounded tile),
// as a 512x512 PNG. Same shapes as the #i-logo symbol in src/renderer/index.html (a 48-unit grid).
// No image libraries: pixels are computed here and written with zlib.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const S = 512;
const K = S / 48; // logo units to pixels
const px = Buffer.alloc(S * S * 4);
const smooth = (edge, d) => Math.max(0, Math.min(1, (edge - d) + 0.5)); // 1 inside, 0 outside, 1px antialias

// The smile: quadratic curve (17.5,25.5) -> (24,32) -> (30.5,25.5), sampled once.
const smile = [];
for (let i = 0; i <= 240; i++) {
  const t = i / 240;
  const x = (1 - t) * (1 - t) * 17.5 + 2 * (1 - t) * t * 24 + t * t * 30.5;
  const y = (1 - t) * (1 - t) * 25.5 + 2 * (1 - t) * t * 32 + t * t * 25.5;
  smile.push([x * K, y * K]);
}
const YELLOW = [255, 210, 31];

for (let y = 0; y < S; y++) {
  for (let x = 0; x < S; x++) {
    const i = (y * S + x) * 4;
    const cx = x + 0.5;
    const cy = y + 0.5;
    // rounded square tile (rx 13 units)
    const r = 13 * K;
    const qx = Math.max(Math.abs(cx - S / 2) - (S / 2 - r), 0);
    const qy = Math.max(Math.abs(cy - S / 2) - (S / 2 - r), 0);
    const tile = smooth(r, Math.hypot(qx, qy));
    let [R, G, B] = [20, 28, 46];
    // the button ring (radius 15, stroke 4.5)
    const d = Math.hypot(cx - S / 2, cy - S / 2);
    const ring = smooth(2.25 * K, Math.abs(d - 15 * K));
    // the smile (stroke 4, round caps)
    let ds = Infinity;
    if (cy > 23 * K && cy < 31 * K && cx > 14 * K && cx < 34 * K) for (const [sx, sy] of smile) ds = Math.min(ds, Math.hypot(cx - sx, cy - sy));
    const mouth = smooth(2 * K, ds);
    const a = Math.max(ring, mouth);
    R += (YELLOW[0] - R) * a; G += (YELLOW[1] - G) * a; B += (YELLOW[2] - B) * a;
    px[i] = R; px[i + 1] = G; px[i + 2] = B; px[i + 3] = 255 * tile;
  }
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
}
const raw = Buffer.alloc((S * 4 + 1) * S);
for (let y = 0; y < S; y++) px.copy(raw, y * (S * 4 + 1) + 1, y * S * 4, (y + 1) * S * 4);
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4); ihdr[8] = 8; ihdr[9] = 6;
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
]);
const out = path.join(__dirname, '..', 'assets', 'icon.png');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, png);
console.log('wrote', out);
