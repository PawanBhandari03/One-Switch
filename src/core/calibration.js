// "Find your switch": scores each face action from one calibration session and picks the one
// this person can do most reliably.
//
// Input: samples [{ t, eye, brow, mouth, happy, talking, faceOk }] (t in ms) and marks
// [{ t, kind: 'phase', phase } | { t, kind: 'prompt', action, n }].
// For each action: thresholds come from the person's own rest range and their own prompted peaks;
// then the real detector is replayed over the WHOLE session, so every press outside that action's
// prompt windows (rest, talking, the other actions) counts as a false trigger.

const { ACTIONS, ACTION_IDS, SwitchDetector } = require('./switch');

const PROMPT_WINDOW_MS = 3500;
const EARLY_MS = 400; // an action may start just before the lantern lights (people catch the rhythm)

function quantile(values, p) {
  if (!values.length) return NaN;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))];
}
const median = (v) => quantile(v, 0.5);

function phaseRanges(marks, endT) {
  const phases = marks.filter((m) => m.kind === 'phase');
  return phases.map((p, i) => ({ phase: p.phase, from: p.t, to: phases[i + 1] ? phases[i + 1].t : endT }));
}

// Baseline from the rest phase only (face visible, not talking).
function restStats(samples, marks, feature) {
  const end = samples.length ? samples[samples.length - 1].t : 0;
  const rest = phaseRanges(marks, end).filter((r) => r.phase === 'rest');
  const values = samples
    .filter((s) => s.faceOk && !s.talking && s[feature] != null && rest.some((r) => s.t >= r.from && s.t < r.to))
    .map((s) => s[feature]);
  return { values, median: median(values), p2: quantile(values, 0.02), p98: quantile(values, 0.98) };
}

// The rest value an action must go beyond: the far edge of the rest range, or the rest median for actions
// (long blink) whose natural version reaches the same depth and differs only in how long it lasts.
function restEdge(a, rest) {
  if (a.edgeFrom === 'median') return rest.median;
  return a.dir > 0 ? rest.p98 : rest.p2;
}

// Provisional threshold used for live feedback during calibration, before the action's own
// prompts have been seen: rest edge plus a fixed minimum change.
function provisionalThreshold(actionId, rest) {
  const a = ACTIONS[actionId];
  const edge = restEdge(a, rest);
  const threshold = edge + a.dir * a.minDelta;
  return { threshold, release: edge + a.dir * a.minDelta * 0.3 };
}

function scoreAction(actionId, samples, marks) {
  const a = ACTIONS[actionId];
  const rest = restStats(samples, marks, a.feature);
  const prompts = marks.filter((m) => m.kind === 'prompt' && m.action === actionId);
  const result = { action: actionId, label: a.label, prompts: prompts.length, ok: false };
  if (rest.values.length < 20 || !prompts.length) return { ...result, reason: 'not enough data' };

  const edge = restEdge(a, rest);
  const peaks = prompts.map((p) => {
    const win = samples.filter((s) => s.faceOk && s.t >= p.t && s.t < p.t + PROMPT_WINDOW_MS && s[a.feature] != null);
    if (!win.length) return null;
    return a.dir > 0 ? Math.max(...win.map((s) => s[a.feature])) : Math.min(...win.map((s) => s[a.feature]));
  }).filter((v) => v != null);
  const peak = median(peaks);
  const gap = a.dir * (peak - edge); // how far the typical action goes beyond anything seen at rest
  const separation = gap / Math.max(1e-6, rest.p98 - rest.p2);

  let threshold;
  let release;
  if (!(gap > a.minDelta * 0.5)) {
    // Not clearly separable from rest: fall back to the provisional rule; the replay will show the cost.
    ({ threshold, release } = provisionalThreshold(actionId, rest));
  } else {
    threshold = edge + a.dir * gap * 0.45;
    release = edge + a.dir * gap * 0.15;
  }

  // Replay the real detector over the whole session.
  const det = new SwitchDetector(actionId, { threshold, release });
  const presses = [];
  for (const s of samples) {
    const press = det.update(s.t, s[a.feature], { talking: s.talking, faceOk: s.faceOk });
    if (press) presses.push(press);
  }
  const used = new Set();
  const reactions = [];
  let falses = 0;
  let extras = 0;
  const falseDuring = {};
  const end = samples.length ? samples[samples.length - 1].t : 0;
  const ranges = phaseRanges(marks, end);
  // This action's own intro and practice round: extra presses there are the person being keen, not
  // the switch firing by itself, so they are counted apart and that time is left out of the rate.
  const own = (phase) => phase === `practice:${actionId}` || phase === `intro:${actionId}`;
  for (const press of presses) {
    const hit = prompts.findIndex((p, i) => !used.has(i) && press.onset >= p.t - EARLY_MS && press.onset < p.t + PROMPT_WINDOW_MS);
    if (hit >= 0) {
      used.add(hit);
      reactions.push(Math.max(0, press.onset - prompts[hit].t));
      continue;
    }
    const r = ranges.find((x) => press.onset >= x.from && press.onset < x.to);
    const k = r ? r.phase : 'other';
    if (own(k)) {
      extras += 1;
      continue;
    }
    falses += 1;
    falseDuring[k] = (falseDuring[k] || 0) + 1;
  }
  const ownMs = ranges.filter((x) => own(x.phase)).reduce((sum, x) => sum + (x.to - x.from), 0);
  const start = samples.length ? samples[0].t : 0;
  const minutesOutside = Math.max(0.1, (end - start - ownMs) / 60000);
  const hits = used.size;
  const falsePerMin = falses / minutesOutside;
  const reactionMs = reactions.length ? median(reactions) : null;
  // Reliability score: hits matter most, false triggers are costly, speed breaks ties.
  const score = (hits / prompts.length) * 100 - falsePerMin * 25 - (reactionMs ?? 3000) / 200;
  return {
    ...result, ok: true, hits, falses, extras, falsePerMin, falseDuring, reactionMs, separation, score,
    threshold, release, baseline: rest.median,
  };
}

function scoreCalibration(samples, marks) {
  const results = ACTION_IDS.map((id) => scoreAction(id, samples, marks));
  const ranked = results.filter((r) => r.ok).sort((x, y) => y.score - x.score);
  return { results, best: ranked[0] || null };
}

// Scan speed from the person's own reaction time: slower reactions get more time per item.
function scanIntervalFor(reactionMs, holdMs) {
  const base = (reactionMs ?? 1200) + holdMs * 0.5 + 400;
  return Math.round(Math.min(3000, Math.max(1000, base)) / 50) * 50;
}

module.exports = { scoreCalibration, scoreAction, provisionalThreshold, restStats, scanIntervalFor, quantile, PROMPT_WINDOW_MS, EARLY_MS };
