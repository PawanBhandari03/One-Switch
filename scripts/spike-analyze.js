// Reads a spike log (scripts/spike.js) and reports what a face switch can rely on:
// packet cadence, delivery lag, frame rate, landmark count, and how each action shows up
// in landmark features compared with resting and talking.
//
//   node scripts/spike-analyze.js                 (latest log)
//   node scripts/spike-analyze.js <file.jsonl>

const fs = require('fs');
const path = require('path');
const { decodeMetrics } = require('@smartspectra/node-sdk/messages');

const dir = path.join(__dirname, '..', 'spike-logs');
const file = process.argv[2] || path.join(dir, fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort().pop());
const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
console.log('File:', path.basename(file));

const toNum = (v) => (v == null ? null : typeof v === 'object' ? Number(v.toString()) : Number(v));
const q = (arr, p) => {
  if (!arr.length) return NaN;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))];
};
const f2 = (x) => (Number.isFinite(x) ? x.toFixed(2) : '-');
const f3 = (x) => (Number.isFinite(x) ? x.toFixed(3) : '-');

// ---- packets, cadence, lag ----
const metrics = rows.filter((r) => r.type === 'metrics');
const gaps = metrics.slice(1).map((m, i) => m.wall - metrics[i].wall);
console.log(`\nPackets: ${metrics.length}; arrival gap median ${q(gaps, 0.5)} ms, p90 ${q(gaps, 0.9)} ms`);

const fps = rows.filter((r) => r.type === 'fps').map((r) => r.sent);
const running = fps.filter((x) => x > 0);
console.log(`Frames sent through/s: median ${q(running, 0.5)}, p10 ${q(running, 0.1)}, min ${Math.min(...running)}`);

const errors = rows.filter((r) => r.type === 'error');
if (errors.length) console.log('Errors:', errors.map((e) => `${e.code} ${e.message}`).join(' | '));
const validations = {};
for (const r of rows.filter((x) => x.type === 'validation')) validations[r.code] = (validations[r.code] || 0) + 1;
console.log('Validation codes:', JSON.stringify(validations));

// ---- decode all frames: per landmark-set features with SDK timestamp ----
const frames = new Map(); // ts(us) -> {pts, arrival}
const blinkSamples = new Map();
const talkSamples = new Map();
const happy = new Map();
const lags = { landmarks: [], blink: [], expr: [] };
let pointCount = 0;

for (const r of metrics) {
  const m = decodeMetrics(Buffer.from(r.b64, 'base64'));
  const face = m.face || {};
  for (const l of face.landmarks || []) {
    const ts = toNum(l.timestamp);
    const pts = (l.value || []).map((p) => [p.x, p.y]);
    pointCount = Math.max(pointCount, pts.length);
    if (!frames.has(ts) && pts.length) {
      frames.set(ts, { pts, arrival: r.wall, stable: !!l.stable });
      lags.landmarks.push(r.wall - ts / 1000);
    }
  }
  for (const b of face.blinking || []) {
    const ts = toNum(b.timestamp);
    if (!blinkSamples.has(ts)) { blinkSamples.set(ts, b.detected ? 1 : 0); lags.blink.push(r.wall - ts / 1000); }
  }
  for (const b of face.talking || []) {
    const ts = toNum(b.timestamp);
    if (!talkSamples.has(ts)) talkSamples.set(ts, b.detected ? 1 : 0);
  }
  for (const e of face.expression || []) {
    const ts = toNum(e.timestamp);
    if (happy.has(ts)) continue;
    const s = (e.scores || []).find((x) => x.type === 5);
    happy.set(ts, s ? s.confidence ?? 0 : 0);
    lags.expr.push(r.wall - ts / 1000);
  }
}

console.log(`\nLandmark sets: ${frames.size} (points per set: ${pointCount})`);
console.log(`Blink samples: ${blinkSamples.size}, talking samples: ${talkSamples.size}, expression samples: ${happy.size}`);
for (const [k, v] of Object.entries(lags)) {
  console.log(`Delivery lag ${k.padEnd(9)} (arrival wall - SDK timestamp): median ${f2(q(v, 0.5))} ms, p90 ${f2(q(v, 0.9))} ms`);
}
const frameTs = [...frames.keys()].sort((a, b) => a - b);
const dts = frameTs.slice(1).map((t, i) => (t - frameTs[i]) / 1000);
console.log(`Landmark sample spacing: median ${f2(q(dts, 0.5))} ms`);

// ---- features (MediaPipe 478-point indexing) ----
const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
function features(p) {
  if (p.length < 468) return null;
  const iod = d(p[33], p[263]) || 1;
  const earL = d(p[159], p[145]) / (d(p[33], p[133]) || 1);
  const earR = d(p[386], p[374]) / (d(p[362], p[263]) || 1);
  const brow = (d(p[105], p[159]) + d(p[334], p[386])) / 2 / iod;
  const mouth = d(p[13], p[14]) / (d(p[61], p[291]) || 1);
  const width = d(p[61], p[291]) / iod;
  return { eye: (earL + earR) / 2, brow, mouth, width };
}
const series = frameTs.map((ts) => ({ ts, wall: ts / 1000, f: features(frames.get(ts).pts) })).filter((s) => s.f);
if (!series.length) {
  console.log('\nNo usable landmark features (point count not 478?). Stop here and inspect.');
  process.exit(0);
}

// ---- phases ----
const phases = rows.filter((r) => r.type === 'phase');
const phaseRange = (name) => {
  const i = phases.findIndex((p) => p.phase === name);
  return i < 0 ? null : [phases[i].wall, phases[i + 1] ? phases[i + 1].wall : Infinity];
};
const inRange = (rng) => series.filter((s) => s.wall >= rng[0] && s.wall < rng[1]);

const FEATS = ['eye', 'brow', 'mouth', 'width'];
function describe(label, list) {
  const parts = FEATS.map((k) => {
    const v = list.map((s) => s.f[k]);
    return `${k} p5 ${f3(q(v, 0.05))} p50 ${f3(q(v, 0.5))} p95 ${f3(q(v, 0.95))}`;
  });
  console.log(`  ${label.padEnd(8)} n=${String(list.length).padEnd(5)} ${parts.join(' | ')}`);
}
console.log('\nFeature distributions:');
const rest = phaseRange('rest');
const talk = phaseRange('talk');
if (rest) describe('rest', inRange(rest));
if (talk) describe('talk', inRange(talk));

// ---- per prompt: peak change after the prompt, and when it happened ----
const ACTION_FEATURE = { 'long-blink': ['eye', -1], 'brow-raise': ['brow', 1], 'mouth-open': ['mouth', 1], smile: ['width', 1] };
const restList = rest ? inRange(rest) : series.slice(0, 200);
const baseline = Object.fromEntries(FEATS.map((k) => [k, q(restList.map((s) => s.f[k]), 0.5)]));
const restSpread = Object.fromEntries(FEATS.map((k) => {
  const v = restList.map((s) => s.f[k]);
  return [k, Math.max(1e-6, q(v, 0.95) - q(v, 0.05))];
}));

console.log('\nPrompts (feature change vs rest median, in units of the rest p5..p95 spread):');
for (const p of rows.filter((r) => r.type === 'prompt')) {
  const [k, sign] = ACTION_FEATURE[p.action];
  const win = series.filter((s) => s.wall >= p.wall && s.wall < p.wall + 3500);
  if (!win.length) { console.log(`  ${p.action} #${p.n}: no frames`); continue; }
  let best = win[0];
  for (const s of win) if (sign * (s.f[k] - baseline[k]) > sign * (best.f[k] - baseline[k])) best = s;
  const z = (sign * (best.f[k] - baseline[k])) / restSpread[k];
  // first frame crossing half of the peak deviation = onset
  const half = baseline[k] + (best.f[k] - baseline[k]) / 2;
  const onset = win.find((s) => sign * (s.f[k] - half) >= 0);
  const blinkHit = [...blinkSamples].some(([ts, v]) => v && ts / 1000 >= p.wall && ts / 1000 < p.wall + 3500);
  const happyPeak = Math.max(0, ...[...happy].filter(([ts]) => ts / 1000 >= p.wall && ts / 1000 < p.wall + 3500).map(([, v]) => v));
  console.log(`  ${p.action.padEnd(10)} #${p.n}: ${k} peak ${f3(best.f[k])} (base ${f3(baseline[k])}), size ${f2(z)} spreads, onset ${onset ? Math.round(onset.wall - p.wall) : '-'} ms after prompt` +
    `${p.action === 'long-blink' ? `, SDK blink flag ${blinkHit ? 'yes' : 'NO'}` : ''}${p.action === 'smile' ? `, happy peak ${f2(happyPeak)}` : ''}`);
}

// ---- SDK blink flag: closed-eye run lengths ----
const bts = [...blinkSamples.keys()].sort((a, b) => a - b);
const runs = [];
let runStart = null;
for (const ts of bts) {
  const v = blinkSamples.get(ts);
  if (v && runStart == null) runStart = ts;
  if (!v && runStart != null) { runs.push((ts - runStart) / 1000); runStart = null; }
}
console.log(`\nSDK blink flag: ${runs.length} closed runs; durations ms p50 ${f2(q(runs, 0.5))}, p90 ${f2(q(runs, 0.9))}, max ${f2(Math.max(...runs, 0))}`);
if (rest) {
  const restBlinks = runs.length; // overall count printed above; rest-only below
  const inRest = [];
  runStart = null;
  for (const ts of bts) {
    const w = ts / 1000;
    if (w < rest[0] || w >= rest[1]) continue;
    const v = blinkSamples.get(ts);
    if (v && runStart == null) runStart = ts;
    if (!v && runStart != null) { inRest.push((ts - runStart) / 1000); runStart = null; }
  }
  console.log(`  during rest: ${inRest.length} natural blinks in ${Math.round((rest[1] - rest[0]) / 1000)} s; durations p50 ${f2(q(inRest, 0.5))}, max ${f2(Math.max(...inRest, 0))} ms (of ${restBlinks} total runs)`);
}
