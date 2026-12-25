// Re-scores a "Find your switch" recording exactly as the app does, and prints the details
// behind the results (for tuning and for docs/VALIDATION.md).
//
//   node scripts/analyze-recording.js                 (latest recording)
//   node scripts/analyze-recording.js <file.jsonl>

const fs = require('fs');
const path = require('path');
const { decodeMetrics } = require('@smartspectra/node-sdk/messages');
const { faceFeatures } = require('../src/core/features');
const { ACTIONS, ACTION_IDS } = require('../src/core/switch');
const { scoreCalibration, restStats, quantile } = require('../src/core/calibration');

const dir = path.join(__dirname, '..', 'recordings');
const file = process.argv[2] || path.join(dir, fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort().pop());
const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
console.log('File:', path.basename(file));

const toNum = (v) => (v == null ? null : typeof v === 'object' ? Number(v.toString()) : Number(v));

// Same ingestion as src/renderer/app.js
function extract(rows) {
  const samples = [];
  const marks = [];
  let lastLmTs = 0;
  let prevKey = '';
  let repeats = 0;
  let talking = false;
  let happy = 0;
  let validation = 0;
  let stale = 0;
  const validationCounts = {};
  const fps = [];
  for (const r of rows) {
    if (r.type === 'mark' && (r.kind === 'phase' || r.kind === 'prompt')) marks.push({ ...r, t: r.wall });
    if (r.type === 'validation') { validation = r.code; validationCounts[r.code] = (validationCounts[r.code] || 0) + 1; }
    if (r.type === 'fps') fps.push(r.sent);
    if (r.type !== 'metrics') continue;
    const m = decodeMetrics(Buffer.from(r.b64, 'base64'));
    const f = m.face || {};
    if ((f.talking || []).length) talking = !!f.talking[f.talking.length - 1].detected;
    if ((f.expression || []).length) {
      const s = (f.expression[f.expression.length - 1].scores || []).find((x) => x.type === 5);
      happy = s ? s.confidence ?? 0 : 0;
    }
    for (const l of f.landmarks || []) {
      const ts = toNum(l.timestamp);
      const pts = l.value || [];
      if (!pts.length || ts <= lastLmTs) continue;
      lastLmTs = ts;
      const key = `${pts[1].x},${pts[1].y},${pts[33].x},${pts[263].y},${pts[14].y},${pts[159].y},${pts[386].y}`;
      repeats = key === prevKey ? repeats + 1 : 0;
      prevKey = key;
      if (repeats >= 30) { stale++; continue; }
      const feats = faceFeatures(pts);
      if (!feats) continue;
      samples.push({ t: ts / 1000, eye: feats.eye, brow: feats.brow, mouth: feats.mouth, happy, talking, faceOk: validation !== 1 && validation !== 2 });
    }
  }
  return { samples, marks, stale, validationCounts, fps };
}

const { samples, marks, stale, validationCounts, fps } = extract(rows);
const span = samples.length ? (samples[samples.length - 1].t - samples[0].t) / 1000 : 0;
console.log(`Face samples: ${samples.length} over ${span.toFixed(0)} s (${(samples.length / Math.max(1, span)).toFixed(1)}/s), repeated (stale) sets skipped: ${stale}`);
console.log(`Frame rate: median ${quantile(fps.filter((x) => x > 0), 0.5)}, p10 ${quantile(fps.filter((x) => x > 0), 0.1)}`);
console.log('Validation codes:', JSON.stringify(validationCounts), '(0 ok, 1 no face, 5 too dark, 12 motion)');
console.log('Phases:', marks.filter((m) => m.kind === 'phase').map((m) => m.phase).join(' > '));
const ended = marks.some((m) => m.phase === 'end');
if (!ended) console.log('NOTE: the session did not reach the end mark.');

console.log('\nRest baseline per feature (median, p2..p98):');
for (const id of ACTION_IDS) {
  const a = ACTIONS[id];
  const r = restStats(samples, marks, a.feature);
  console.log(`  ${a.feature.padEnd(6)} n=${r.values.length} median ${r.median?.toFixed(3)}  range ${r.p2?.toFixed(3)}..${r.p98?.toFixed(3)}`);
}

const { results, best } = scoreCalibration(samples, marks);
console.log('\nResults:');
for (const r of results) {
  if (!r.ok) { console.log(`  ${r.label.padEnd(14)} ${r.reason}`); continue; }
  console.log(`  ${r.label.padEnd(14)} hits ${r.hits}/${r.prompts}  false ${r.falses} (${r.falsePerMin.toFixed(2)}/min ${JSON.stringify(r.falseDuring)})  reaction ${r.reactionMs ?? '-'} ms  separation ${r.separation.toFixed(2)}  thr ${r.threshold.toFixed(3)} rel ${r.release.toFixed(3)}  score ${r.score.toFixed(1)}`);
}
console.log('Best:', best ? best.label : 'none');

// Natural blinks during rest: how long the eye openness stays below the long-blink threshold.
{
  const r = results.find((x) => x.action === 'long-blink' && x.ok);
  const ranges = [];
  const phases = marks.filter((m) => m.kind === 'phase');
  phases.forEach((p, i) => { if (p.phase === 'rest') ranges.push([p.t, phases[i + 1] ? phases[i + 1].t : Infinity]); });
  if (r && ranges.length) {
    const durs = [];
    let st = null;
    for (const s of samples) {
      if (!ranges.some(([a, b]) => s.t >= a && s.t < b)) { st = null; continue; }
      if (s.eye < r.threshold && st == null) st = s.t;
      if (s.eye >= r.threshold && st != null) { durs.push(Math.round(s.t - st)); st = null; }
    }
    console.log(`\nNatural blinks during rest (eye below the long-blink threshold ${r.threshold.toFixed(3)}): ${durs.length}; durations ms: ${durs.sort((a, b) => a - b).join(', ')}`);
  }
}

// Per condition: false triggers and how long that condition lasted.
{
  const end = samples.length ? samples[samples.length - 1].t : 0;
  const phases = marks.filter((m) => m.kind === 'phase');
  const dur = {};
  phases.forEach((p, i) => {
    const k = p.phase === 'rest' || p.phase === 'talk' ? p.phase : p.phase.startsWith('practice:') || p.phase.startsWith('intro:') ? 'other actions' : null;
    if (k) dur[k] = (dur[k] || 0) + ((phases[i + 1] ? phases[i + 1].t : end) - p.t);
  });
  console.log('\nFalse triggers by condition (count in seconds of that condition):');
  for (const r of results.filter((x) => x.ok)) {
    const by = { rest: 0, talk: 0, 'other actions': 0 };
    for (const [k, v] of Object.entries(r.falseDuring)) {
      const key = k === 'rest' || k === 'talk' ? k : 'other actions';
      by[key] += v;
    }
    const ownMs = phases.reduce((s, p, i) => s + ((p.phase === `practice:${r.action}` || p.phase === `intro:${r.action}`) ? ((phases[i + 1] ? phases[i + 1].t : end) - p.t) : 0), 0);
    const parts = Object.entries(by).map(([k, v]) => `${k} ${v} in ${Math.round(((dur[k] || 0) - (k === 'other actions' ? ownMs : 0)) / 1000)} s`);
    console.log(`  ${r.label.padEnd(14)} ${parts.join(' | ')}`);
  }
}

// Per prompt: the peak the person reached vs the threshold, to see near misses.
console.log('\nPer prompt peak (vs threshold):');
for (const r of results.filter((x) => x.ok)) {
  const a = ACTIONS[r.action];
  const peaks = marks.filter((m) => m.kind === 'prompt' && m.action === r.action).map((p) => {
    const win = samples.filter((s) => s.t >= p.t && s.t < p.t + 3500);
    if (!win.length) return 'no face';
    const v = a.dir > 0 ? Math.max(...win.map((s) => s[a.feature])) : Math.min(...win.map((s) => s[a.feature]));
    // longest run past threshold
    let run = 0; let bestRun = 0; let prev = null;
    for (const s of win) {
      if (a.dir * (s[a.feature] - r.threshold) >= 0) { run += prev ? s.t - prev : 0; prev = s.t; bestRun = Math.max(bestRun, run); } else { run = 0; prev = null; }
    }
    return `${v.toFixed(3)}${bestRun ? ` (${Math.round(bestRun)}ms)` : ''}`;
  });
  console.log(`  ${r.label.padEnd(14)} ${peaks.join('  ')}`);
}
