// Draws the app icon (a yellow switch dot with a soft ring on a dark rounded tile) as a 512x512 PNG.
// No image libraries: pixels are computed here and written with zlib.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const S = 512;
const px = Buffer.alloc(S * S * 4);
const smooth = (edge, d) => Math.max(0, Math.min(1, (edge - d) + 0.5)); // 1 inside, 0 outside, 1px antialias

for (let y = 0; y < S; y++) {
  for (let x = 0; x < S; x++) {
    const i = (y * S + x) * 4;
    // rounded square tile
    const r = 110;
    const qx = Math.max(Math.abs(x + 0.5 - S / 2) - (S / 2 - r), 0);
    const qy = Math.max(Math.abs(y + 0.5 - S / 2) - (S / 2 - r), 0);
    const tile = smooth(r, Math.hypot(qx, qy));
    let [R, G, B] = [14, 17, 22];
    const d = Math.hypot(x + 0.5 - S / 2, y + 0.5 - S / 2);
    // soft ring
    const ring = smooth(8, Math.abs(d - 170)) * 0.35;
    R += (255 - R) * ring; G += (212 - G) * ring; B += (0 - B) * ring;
    // the switch dot
    const dot = smooth(128, d);
    R += (255 - R) * dot; G += (212 - G) * dot; B += (0 - B) * dot;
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
