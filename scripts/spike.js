// Timing spike: how fast and how cleanly do face actions reach us through the SmartSpectra SDK?
// Plain Node (no Electron). Prompts actions in the terminal with a beep and logs every SDK packet
// with its wall-clock arrival time, so scripts/spike-analyze.js can measure latency and false triggers.
//
//   node scripts/spike.js            (uses the first camera)
//   node scripts/spike.js --camera 1 (pick a camera by index from the printed list)
//   node scripts/spike.js --list     (just list cameras)

const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const { SmartSpectraSDK, CameraSelection, decodeMetrics } = require('@smartspectra/node-sdk');

const args = process.argv.slice(2);
const cameras = SmartSpectraSDK.availableCameras();
console.log('Cameras:');
cameras.forEach((c, i) => console.log(`  [${i}] ${c.name || c.id}`));
if (args.includes('--list')) process.exit(0);

const key = (process.env.PRESAGE_API_KEY || '').trim();
if (!key) {
  console.error('No PRESAGE_API_KEY in .env');
  process.exit(1);
}

const camIndex = args.includes('--camera') ? Number(args[args.indexOf('--camera') + 1]) : 0;
const cam = cameras[camIndex];
if (!cam) {
  console.error('No camera at index', camIndex);
  process.exit(1);
}

// 0 chest breathing, 11 face landmarks, 12 blinking, 13 talking, 14 expressions
const METRICS = [0, 11, 12, 13, 14];

const logDir = path.join(__dirname, '..', 'spike-logs');
fs.mkdirSync(logDir, { recursive: true });
const logFile = path.join(logDir, `spike-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`);
const out = fs.createWriteStream(logFile);
const log = (obj) => out.write(JSON.stringify({ wall: Date.now(), ...obj }) + '\n');
log({ type: 'meta', camera: cam.name || cam.id, metrics: METRICS });

const toNum = (v) => (v == null ? null : typeof v === 'object' ? Number(v.toString()) : Number(v));

let sent = 0, dropped = 0, packets = 0, running = false;
const sdk = new SmartSpectraSDK({ apiKey: key, requestedMetrics: METRICS, enableTelemetry: false });

// Status is a number (3 = kRunning). Start the prompts on "running" or on the first face packet,
// whichever comes first.
function begin() {
  if (running) return;
  running = true;
  runScript();
}
sdk.on('processingStatus', (s) => {
  log({ type: 'status', status: s });
  if (s === 3) begin();
});
sdk.on('validationStatus', (code, ts, hint) => log({ type: 'validation', code, ts: toNum(ts), hint }));
sdk.on('error', (code, message, retryable) => {
  log({ type: 'error', code, message, retryable });
  console.error('SDK error', code, message);
  if (!running) {
    console.error('\nThe camera did not start. Is another program (or an earlier test) using it? Close it and run again.');
    shutdown();
  }
});
// If no face data arrives within 40 s, stop instead of holding the camera forever.
setTimeout(() => {
  if (!running) {
    console.error('\nNo data from the camera after 40 s. Is another program using it? Close it and run again.');
    shutdown();
  }
}, 40000);
sdk.on('frameSentThrough', (ok) => (ok ? sent++ : dropped++));
sdk.on('metrics', (buf, ts) => {
  packets++;
  begin();
  const m = decodeMetrics(buf);
  const f = m.face || {};
  const lm = f.landmarks || [];
  const summary = {
    lmSets: lm.length,
    lmPoints: lm.length ? (lm[lm.length - 1].value || []).length : 0,
    lmTs: lm.map((l) => toNum(l.timestamp)),
    blink: (f.blinking || []).map((b) => [toNum(b.timestamp), b.detected ? 1 : 0]),
    talk: (f.talking || []).map((b) => [toNum(b.timestamp), b.detected ? 1 : 0]),
    exprTs: (f.expression || []).map((e) => toNum(e.timestamp)),
  };
  log({ type: 'metrics', ts: toNum(ts), b64: Buffer.from(buf).toString('base64'), summary });
});

setInterval(() => {
  log({ type: 'fps', sent, dropped });
  sent = 0;
  dropped = 0;
}, 1000);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const banner = (text) => console.log(`\n\x07>>>>>>>>>>  ${text}\n`);
async function countdown(label, seconds) {
  for (let s = seconds; s > 0; s -= 5) {
    console.log(`   ${label}: ${s} s left`);
    await sleep(Math.min(5, s) * 1000);
  }
}

const ACTIONS = [
  ['long-blink', 'CLOSE YOUR EYES for about one second, then open'],
  ['brow-raise', 'RAISE YOUR EYEBROWS, hold one second, relax'],
  ['mouth-open', 'OPEN YOUR MOUTH wide ("ah", no sound), one second, close'],
  ['smile', 'SMILE big, one second, relax'],
];

async function runScript() {
  // Let the signals settle.
  console.log('\nCamera is on and reading your face. Warming up for 8 seconds...');
  await sleep(8000);

  banner('STEP 1, REST: just sit, blink normally, do nothing on purpose');
  log({ type: 'phase', phase: 'rest' });
  await countdown('rest', 30);

  for (const [id, text] of ACTIONS) {
    banner(`NEXT: ${text}  (5 times, when you hear the beep)`);
    log({ type: 'phase', phase: `practice-${id}` });
    await sleep(4000);
    for (let i = 0; i < 5; i++) {
      banner(`NOW ${i + 1}/5: ${text}`);
      log({ type: 'prompt', action: id, n: i + 1 });
      await sleep(4500 + Math.random() * 2000);
    }
  }

  banner('LAST STEP, TALK: say anything out loud (introduce yourself), look around, act natural. NO deliberate actions.');
  log({ type: 'phase', phase: 'talk' });
  await countdown('talk', 25);

  banner('DONE, stopping');
  log({ type: 'phase', phase: 'end' });
  await shutdown();
}

async function shutdown() {
  try { await sdk.stopAsync(); } catch { /* already stopped */ }
  await sdk.destroy();
  out.end(() => {
    console.log('Saved', logFile);
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);

sdk.useCamera(CameraSelection.byId(cam.id), { width: 1280, height: 720, fps: 30 });
console.log(`\nStarting on camera [${camIndex}] ${cam.name || cam.id}. Startup takes about 10 seconds, please wait...`);
console.log('Keep this terminal visible: instructions appear here, each with a beep.\n');
sdk.start();
