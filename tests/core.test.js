const test = require('node:test');
const assert = require('node:assert');
const { SwitchDetector } = require('../src/core/switch');
const { Scanner } = require('../src/core/scanner');
const { scoreCalibration, scanIntervalFor } = require('../src/core/calibration');
const C4 = require('../src/core/connect4');

// Feeds a value series sampled every 33 ms; returns presses.
function run(det, values, ctx = {}) {
  const presses = [];
  values.forEach((v, i) => {
    const p = det.update(i * 33, v, ctx);
    if (p) presses.push(p);
  });
  return presses;
}
const series = (spec) => spec.flatMap(([v, n]) => Array(n).fill(v));

test('a natural blink (~150 ms) is not a long blink; a 700 ms close is, once', () => {
  const det = new SwitchDetector('long-blink', { threshold: 0.15, release: 0.22 });
  assert.equal(run(det, series([[0.3, 30], [0.08, 5], [0.3, 30]])).length, 0);
  const det2 = new SwitchDetector('long-blink', { threshold: 0.15, release: 0.22 });
  const presses = run(det2, series([[0.3, 30], [0.08, 21], [0.3, 30]]));
  assert.equal(presses.length, 1);
  assert.equal(presses[0].onset, 30 * 33, 'press carries the onset time');
});

test('hysteresis: wobbling around the threshold while held gives one press', () => {
  const det = new SwitchDetector('brow-raise', { threshold: 0.4, release: 0.33 });
  // held 10 samples (330 ms, past the 250 ms hold), then wobbles between release and threshold
  const wobble = [0.3, 0.3, ...Array(10).fill(0.45), 0.39, 0.41, 0.38, 0.42, 0.36, 0.44, 0.3, 0.3];
  assert.equal(run(det, wobble).length, 1);
});

test('open mouth: short openings (speech) do not count, a held opening does', () => {
  const det = new SwitchDetector('mouth-open', { threshold: 0.3, release: 0.15 });
  assert.equal(run(det, series([[0.05, 10], [0.5, 9], [0.05, 5], [0.5, 8], [0.05, 10]])).length, 0); // ~300 ms each
  const det2 = new SwitchDetector('mouth-open', { threshold: 0.3, release: 0.15 });
  assert.equal(run(det2, series([[0.05, 10], [0.5, 21], [0.05, 10]])).length, 1); // ~700 ms
});

test('no face, no press', () => {
  const det = new SwitchDetector('brow-raise', { threshold: 0.4, release: 0.33 });
  assert.equal(run(det, series([[0.5, 30]]), { faceOk: false }).length, 0);
});

test('scanner: row-column scanning picks the item highlighted at the press onset', () => {
  const s = new Scanner({ intervalMs: 1000, firstHoldFactor: 1 });
  const rows = [[{ id: 'a' }, { id: 'b' }], [{ id: 'c' }, { id: 'd' }]];
  s.setLayout(rows, {}, 0);
  assert.deepEqual(s.state(), { level: 'rows', row: 0, col: -1 });
  s.tick(1000); // row 1
  assert.equal(s.state().row, 1);
  assert.deepEqual(s.press(1100, 1600), { entered: 1 });
  s.tick(2600); // item 1 of row 1 ('d')
  // The action began at 2500 (while 'c' was highlighted) and finished at 2700: 'c' is picked.
  const r = s.press(2500, 2700);
  assert.equal(r.picked.id, 'c');
});

test('scanner: skips disabled items and returns to rows after unanswered passes', () => {
  const s = new Scanner({ intervalMs: 100, firstHoldFactor: 1, loops: 2 });
  s.setLayout([[{ id: 'a' }, { id: 'x', disabled: true }, { id: 'b' }]], {}, 0);
  s.press(0, 0); // enter row 0 -> item a
  assert.equal(s.state().col, 0);
  s.tick(100);
  assert.equal(s.state().col, 2, 'disabled item skipped');
  s.tick(200); // wraps: pass 1
  s.tick(300);
  s.tick(400); // pass 2 -> back to rows
  assert.equal(s.state().level, 'rows');
});

test('calibration picks the action that is reliable and not the one that fires by itself', () => {
  // 20 s rest, then brow prompts (clean) and mouth prompts; mouth also opens during talking (suppressed by the SDK flag
  // only part of the time), eyes never close long.
  const samples = [];
  const marks = [];
  let t = 0;
  const push = (n, f) => { for (let i = 0; i < n; i++) { samples.push({ t, faceOk: true, talking: false, eye: 0.3, brow: 0.3, mouth: 0.05, happy: 5, ...f(i) }); t += 33; } };
  marks.push({ t, kind: 'phase', phase: 'rest' });
  push(600, (i) => ({ brow: 0.3 + (i % 7) * 0.002, mouth: 0.05 + (i % 5) * 0.003 }));
  for (const action of ['long-blink', 'brow-raise', 'mouth-open', 'smile']) {
    marks.push({ t, kind: 'phase', phase: `practice:${action}` });
    for (let n = 1; n <= 5; n++) {
      marks.push({ t, kind: 'prompt', action, n });
      push(15, () => ({}));
      push(20, () => (action === 'brow-raise' ? { brow: 0.42 } : action === 'mouth-open' ? { mouth: 0.5 } : action === 'smile' ? { happy: 80 } : { eye: 0.28 }));
      push(120, () => ({}));
    }
  }
  marks.push({ t, kind: 'phase', phase: 'talk' });
  // talking: some long open-mouth vowels (~700 ms) among normal speech
  push(600, (i) => ({ mouth: i % 60 < 21 ? 0.5 : 0.05, talking: true }));
  const { results, best } = scoreCalibration(samples, marks);
  const by = Object.fromEntries(results.map((r) => [r.action, r]));
  assert.equal(by['brow-raise'].hits, 5);
  assert.equal(by['brow-raise'].falses, 0);
  assert.equal(by['mouth-open'].hits, 5);
  assert.ok(by['mouth-open'].falses > 0, 'long openings while talking count against the mouth switch');
  assert.ok(by['long-blink'].hits < 5, 'eyes never really closed');
  assert.equal(best.action, 'brow-raise');
});

test('scan speed follows reaction time, within limits', () => {
  assert.equal(scanIntervalFor(300, 250), 1000);
  assert.ok(scanIntervalFor(1200, 450) > scanIntervalFor(600, 450));
  assert.equal(scanIntervalFor(9000, 450), 3000);
});

test('connect four: wins are found and the computer blocks an open three', () => {
  const b = C4.newBoard();
  [0, 1, 2].forEach((c) => C4.drop(b, c, 1));
  assert.equal(C4.computerMove(b, () => 0.5), 3);
  C4.drop(b, 3, 1);
  assert.equal(C4.winner(b).player, 1);
});
