// One Switch: renderer (all screens).
const { decodeMetrics } = require('@smartspectra/node-sdk/messages');
const { faceFeatures } = require('../core/features');
const { ACTIONS, ACTION_IDS, SwitchDetector } = require('../core/switch');
const { scoreCalibration, provisionalThreshold, restStats, scanIntervalFor, PROMPT_WINDOW_MS, EARLY_MS } = require('../core/calibration');
const { Scanner } = require('../core/scanner');
const C4 = require('../core/connect4');
const { ReplaySource } = require('../core/sources');

const api = window.oneSwitch;
const $ = (id) => document.getElementById(id);
const now = () => Date.now();
const sleepRaw = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- state
const state = {
  mode: 'none',          // none | live | replay | space
  screen: 'welcome',
  prevScreen: 'welcome',
  profile: null,
  settings: { intervalMs: 1500, sound: true, spaceSwitch: true },
  running: false,
};

const face = {
  pts: null, feats: null, lastSampleAt: 0, lastLmTs: 0, prevKey: '',
  talking: false, happy: 0, validation: 0, hint: '', fps: 0, frame: { w: 1280, h: 720 }, okSince: 0,
};
let fpsCount = 0;

// ---------------------------------------------------------------- helpers
function show(screen) {
  if (screen !== 'call') stopCallSound();
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== `s-${screen}`;
  if (screen !== 'settings') state.prevScreen = screen;
  state.screen = screen;
  document.querySelector('main').scrollTop = 0;
  placeCam();
  updateChips();
}

let toastTimer = null;
function toast(text, ms = 5000) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

// Sounds (Web Audio, generated locally).
let audio = null;
function beep(freq = 660, ms = 70, vol = 0.05, type = 'sine') {
  if (!state.settings.sound) return;
  try {
    audio = audio || new AudioContext();
    const o = audio.createOscillator();
    const g = audio.createGain();
    o.type = type;
    o.frequency.value = freq;
    g.gain.value = vol;
    g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + ms / 1000);
    o.connect(g).connect(audio.destination);
    o.start();
    o.stop(audio.currentTime + ms / 1000 + 0.02);
  } catch { /* audio unavailable */ }
}
const sndTick = () => beep(520, 40, 0.025, 'triangle');
const sndPick = () => { beep(660, 80, 0.06); setTimeout(() => beep(990, 110, 0.06), 80); };
const sndPrompt = () => beep(880, 160, 0.05, 'sine');
const sndCatch = () => { beep(784, 70, 0.06); setTimeout(() => beep(1175, 140, 0.06), 70); };

function flash() {
  const f = $('pressFlash');
  f.classList.add('on');
  setTimeout(() => f.classList.remove('on'), 60);
}

// ---------------------------------------------------------------- camera view
const camEl = $('cam');
const canvas = $('camCanvas');
const ctx = canvas.getContext('2d');
let previewImage = null;
// "Face points only": the camera picture is never drawn, just the points the SDK measured (privacy,
// and for screen recordings). Kept on this computer.
let dotsOnly = (() => { try { return localStorage.getItem('oneswitch-dotsonly') === '1'; } catch { return false; } })();

function placeCam() {
  const slot = state.screen === 'check' ? $('camSlotBig') : state.screen === 'calib' ? $('camSlotSide') : null;
  const on = state.mode === 'live' || state.mode === 'replay';
  // Not on Talk: the board fills the window there and the box would cover keys (the top bar still shows
  // "Face found" and the switch meter).
  camEl.classList.toggle('on', on && !['welcome', 'consent', 'settings', 'results', 'talk'].includes(state.screen));
  if (slot) {
    slot.appendChild(camEl);
    camEl.classList.add('docked');
  } else {
    document.body.appendChild(camEl);
    camEl.classList.remove('docked');
  }
  $('camBadge').textContent = state.mode === 'replay' ? 'RECORDED' : 'LIVE';
  $('camBadge').classList.toggle('replay', state.mode === 'replay');
}

const MESH_FEATURE_POINTS = {
  eye: [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246, 263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466],
  brow: [70, 63, 105, 66, 107, 336, 296, 334, 293, 300],
  mouth: [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308, 13, 312, 311, 310, 415, 82, 81, 80, 191],
};
MESH_FEATURE_POINTS.happy = MESH_FEATURE_POINTS.mouth;

function activeFeature() {
  if (state.screen === 'calib' && calib.currentAction) return ACTIONS[calib.currentAction].feature;
  if (state.profile && state.mode === 'live') return ACTIONS[state.profile.action].feature;
  return null;
}

function drawCam() {
  const W = canvas.width;
  const H = canvas.height;
  ctx.save();
  ctx.fillStyle = '#05070a';
  ctx.fillRect(0, 0, W, H);
  // Mirror so it feels like a mirror.
  ctx.translate(W, 0);
  ctx.scale(-1, 1);
  if (previewImage && state.mode === 'live' && !dotsOnly) ctx.drawImage(previewImage, 0, 0, W, H);
  const pts = face.pts;
  if (pts && now() - face.lastSampleAt < 600) {
    let sx;
    let sy;
    let ox = 0;
    let oy = 0;
    if (state.mode === 'live') {
      sx = W / face.frame.w;
      sy = H / face.frame.h;
    } else {
      // Recorded session: no video exists, so fit the face points into the view.
      let minX = Infinity; let maxX = -Infinity; let minY = Infinity; let maxY = -Infinity;
      for (const p of pts) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); }
      const s = Math.min((W * 0.6) / (maxX - minX || 1), (H * 0.85) / (maxY - minY || 1));
      sx = s; sy = s;
      ox = W / 2 - ((minX + maxX) / 2) * s;
      oy = H / 2 - ((minY + maxY) / 2) * s;
    }
    ctx.fillStyle = 'rgba(124,196,255,0.55)';
    for (let i = 0; i < pts.length; i += 2) ctx.fillRect(ox + pts[i].x * sx - 1, oy + pts[i].y * sy - 1, 2, 2);
    const feat = activeFeature();
    const level = Math.min(1, currentLevel());
    for (const [k, list] of Object.entries(MESH_FEATURE_POINTS)) {
      if (k === 'happy') continue;
      const hot = feat === k || (feat === 'happy' && k === 'mouth');
      ctx.fillStyle = hot ? `rgba(255,212,0,${0.6 + 0.4 * level})` : 'rgba(255,255,255,0.7)';
      const r = hot ? 3 + 2 * level : 2;
      for (const i of list) {
        const p = pts[i];
        if (!p) continue;
        ctx.beginPath();
        ctx.arc(ox + p.x * sx, oy + p.y * sy, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  ctx.restore();
  const msg = $('camMsg');
  const faceOk = isFaceOk();
  msg.classList.toggle('show', (state.mode === 'live' || state.mode === 'replay') && !faceOk && state.running);
  msg.textContent = face.hint && face.validation !== 0 ? face.hint : 'Looking for your face…';
}

api.sdk.onPreview((pixels, w, h, frameW, frameH) => {
  if (frameW && frameH) face.frame = { w: frameW, h: frameH };
  const data = new Uint8ClampedArray(pixels.buffer ? pixels.buffer : pixels, pixels.byteOffset || 0, w * h * 4);
  const img = new ImageData(new Uint8ClampedArray(data), w, h);
  if (!previewImage || previewImage.width !== w || previewImage.height !== h) {
    previewImage = new OffscreenCanvas(w, h);
  }
  previewImage.getContext('2d').putImageData(img, 0, 0);
  drawCam();
});

// ---------------------------------------------------------------- signals
const toNum = (v) => (v == null ? null : typeof v === 'object' ? Number(v.toString()) : Number(v));

function isFaceOk() {
  if (state.mode === 'space') return true;
  return now() - face.lastSampleAt < 500 && face.validation !== 1 && face.validation !== 2
    || (state.mode === 'replay' && face.validation !== 1 && face.validation !== 2 && face.pts);
}

function ingestMetrics(buf) {
  let m;
  try { m = decodeMetrics(buf); } catch { return; }
  const f = m.face || {};
  const talk = f.talking || [];
  if (talk.length) face.talking = !!talk[talk.length - 1].detected;
  const ex = f.expression || [];
  if (ex.length) {
    const s = (ex[ex.length - 1].scores || []).find((x) => x.type === 5);
    face.happy = s ? s.confidence ?? 0 : 0;
  }
  for (const l of f.landmarks || []) {
    const ts = toNum(l.timestamp);
    const pts = l.value || [];
    if (!pts.length || ts <= face.lastLmTs) continue;
    face.lastLmTs = ts;
    // Points are whole pixels, so a still face often repeats exactly. Only a face frozen for over a
    // second means the SDK lost tracking and is repeating the last one.
    const key = `${pts[1].x},${pts[1].y},${pts[33].x},${pts[263].y},${pts[14].y},${pts[159].y},${pts[386].y}`;
    face.repeats = key === face.prevKey ? (face.repeats || 0) + 1 : 0;
    face.prevKey = key;
    if (face.repeats >= 30) continue;
    const feats = faceFeatures(pts);
    if (!feats) continue;
    face.pts = pts;
    face.feats = feats;
    face.lastSampleAt = now();
    const sample = {
      t: ts / 1000, eye: feats.eye, brow: feats.brow, mouth: feats.mouth, happy: face.happy,
      talking: face.talking, faceOk: face.validation !== 1 && face.validation !== 2,
    };
    onSample(sample);
  }
}

function onValidation(code, _ts, hint) {
  face.validation = code;
  face.hint = hint || '';
}

function onSample(s) {
  if (calib.active) calibSample(s);
  else if (useDetector && isScanScreen()) {
    const press = useDetector.update(s.t, s[ACTIONS[useDetector.actionId].feature], { talking: s.talking, faceOk: s.faceOk });
    if (press) handlePress(press);
  }
  if (state.mode === 'replay') drawCam();
}

function currentLevel() {
  if (calib.active && calib.detector) return calib.detector.level;
  if (useDetector) return useDetector.level;
  return 0;
}

// ---------------------------------------------------------------- live SDK
let recorder = null; // { name, t0, pending[] } while a calibration is being recorded

function record(obj) {
  if (!recorder) return;
  recorder.pending.push(JSON.stringify({ t: now() - recorder.t0, ...obj }));
}
async function flushRecorder() {
  if (!recorder || !recorder.pending.length) return;
  const text = recorder.pending.join('\n') + '\n';
  recorder.pending = [];
  await api.recording.append(recorder.name, text);
}
setInterval(flushRecorder, 2000);

function u8ToB64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}

const ERROR_TEXT = {
  2: 'Presage did not accept the API key. Check it in Settings.',
  4: 'Your Presage credits are used up for now.',
  5: 'No internet connection: the SDK needs it to check the key when the camera starts.',
  7: 'The camera is busy or unavailable. Close other apps using it (or pick another camera) and try again.',
  14: 'The camera frame rate is too low. Add light in front of you, or use another camera.',
};

api.sdk.onEvent((name, ...args) => {
  if (state.mode !== 'live') return;
  switch (name) {
    case 'metrics': {
      const [buf, ts] = args;
      record({ type: 'metrics', ts, b64: u8ToB64(buf) });
      ingestMetrics(buf);
      break;
    }
    case 'validationStatus':
      record({ type: 'validation', code: args[0], ts: args[1], hint: args[2] });
      onValidation(args[0], args[1], args[2]);
      break;
    case 'processingStatus':
      record({ type: 'status', status: args[0] });
      if (args[0] === 3) state.running = true;
      if (args[0] === 5) state.running = false;
      break;
    case 'error': {
      const [code, message] = args;
      record({ type: 'error', code, message });
      toast(ERROR_TEXT[code] || `Camera/SDK problem: ${message}`, 9000);
      break;
    }
    case 'frameSentThrough':
      if (args[0]) fpsCount += 1;
      break;
  }
});
setInterval(() => {
  face.fps = fpsCount;
  fpsCount = 0;
  if (recorder) record({ type: 'fps', sent: face.fps, dropped: 0 });
}, 1000);

async function startCamera() {
  const camId = $('cameraSelect').value;
  if (camId) await api.sdk.setCamera(camId);
  state.mode = 'live';
  state.running = false;
  face.pts = null;
  face.lastSampleAt = 0;
  show('check');
  const res = await api.sdk.start();
  if (!res.ok) {
    toast(res.error.code === 'NO_KEY' ? 'Add your Presage API key in Settings first.' : `The camera could not start: ${res.error.message}`, 9000);
    await stopCamera();
  }
}

async function stopCamera() {
  calib.abort = true;
  calib.active = false;
  if (source) { await source.stop(); source = null; }
  if (state.mode === 'live') {
    try { await api.sdk.stop(); } catch { /* not running */ }
  }
  await flushRecorder();
  recorder = null;
  state.mode = 'none';
  state.running = false;
  useDetector = null;
  face.pts = null;
  previewImage = null;
  show('welcome');
}

// ---------------------------------------------------------------- camera check screen
function updateCheck() {
  if (state.screen !== 'check') return;
  const ok = isFaceOk();
  const setLi = (id, cls, text) => {
    const li = $(id);
    li.className = cls;
    li.querySelector('.ck-text').textContent = text;
  };
  if (!state.running && !face.pts) {
    setLi('ckFace', '', 'Starting the camera…');
  } else {
    setLi('ckFace', ok ? 'ok' : 'bad', ok ? 'Face found' : (face.hint || 'Looking for your face…'));
  }
  const dark = face.validation === 5;
  const bright = face.validation === 6;
  setLi('ckLight', !state.running ? '' : dark || bright ? 'warn' : 'ok', dark ? 'Too dark: add light in front of you' : bright ? 'Too bright: turn away from the window' : 'Light is fine');
  setLi('ckFps', !state.running ? '' : face.fps >= 25 ? 'ok' : face.fps >= 15 ? 'warn' : 'bad', state.running ? `Frame rate ${face.fps} per second${face.fps < 25 ? ' (more light helps)' : ''}` : 'Frame rate');
  if (ok) face.okSince = face.okSince || now();
  else face.okSince = 0;
  const steady = face.okSince && now() - face.okSince > 1500;
  $('btnBeginCalib').disabled = !steady;
  $('btnUseSaved').hidden = !state.profile;
  $('btnUseSaved').disabled = !steady;
  $('checkHint').textContent = !state.running ? 'Starting the camera (about 10 seconds)…'
    : steady ? 'Looks good. You can start.' : ok ? 'Hold still a moment…' : 'Move until the dots sit on your face.';
}

// ---------------------------------------------------------------- calibration game
const calib = {
  active: false, abort: false, samples: [], marks: [], currentAction: null, detector: null,
  prompt: null, tally: {}, rest: {}, countdownEnd: 0,
};

function renderTally() {
  $('tallyRows').innerHTML = ACTION_IDS.map((id) => {
    const t = calib.tally[id] || [];
    const flies = [0, 1, 2, 3, 4].map((i) => `<span class="fly ${t[i] === true ? 'hit' : t[i] === false ? 'miss' : ''}"></span>`).join('');
    return `<div class="tally-row ${calib.currentAction === id ? 'current' : ''}"><span>${ACTIONS[id].label}</span><span class="flies">${flies}</span></div>`;
  }).join('');
}

function setLantern(cls) {
  const l = $('lantern');
  l.classList.remove('lit', 'caught');
  if (cls) l.classList.add(cls);
}

// Applies one calibration step to the screen. Used live (we create the marks) and for a
// recorded session (the marks come from the recording).
function applyMark(mark) {
  calib.marks.push(mark);
  if (mark.kind === 'phase') {
    calib.countdownEnd = mark.duration ? performance.now() + mark.duration : 0;
    const [kind, actionId] = mark.phase.split(':');
    $('readAloud').hidden = kind !== 'talk';
    setLantern(null);
    if (kind === 'rest') {
      calib.currentAction = null;
      $('calibPhase').textContent = 'Step 1 · Rest';
      $('calibInstruction').textContent = 'Relax. Look at the lantern and blink normally.';
      $('calibSub').textContent = 'We learn what your face does when you are not choosing anything.';
    } else if (kind === 'intro' || kind === 'practice') {
      if (kind === 'intro') {
        calib.currentAction = actionId;
        // Rest is over: set this action's live-feedback threshold from your own rest range.
        const a = ACTIONS[actionId];
        const rest = restStats(calib.samples, calib.marks, a.feature);
        if (rest.values.length >= 10) {
          const { threshold, release } = provisionalThreshold(actionId, rest);
          calib.detector = new SwitchDetector(actionId, { threshold, release });
        } else {
          calib.detector = null;
        }
      }
      const a = ACTIONS[calib.currentAction];
      const idx = ACTION_IDS.indexOf(calib.currentAction) + 2;
      $('calibPhase').textContent = `Step ${idx} · ${a.label}`;
      $('calibInstruction').textContent = kind === 'intro' ? `Next: ${a.label}` : 'Wait for the lantern…';
      $('calibSub').textContent = `${a.how} Do it once each time the lantern lights, then relax.`;
    } else if (kind === 'talk') {
      calib.currentAction = null;
      calib.detector = null;
      $('calibPhase').textContent = 'Last step · Talk';
      $('calibInstruction').textContent = 'Now just talk. Read this out loud:';
      $('calibSub').textContent = 'No actions here: this checks that talking does not set the switch off.';
    } else if (kind === 'end') {
      finishCalibration();
    }
    renderTally();
  } else if (mark.kind === 'prompt') {
    calib.prompt = { action: mark.action, n: mark.n, t: mark.t, caught: false };
    setLantern('lit');
    sndPrompt();
    $('calibInstruction').textContent = `Now! ${ACTIONS[mark.action].label}`;
    const p = calib.prompt;
    setTimeout(() => {
      if (calib.prompt === p || (calib.prompt === null && calib.currentAction === mark.action)) {
        setLantern(null);
        $('calibInstruction').textContent = 'Relax… wait for the lantern';
      }
    }, 2600);
  }
}

function calibSample(s) {
  calib.samples.push(s);
  const p = calib.prompt;
  if (calib.detector && calib.currentAction) {
    const a = ACTIONS[calib.currentAction];
    const press = calib.detector.update(s.t, s[a.feature], { talking: s.talking, faceOk: s.faceOk });
    if (press && p && !p.caught && press.onset >= p.t - EARLY_MS && press.onset < p.t + PROMPT_WINDOW_MS) {
      p.caught = true;
      (calib.tally[p.action] ||= [])[p.n - 1] = true;
      setLantern('caught');
      sndCatch();
      $('calibInstruction').textContent = 'Caught it!';
      renderTally();
    }
  }
  if (p && !p.caught && s.t > p.t + PROMPT_WINDOW_MS) {
    (calib.tally[p.action] ||= [])[p.n - 1] = false;
    calib.prompt = null;
    renderTally();
  }
  const lvl = calib.detector ? Math.min(1.2, calib.detector.level) : 0;
  $('calibMeter').style.width = `${(lvl / 1.2) * 100}%`;
}

const REST_MS = 20000;
const INTRO_MS = 3500;
const TALK_MS = 20000;
const PROMPTS = 5;

async function runCalibrationLive() {
  calib.abort = false;
  const name = await api.recording.begin('find-your-switch');
  recorder = { name, t0: now(), pending: [] };
  record({ type: 'meta', version: 1, kind: 'find-your-switch', startedAt: new Date().toISOString(), app: 'one-switch' });
  const mark = (m) => {
    const full = { ...m, t: now() };
    record({ type: 'mark', ...m, wall: full.t }); // `t` in the file is the recording clock; `wall` is the real time
    applyMark(full);
  };
  const sleep = async (ms) => {
    const end = performance.now() + ms;
    while (performance.now() < end) {
      if (calib.abort) throw new Error('aborted');
      await sleepRaw(Math.min(100, end - performance.now()));
    }
  };
  try {
    mark({ kind: 'phase', phase: 'rest', duration: REST_MS });
    await sleep(REST_MS);
    for (const id of ACTION_IDS) {
      mark({ kind: 'phase', phase: `intro:${id}`, duration: INTRO_MS });
      await sleep(INTRO_MS);
      mark({ kind: 'phase', phase: `practice:${id}` });
      for (let n = 1; n <= PROMPTS; n++) {
        mark({ kind: 'prompt', action: id, n });
        await sleep(2600);
        // The next lantern waits until the face has relaxed (switch idle for 0.8 s, at most 6 s), so
        // one long hold can't run into the next prompt.
        let idleSince = null;
        const until = performance.now() + 6000;
        while (performance.now() < until) {
          const idle = !calib.detector || (calib.detector.state === 'idle' && calib.detector.level < 0.6);
          if (!idle) idleSince = null;
          else if (idleSince == null) idleSince = performance.now();
          else if (performance.now() - idleSince > 800) break;
          await sleep(100);
        }
        await sleep(900 + Math.random() * 1300);
      }
    }
    mark({ kind: 'phase', phase: 'talk', duration: TALK_MS });
    await sleep(TALK_MS);
    mark({ kind: 'phase', phase: 'end' });
  } catch {
    /* aborted: camera turned off */
  }
}

function startCalibration() {
  Object.assign(calib, { active: true, samples: [], marks: [], currentAction: null, detector: null, prompt: null, tally: {} });
  useDetector = null;
  renderTally();
  show('calib');
  if (state.mode === 'live') runCalibrationLive();
}

let lastResults = null;
async function finishCalibration() {
  calib.active = false;
  calib.detector = null;
  calib.currentAction = null;
  const res = scoreCalibration(calib.samples, calib.marks);
  lastResults = res;
  if (recorder) {
    record({ type: 'mark', kind: 'results', results: res.results.map((r) => ({ ...r })) });
    await flushRecorder();
    lastResults.recording = recorder.name;
    recorder = null;
  }
  renderResults(res);
  show('results');
}

function fmtRate(r) {
  if (r == null) return '-';
  return r < 0.05 ? 'never' : `${r.toFixed(1)} / min`;
}

const ACTION_ICON = { 'long-blink': 'a-blink', 'brow-raise': 'a-brow', 'mouth-open': 'a-mouth', smile: 'a-smile' };

let chosenAction = null;
function renderResults(res) {
  chosenAction = res.best ? res.best.action : null;
  const cards = res.results.map((r) => {
    const head = `<div class="rcard-head"><svg class="act-ico"><use href="#${ACTION_ICON[r.action]}"/></svg><h3>${ACTIONS[r.action].label}</h3></div>`;
    if (!r.ok) return `<div class="rcard" data-action="${r.action}">${head}<p class="muted">Not enough data for this one.</p></div>`;
    const pct = Math.round((r.hits / r.prompts) * 100);
    const cls = (v, good, warn) => (v >= good ? 'good-t' : v >= warn ? 'warn-t' : 'bad-t');
    const fcls = r.falsePerMin < 0.3 ? 'good-t' : r.falsePerMin < 1 ? 'warn-t' : 'bad-t';
    const best = res.best && res.best.action === r.action;
    const where = Object.entries(r.falseDuring || {}).map(([k, v]) => `${v} ${k.split(':')[0] === 'practice' ? `during ${ACTIONS[k.split(':')[1]].label.toLowerCase()}` : `while ${k === 'talk' ? 'talking' : k === 'rest' ? 'resting' : k.split(':')[0]}`}`).join(', ');
    return `<div class="rcard ${best ? 'best' : ''}" data-action="${r.action}">
      ${head}
      <div class="rstat"><span class="k">Worked when asked</span><span class="v ${cls(pct, 80, 60)}">${r.hits} of ${r.prompts}</span><span class="bar"><i style="width:${pct}%"></i></span></div>
      <div class="rstat"><span class="k">Fired by itself</span><span class="v ${fcls}">${fmtRate(r.falsePerMin)}</span><span class="s">${where || 'not once'}</span></div>
      <div class="rstat"><span class="k">Reaction</span><span class="v">${r.reactionMs != null ? `${(r.reactionMs / 1000).toFixed(2)} s` : '-'}</span></div>
      <button class="ghost choose" data-action="${r.action}">${best ? 'Your switch' : 'Use this'}</button>
    </div>`;
  });
  $('resultRows').innerHTML = cards.join('');
  for (const b of document.querySelectorAll('button.choose')) {
    b.onclick = () => {
      chosenAction = b.dataset.action;
      for (const c of document.querySelectorAll('#resultRows .rcard')) c.classList.toggle('best', c.dataset.action === chosenAction);
      for (const bb of document.querySelectorAll('button.choose')) bb.textContent = bb.dataset.action === chosenAction ? 'Your switch' : 'Use this';
      updateResultLead();
    };
  }
  updateResultLead();
}

function updateResultLead() {
  const r = lastResults && lastResults.results.find((x) => x.action === chosenAction);
  if (!r) {
    $('resultTitle').textContent = 'No reliable switch found yet';
    $('resultLead').textContent = 'Try again with more light on your face, sitting a little closer.';
    $('btnUseSwitch').disabled = true;
    return;
  }
  const interval = scanIntervalFor(r.reactionMs, ACTIONS[r.action].holdMs);
  $('resultTitle').textContent = `Your switch: ${ACTIONS[r.action].label}`;
  $('resultLead').textContent = `It worked ${r.hits} of ${r.prompts} times when asked and fired by itself ${fmtRate(r.falsePerMin)}. `
    + `From your reaction time, the highlight will move every ${(interval / 1000).toFixed(1)} s.`;
  $('btnUseSwitch').disabled = false;
}

async function saveProfileFromResults() {
  const r = lastResults.results.find((x) => x.action === chosenAction);
  const thresholds = {};
  for (const x of lastResults.results) if (x.ok) thresholds[x.action] = { threshold: x.threshold, release: x.release };
  state.profile = {
    version: 1,
    action: r.action,
    thresholds,
    calibratedAt: new Date().toISOString(),
    results: lastResults.results.map(({ action, hits, prompts, falses, falsePerMin, reactionMs, ok }) => ({ action, hits, prompts, falses, falsePerMin, reactionMs, ok })),
    recording: lastResults.recording || null,
  };
  state.settings.intervalMs = scanIntervalFor(r.reactionMs, ACTIONS[r.action].holdMs);
  await persist();
}

async function persist() {
  if (!state.profile) return;
  state.profile.settings = state.settings;
  await api.profile.save(JSON.stringify(state.profile));
}

// ---------------------------------------------------------------- switch in use
let useDetector = null;

function armDetector() {
  useDetector = null;
  if (state.mode !== 'live' || !state.profile) return;
  const t = state.profile.thresholds[state.profile.action];
  if (!t) return;
  useDetector = new SwitchDetector(state.profile.action, { threshold: t.threshold, release: t.release });
}

const isScanScreen = () => ['home', 'talk', 'game', 'call'].includes(state.screen);

function handlePress(press) {
  flash();
  if (!isScanScreen()) return;
  const t = now();
  if (resting) {
    resting = false;
    $('homeHint').textContent = 'Wait for the highlight, then do your action.';
    scanner.reset(t);
    renderScan();
    sndPick();
    return;
  }
  const r = scanner.press(Math.min(press.onset, t), t);
  logUse({ screen: state.screen, onset: press.onset, at: t, entered: r ? r.entered ?? null : null, picked: r && r.picked ? r.picked.label || r.picked.id || `column ${r.picked.col + 1}` : null });
  if (!r) return;
  sndPick();
  if (r.picked) {
    const el = r.picked.el;
    if (el) { el.classList.remove('picked'); void el.offsetWidth; el.classList.add('picked'); }
    r.picked.run();
  }
  renderScan();
}

document.addEventListener('keydown', (e) => {
  if (e.code !== 'Space' || e.repeat) return;
  const tag = (e.target && e.target.tagName) || '';
  if (state.screen === 'settings' || tag === 'INPUT' || tag === 'SELECT') return;
  if (!(state.mode === 'space' || state.settings.spaceSwitch)) return;
  e.preventDefault();
  handlePress({ onset: now(), at: now() });
});

// Development-only use log (ONESWITCH_USELOG=1): every switch press and what it picked, for the
// held-out use test in docs/VALIDATION.md. Labels and times only.
let useLogName = null;
async function logUse(entry) {
  if (!state.useLog) return;
  if (!useLogName) useLogName = await api.recording.begin('use-log');
  await api.recording.append(useLogName, JSON.stringify({ wall: now(), switch: state.mode === 'live' && state.profile ? state.profile.action : 'spacebar', ...entry }) + '\n');
}

// ---------------------------------------------------------------- scanner + loop
const scanner = new Scanner({ intervalMs: 1500 });
let resting = false;
let pausedBanner = null;

function setScanLayout(rows, opts) {
  scanner.intervalMs = state.settings.intervalMs;
  scanner.setLayout(rows, opts, now());
  renderScan();
}

function renderScan() {
  for (const el of document.querySelectorAll('.scan-on, .scan-row')) el.classList.remove('scan-on', 'scan-row');
  if (resting) return;
  const s = scanner.state();
  if (s.row < 0) return;
  if (s.level === 'rows') {
    const rowEl = scanner.rows[s.row].rowEl;
    if (rowEl) rowEl.classList.add('scan-row');
    else for (const it of scanner.rows[s.row]) if (it.el && !it.disabled) it.el.classList.add('scan-row');
  } else {
    const it = scanner.rows[s.row][s.col];
    if (it && it.el) it.el.classList.add('scan-on');
  }
  if (state.screen === 'game') highlightColumn();
}

function setPaused(on, text) {
  if (on && !pausedBanner) {
    pausedBanner = document.createElement('div');
    pausedBanner.className = 'paused-banner';
    document.body.appendChild(pausedBanner);
  }
  if (on) pausedBanner.textContent = text;
  if (!on && pausedBanner) { pausedBanner.remove(); pausedBanner = null; }
}

setInterval(() => {
  const t = now();
  // The switch meter in the top bar.
  const lvl = currentLevel();
  $('switchMeter').style.width = `${Math.min(100, (lvl / 1.2) * 100)}%`;
  updateCheck();
  if (calib.active && calib.countdownEnd) {
    const left = Math.max(0, Math.ceil((calib.countdownEnd - performance.now()) / 1000));
    $('calibCount').textContent = left ? `${left}s` : '';
  } else if (state.screen === 'calib') $('calibCount').textContent = '';
  if (!isScanScreen()) { setPaused(false); return; }
  // Safety: no face, no scanning (and no accidental picks).
  if (state.mode === 'live' && !isFaceOk()) {
    scanner.nextAt = t + scanner.intervalMs;
    setPaused(true, 'Paused: I can\'t see your face');
    return;
  }
  setPaused(false);
  if (resting) return;
  if (scanner.tick(t)) {
    renderScan();
    sndTick();
  }
}, 40);

setInterval(updateChips, 300);
function updateChips() {
  const live = state.mode === 'live' || state.mode === 'replay';
  $('camChip').hidden = !live;
  $('camChip').classList.toggle('replay', state.mode === 'replay');
  $('camChipText').textContent = state.mode === 'replay' ? 'Recorded session' : 'Camera on · nothing saved as video';
  $('btnStopCam').hidden = !live && state.mode !== 'space';
  $('btnStopCam').textContent = state.mode === 'live' ? 'Turn camera off' : 'Exit';
  $('faceChip').hidden = !live;
  const ok = isFaceOk();
  $('faceChip').className = `chip ${ok ? 'ok' : 'bad'}`;
  $('faceChipText').textContent = ok ? (face.talking ? 'Face · talking' : 'Face found') : 'No face';
  const showSwitch = isScanScreen();
  $('switchChip').hidden = !showSwitch;
  $('switchChipText').textContent = state.mode === 'live' && state.profile ? `Switch: ${ACTIONS[state.profile.action].label}` : 'Switch: spacebar';
}

// ---------------------------------------------------------------- home
function openHome() {
  show('home');
  armDetector();
  const items = [
    { id: 'call', icon: 'i-bell', label: 'Call for help', sub: 'Rings and says "I need help"', run: openCall, cls: 'call' },
    { id: 'talk', icon: 'i-talk', label: 'Talk', sub: 'Say phrases out loud', run: openTalk },
    { id: 'game', icon: 'i-game', label: 'Connect Four', sub: 'Play the computer', run: openGame },
    { id: 'rest', icon: 'i-moon', label: 'Rest', sub: 'Pause until you move', run: startRest },
    { id: 'recal', icon: 'i-target', label: 'Find my switch again', sub: 'The 3-minute test', run: () => askRecalibrate(items.find((x) => x.id === 'recal')) },
  ];
  const wrap = $('homeTiles');
  wrap.innerHTML = '';
  for (const it of items) {
    const el = document.createElement('div');
    el.className = `tile ${it.cls || ''}`;
    el.innerHTML = `<svg class="t-ico"><use href="#${it.icon}"/></svg><span>${it.label}</span><span class="sub">${it.sub}</span>`;
    el.onclick = () => it.run();
    wrap.appendChild(el);
    it.el = el;
  }
  resting = false;
  recalAsked = 0;
  $('homeHint').textContent = state.mode === 'live'
    ? 'Wait for the highlight, then do your action. Chatting? Pick Rest first.'
    : 'Wait for the highlight, then press the spacebar.';
  setScanLayout([items], { linear: true });
}

// The test takes about 3 minutes, so one stray action (a smile while chatting) must not start it.
// The first pick only asks; a second pick of the same tile within 12 s starts it.
const RECAL_CONFIRM_MS = 12000;
var recalAsked = 0;
var recalTimer = null;
function askRecalibrate(it) {
  if (state.mode !== 'live') { toast('Turn on the camera to run the test.'); return; }
  const now = performance.now();
  if (recalAsked && now - recalAsked < RECAL_CONFIRM_MS) {
    recalAsked = 0;
    clearTimeout(recalTimer);
    startCalibration();
    return;
  }
  recalAsked = now;
  it.el.querySelector('span:nth-child(2)').textContent = 'Start the test?';
  it.el.querySelector('.sub').textContent = 'Pick this again to start. Otherwise nothing happens.';
  clearTimeout(recalTimer);
  recalTimer = setTimeout(() => {
    recalAsked = 0;
    if (!it.el.isConnected) return;
    it.el.querySelector('span:nth-child(2)').textContent = 'Find my switch again';
    it.el.querySelector('.sub').textContent = 'The 3-minute test';
  }, RECAL_CONFIRM_MS);
}

// ---------------------------------------------------------------- call for help
// A call bell pressed with the face: a loud chime and a spoken request, repeated until the person
// (with their switch) or a helper (mouse, keyboard) stops it. Always audible, even with sounds off.
let callTimer = null;
function alarm() {
  try {
    audio = audio || new AudioContext();
    const t0 = audio.currentTime;
    [0, 0.32, 0.64].forEach((d, i) => {
      const o = audio.createOscillator();
      const g = audio.createGain();
      o.type = 'triangle';
      o.frequency.value = i === 1 ? 660 : 880;
      g.gain.setValueAtTime(0.0001, t0 + d);
      g.gain.exponentialRampToValueAtTime(0.35, t0 + d + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.28);
      o.connect(g).connect(audio.destination);
      o.start(t0 + d);
      o.stop(t0 + d + 0.3);
    });
  } catch { /* audio unavailable */ }
}
function ringOnce() {
  alarm();
  setTimeout(() => { if (callTimer) speak('I need help, please come.'); }, 1100);
}
function stopCallSound() {
  if (!callTimer) return;
  clearInterval(callTimer);
  callTimer = null;
  try { speechSynthesis.cancel(); } catch { /* no voices */ }
}
function openCall() {
  show('call');
  armDetector();
  const items = [{ label: "I'm OK now, stop", icon: 'i-check', run: () => { stopCallSound(); openHome(); } }];
  const wrap = $('callTiles');
  wrap.innerHTML = '';
  for (const it of items) {
    const el = document.createElement('div');
    el.className = 'tile';
    el.innerHTML = `<svg class="t-ico"><use href="#${it.icon}"/></svg><span>${it.label}</span>`;
    el.onclick = () => it.run();
    wrap.appendChild(el);
    it.el = el;
  }
  setScanLayout([items], { linear: true });
  callTimer = setInterval(ringOnce, 6000);
  ringOnce();
}

function startRest() {
  resting = true;
  renderScan();
  $('homeHint').textContent = 'Resting. Do your action when you want the highlight back.';
}

// ---------------------------------------------------------------- talk
const DEFAULT_PHRASES = [
  { label: 'Quick', phrases: ['Yes', 'No', 'Thank you', 'Please wait'] },
  { label: 'Needs', phrases: ['Water, please', 'Toilet, please', 'Turn me over', 'Too hot', 'Too cold'] },
  { label: 'Feelings', phrases: ["I'm in pain", "I'm tired", "I'm OK", "I'm uncomfortable"] },
  { label: 'People', phrases: ['I love you', 'Call my family', 'Can you come here?', "Let's play a game"] },
];
// Family or carers can edit the phrases in Settings; they are kept on this computer (localStorage).
const PHRASES_KEY = 'oneswitch-phrases';
const MAX_PER_GROUP = 6;
function loadPhrases() {
  try {
    const saved = JSON.parse(localStorage.getItem(PHRASES_KEY) || 'null');
    if (Array.isArray(saved) && saved.length === DEFAULT_PHRASES.length) {
      return DEFAULT_PHRASES.map((g, i) => ({ label: g.label, phrases: (saved[i] || []).filter((p) => typeof p === 'string' && p.trim()).slice(0, MAX_PER_GROUP) }));
    }
  } catch { /* fall back to the defaults */ }
  return DEFAULT_PHRASES.map((g) => ({ label: g.label, phrases: [...g.phrases] }));
}
let PHRASE_GROUPS = loadPhrases();
function renderPhraseEditor(groups = PHRASE_GROUPS) {
  $('phraseEdit').innerHTML = groups.map((g, i) =>
    `<label><span>${g.label}</span><textarea rows="6" data-group="${i}" spellcheck="true">${g.phrases.join('\n').replace(/</g, '&lt;')}</textarea></label>`).join('');
}
$('btnSavePhrases').onclick = () => {
  const lists = [...document.querySelectorAll('#phraseEdit textarea')].map((ta) =>
    ta.value.split('\n').map((p) => p.trim()).filter(Boolean).slice(0, MAX_PER_GROUP));
  try { localStorage.setItem(PHRASES_KEY, JSON.stringify(lists)); } catch { /* storage unavailable */ }
  PHRASE_GROUPS = loadPhrases();
  renderPhraseEditor();
  toast('Phrases saved. Talk uses them now.');
};
$('btnResetPhrases').onclick = () => {
  try { localStorage.removeItem(PHRASES_KEY); } catch { /* storage unavailable */ }
  PHRASE_GROUPS = loadPhrases();
  renderPhraseEditor();
  toast('Back to the default phrases.');
};
const LETTER_ROWS = ['E T A O I N', 'S H R D L U', 'C M F W Y P', 'V B G K Q J X Z'];
let message = '';

function speak(text) {
  if (!text.trim()) return;
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 0.95;
    speechSynthesis.speak(u);
  } catch { /* no voices */ }
}

function setMessage(m) {
  message = m;
  $('message').textContent = message;
}

function openTalk() {
  show('talk');
  const board = $('talkBoard');
  board.innerHTML = '';
  const rows = [];
  const addRow = (items, label = '', kind = '') => {
    const rowEl = document.createElement('div');
    rowEl.className = `board-row ${kind}`;
    const lab = document.createElement('span');
    lab.className = 'row-label';
    lab.textContent = label;
    rowEl.appendChild(lab);
    for (const it of items) {
      const el = document.createElement('div');
      el.className = `key ${it.cls || ''}`;
      if (it.icon) el.innerHTML = `<svg class="ico"><use href="#${it.icon}"/></svg><span>${it.label}</span>`;
      else el.textContent = it.label;
      el.onclick = () => it.run();
      rowEl.appendChild(el);
      it.el = el;
    }
    board.appendChild(rowEl);
    items.rowEl = rowEl;
    rows.push(items);
  };
  for (const g of PHRASE_GROUPS) if (g.phrases.length) addRow(g.phrases.map((p) => ({ label: p, cls: 'phrase', run: () => { setMessage(p); speak(p); } })), g.label);
  for (const r of LETTER_ROWS) addRow(r.split(' ').map((ch) => ({ label: ch, run: () => setMessage(message + ch) })), '', 'letters');
  addRow([
    { label: 'Space', cls: 'action', run: () => setMessage(message + ' ') },
    { label: 'Delete', cls: 'action', run: () => setMessage(message.slice(0, -1)) },
    { label: 'Speak', icon: 'i-speaker', cls: 'action', run: () => speak(message) },
    { label: 'Clear', cls: 'action', run: () => setMessage('') },
    { label: 'Home', icon: 'i-home', cls: 'action', run: openHome },
  ], '', 'actions');
  setMessage(message);
  setScanLayout(rows);
}

// ---------------------------------------------------------------- Connect Four
const game = { board: C4.newBoard(), over: false, busy: false, you: 0, cpu: 0, win: null };

function renderBoard() {
  const g = $('c4');
  g.innerHTML = '';
  const winCells = new Set((game.win ? game.win.cells : []).map(([r, c]) => `${r},${c}`));
  for (let r = 0; r < C4.ROWS; r++) {
    for (let c = 0; c < C4.COLS; c++) {
      const h = document.createElement('div');
      const v = game.board[r][c];
      h.className = `hole ${v === 1 ? 'p1' : v === 2 ? 'p2' : ''} ${winCells.has(`${r},${c}`) ? 'win' : ''}`;
      h.dataset.col = c;
      g.appendChild(h);
    }
  }
  $('scoreYou').textContent = game.you;
  $('scoreCpu').textContent = game.cpu;
}

function highlightColumn() {
  for (const h of document.querySelectorAll('.hole.col-hi')) h.classList.remove('col-hi');
  const s = scanner.state();
  const it = s.level === 'items' && scanner.rows[s.row] ? scanner.rows[s.row][s.col] : null;
  if (it && it.col != null && !game.over) {
    for (const h of document.querySelectorAll(`.hole[data-col="${it.col}"]`)) if (!h.classList.contains('p1') && !h.classList.contains('p2')) h.classList.add('col-hi');
  }
}

function gameLayout() {
  const dropRow = $('dropRow');
  dropRow.innerHTML = '';
  const items = [];
  for (let c = 0; c < C4.COLS; c++) {
    const el = document.createElement('div');
    const full = !C4.canDrop(game.board, c);
    el.className = `drop-cell ${full ? 'full' : ''}`;
    el.textContent = '▼';
    dropRow.appendChild(el);
    const it = { col: c, el, disabled: full || game.over, run: () => playerMove(c) };
    el.onclick = () => !it.disabled && it.run();
    items.push(it);
  }
  const tiles = $('gameTiles');
  tiles.innerHTML = '';
  const extra = [
    { label: game.over ? 'Play again' : 'New game', icon: 'i-play', run: newGame },
    { label: 'Home', icon: 'i-home', run: openHome },
  ];
  for (const it of extra) {
    const el = document.createElement('div');
    el.className = 'tile';
    el.innerHTML = it.icon ? `<svg class="t-ico"><use href="#${it.icon}"/></svg><span>${it.label}</span>` : `<span>${it.label}</span>`;
    el.onclick = () => it.run();
    tiles.appendChild(el);
    it.el = el;
    items.push(it);
  }
  setScanLayout([items], { linear: true });
}

function newGame() {
  game.board = C4.newBoard();
  game.over = false;
  game.win = null;
  game.busy = false;
  $('gameStatus').textContent = 'Your turn';
  renderBoard();
  gameLayout();
}

function endIfOver() {
  const w = C4.winner(game.board);
  if (w) {
    game.over = true;
    game.win = w;
    if (w.player === 1) { game.you += 1; $('gameStatus').textContent = 'You win!'; speak('You win!'); }
    else { game.cpu += 1; $('gameStatus').textContent = 'The computer wins'; }
  } else if (C4.isFull(game.board)) {
    game.over = true;
    $('gameStatus').textContent = "It's a draw";
  }
  return game.over;
}

function playerMove(c) {
  if (game.over || game.busy || !C4.canDrop(game.board, c)) return;
  C4.drop(game.board, c, 1);
  renderBoard();
  if (endIfOver()) { renderBoard(); gameLayout(); return; }
  game.busy = true;
  $('gameStatus').textContent = 'Computer is thinking…';
  setTimeout(() => {
    C4.drop(game.board, C4.computerMove(game.board), 2);
    game.busy = false;
    if (!endIfOver()) $('gameStatus').textContent = 'Your turn';
    renderBoard();
    gameLayout();
  }, 700);
  gameLayout();
}

function openGame() {
  show('game');
  if (!game.board.flat().some(Boolean) || game.over) newGame();
  else { renderBoard(); gameLayout(); }
}

// ---------------------------------------------------------------- recorded session (no camera)
let source = null;
// The recorded session plays fast by default (it is about 3 minutes at 1×); the viewer can pick 2×, 5× or 10×.
let replaySpeed = 5;
function showSpeedChip(on) {
  $('speedChip').hidden = !on;
  for (const b of $('speedChip').querySelectorAll('button')) b.classList.toggle('on', Number(b.dataset.speed) === replaySpeed);
}
for (const b of $('speedChip').querySelectorAll('button')) {
  b.onclick = () => { replaySpeed = Number(b.dataset.speed); if (source) source.setSpeed(replaySpeed); showSpeedChip(!!source); };
}

async function startSample() {
  const text = await api.readSample();
  if (!text) { toast('No recorded session is bundled with this build yet.'); return; }
  state.mode = 'replay';
  state.running = true;
  face.pts = null;
  startCalibration();
  source = new ReplaySource(text, { speed: window.__replaySpeed || replaySpeed });
  showSpeedChip(true);
  source.on('metrics', (buf) => ingestMetrics(buf));
  source.on('validationStatus', (code, ts, hint) => onValidation(code, ts, hint));
  source.on('mark', (e) => {
    if (e.kind === 'phase' || e.kind === 'prompt') applyMark({ ...e, t: e.wall });
  });
  source.on('ended', () => {
    source = null;
    showSpeedChip(false);
    if (calib.active) finishCalibration();
  });
  source.start();
}

// ---------------------------------------------------------------- settings
async function openSettings() {
  const prev = state.screen;
  show('settings');
  state.prevScreen = prev === 'settings' ? state.prevScreen : prev;
  const info = await api.settings.get();
  const sel = $('setAction');
  sel.innerHTML = ACTION_IDS.map((id) => `<option value="${id}" ${state.profile && !state.profile.thresholds[id] ? 'disabled' : ''}>${ACTIONS[id].label}</option>`).join('');
  sel.value = state.profile ? state.profile.action : ACTION_IDS[0];
  sel.disabled = !state.profile;
  $('setProfileNote').textContent = state.profile
    ? `Set by your test on ${new Date(state.profile.calibratedAt).toLocaleString()}.`
    : 'Play "Find my switch" to set your switch. Until then, the spacebar works as the switch.';
  $('setSpeed').value = state.settings.intervalMs;
  $('setSpeedLabel').textContent = `${(state.settings.intervalMs / 1000).toFixed(1)} s`;
  $('setSound').checked = state.settings.sound;
  renderPhraseEditor();
  $('setSpace').checked = state.settings.spaceSwitch;
  $('setDotsOnly').checked = dotsOnly;
  $('setKeyStatus').textContent = info.keySource === 'env' ? 'Using the key from the .env file (development).'
    : info.keySource === 'saved' ? 'A key is saved, encrypted, on this computer.' : 'No key yet. Get a free one at physiology.presagetech.com.';
  $('setDataDir').textContent = `Data folder: ${info.dataDir}`;
}

$('setAction').onchange = async (e) => {
  if (!state.profile) return;
  state.profile.action = e.target.value;
  await persist();
  armDetector();
};
$('setSpeed').oninput = async (e) => {
  state.settings.intervalMs = Number(e.target.value);
  scanner.intervalMs = state.settings.intervalMs;
  $('setSpeedLabel').textContent = `${(state.settings.intervalMs / 1000).toFixed(1)} s`;
  await persist();
};
$('setSound').onchange = async (e) => { state.settings.sound = e.target.checked; await persist(); };
$('setDotsOnly').onchange = (e) => { dotsOnly = e.target.checked; try { localStorage.setItem('oneswitch-dotsonly', dotsOnly ? '1' : '0'); } catch { /* storage unavailable */ } };
$('setSpace').onchange = async (e) => { state.settings.spaceSwitch = e.target.checked; await persist(); };
$('btnSaveKey').onclick = async () => {
  try {
    await api.settings.saveKey($('setKeyInput').value);
    $('setKeyInput').value = '';
    toast('Key saved (encrypted on this computer).');
    openSettings();
    refreshWelcome();
  } catch (err) { toast(err.message); }
};
$('btnRemoveKey').onclick = async () => { await api.settings.removeKey(); openSettings(); refreshWelcome(); };
$('btnOpenData').onclick = () => api.data.openFolder();
$('btnDeleteAll').onclick = async () => {
  await api.data.deleteAll();
  state.profile = null;
  useDetector = null;
  toast('Deleted: your switch settings and every saved test.');
  openSettings();
};
$('btnSettingsBackTop').onclick = () => $('btnSettingsBack').onclick();
$('btnSettingsBack').onclick = () => {
  const back = state.prevScreen || 'welcome';
  if (back === 'home') openHome();
  else if (back === 'talk') openTalk();
  else if (back === 'game') openGame();
  else show(back);
};

// ---------------------------------------------------------------- welcome + wiring
async function refreshWelcome() {
  const info = await api.sdk.info();
  const sel = $('cameraSelect');
  const prev = sel.value;
  sel.innerHTML = info.cameras.map((c) => `<option value="${c.id}">${c.name || c.id}</option>`).join('') || '<option value="">No camera found</option>';
  if (prev && info.cameras.some((c) => c.id === prev)) sel.value = prev;
  $('keyNote').textContent = info.hasKey ? 'Presage key ready' : 'Live use needs your own free Presage key.';
  $('keyBox').className = `key-status ${info.hasKey ? 'ok' : 'missing'}`;
  $('btnKeySettings').textContent = info.hasKey ? 'Change' : 'Add key in Settings';
  $('btnStart').disabled = !($('consentTick').checked && info.hasKey && info.cameras.length);
  state.hasKey = info.hasKey;
  state.useLog = info.useLog;
  if (info.dev) {
    // Development-only test handle (never present in the installed app).
    window.__dev = {
      state,
      get detector() { return useDetector; },
      get results() { return lastResults; },
      forceLive() { state.mode = 'live'; },
    };
  }
}

$('consentTick').onchange = refreshWelcome;
$('btnStart').onclick = startCamera;
$('btnFind').onclick = () => { show('consent'); refreshWelcome(); };
$('btnConsentBack').onclick = () => show('welcome');
$('btnKeySettings').onclick = openSettings;
// The logo always goes back to the start page, like Exit (it also turns the camera off).
$('btnBrand').onclick = () => { if (state.mode === 'none') show('welcome'); else stopCamera(); };
$('btnSample').onclick = startSample;
$('btnSpace').onclick = () => { state.mode = 'space'; openHome(); };
$('btnStopCam').onclick = stopCamera;
$('btnSettings').onclick = openSettings;
$('btnBeginCalib').onclick = startCalibration;
$('btnUseSaved').onclick = openHome;
$('btnUseSwitch').onclick = async () => {
  if (state.mode === 'live') {
    await saveProfileFromResults();
    openHome();
  } else {
    toast('This was a recorded session, so the spacebar will be your switch.');
    state.mode = 'space';
    openHome();
  }
};
$('btnRecalib').onclick = () => (state.mode === 'live' ? startCalibration() : startSample());

// ---------------------------------------------------------------- landing demo (pure animation, no camera)
// The highlight steps across four phrases; on "Thank you" the face smiles, the switch fills and the
// phrase is "spoken". Shows the whole idea in a few seconds.
(function heroDemo() {
  const demo = $('heroDemo');
  const keys = [...document.querySelectorAll('#demoBoard .demo-key')];
  const meter = $('demoMeter');
  const caption = $('demoCaption');
  const say = $('demoSay');
  const TARGET = 2;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // A sparse face-landmark mesh, like the points the SDK tracks. Mouth points move when "smiling".
  const mesh = $('demoMesh');
  const NS = 'http://www.w3.org/2000/svg';
  const cx = 160, cy = 104;
  const pts = [];
  const add = (x, y, cls = '') => pts.push({ x, y, cls });
  for (let i = 0; i < 40; i++) { const a = (i / 40) * Math.PI * 2; add(cx + 58 * Math.cos(a), cy + 4 + 76 * Math.sin(a) * (Math.sin(a) > 0 ? 1 : 0.9)); }
  for (let i = 0; i < 5; i++) { add(cx - 50 + i * 9, cy - 34 - Math.sin((i / 4) * Math.PI) * 6, 'brow'); add(cx + 14 + i * 9, cy - 34 - Math.sin((i / 4) * Math.PI) * 6, 'brow'); }
  for (const ex of [cx - 32, cx + 32]) for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2; add(ex + 12 * Math.cos(a), cy - 14 + 5 * Math.sin(a), 'eye'); }
  for (let i = 0; i < 5; i++) add(cx, cy - 6 + i * 8);
  for (let i = -2; i <= 2; i++) add(cx + i * 6, cy + 30 - Math.abs(i) * 1.5);
  const mouth = [];
  for (let i = 0; i < 10; i++) {
    const t = i / 9, x = cx - 28 + t * 56, curve = Math.sin(t * Math.PI);
    mouth.push({ i: pts.length, x, rest: cy + 48 + (i % 2 ? 3 : -3) * curve, smile: cy + 46 - 12 * (1 - curve) + (i % 2 ? 10 : 2) * curve });
    add(x, cy + 48, 'mouth');
  }
  const dots = pts.map((p) => {
    const c = document.createElementNS(NS, 'circle');
    c.setAttribute('r', p.cls ? 2.4 : 1.9); c.setAttribute('class', p.cls);
    c.style.cx = `${p.x}px`; c.style.cy = `${p.y}px`;
    mesh.appendChild(c); return c;
  });
  const setSmile = (on) => mouth.forEach((m) => { dots[m.i].style.cy = `${on ? m.smile : m.rest}px`; });
  setSmile(false);
  const set = (i, { smile = false, level = 0, picked = false, text = '' } = {}) => {
    keys.forEach((k, j) => { k.classList.toggle('on', j === i); k.classList.toggle('picked', picked && j === i); });
    demo.classList.toggle('smiling', smile);
    setSmile(smile);
    meter.style.width = `${level * 100}%`;
    say.classList.toggle('show', picked);
    caption.textContent = text;
  };
  if (reduced) { set(TARGET, { smile: true, level: 1, picked: true, text: 'Smile held: "Thank you" is spoken.' }); return; }
  let step = 0;
  const frames = [
    () => set(0, { text: 'The highlight steps through the choices…' }),
    () => set(1, { text: 'The highlight steps through the choices…' }),
    () => set(2, { text: 'There it is. Smile…' }),
    () => set(2, { smile: true, level: 0.55, text: 'Smile…' }),
    () => set(2, { smile: true, level: 1, picked: true, text: 'Picked! "Thank you" is spoken out loud.' }),
    () => set(2, { picked: true, text: 'Picked! "Thank you" is spoken out loud.' }),
    () => set(-1, { text: 'Waiting for the highlight…' }),
  ];
  const durations = [1100, 1100, 650, 450, 1300, 1100, 700];
  const tick = () => {
    if (state.screen === 'welcome') frames[step]();
    const d = durations[step];
    step = (step + 1) % frames.length;
    setTimeout(tick, d);
  };
  tick();
}());

function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem('oneswitch-theme', t); } catch { /* storage unavailable */ }
}
applyTheme((() => { try { return localStorage.getItem('oneswitch-theme') || 'light'; } catch { return 'light'; } })());
$('btnTheme').onclick = () => applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');

(async function init() {
  const saved = await api.profile.get();
  if (saved) {
    state.profile = saved;
    if (saved.settings) Object.assign(state.settings, saved.settings);
  }
  await refreshWelcome();
  show('welcome');
  // Redraw the camera view regularly (for the recorded session and when no frames arrive).
  setInterval(() => { if (camEl.classList.contains('on')) drawCam(); }, 100);
})();
