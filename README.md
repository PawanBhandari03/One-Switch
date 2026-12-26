<p align="center"><img src="docs/icon.png" width="96" alt="One Switch logo"></p>

# One Switch

**A voice and a call bell, for people who can't move or speak.**

One Switch turns your webcam into a switch you press with your face, and finds the one face movement that works for you.

**[Download for Windows](https://github.com/PawanBhandari03/One-Switch/releases/latest)** · try it without a camera or an API key

People who can't use a keyboard, mouse or touch screen often use a *switch*: one big button, and a highlight that steps through the choices on screen. Press when the highlight is on what you want. Switches are standard assistive technology, but they are extra hardware, and the right one depends on what your body can do reliably.

One Switch makes the switch out of a face action, read through an ordinary webcam with the [Presage SmartSpectra SDK](https://smartspectra.presagetech.com/). A 3-minute game, **Find your switch**, tests four actions (a long blink, an eyebrow raise, an open mouth, a smile) and **measures** each one: how often it works when asked, how often it fires by itself, and how fast you are. The most reliable one becomes your switch, and the scan speed is set from your own reaction time. Then you can:

- **Call for help**: a chime and a spoken "I need help, please come." that repeat until someone comes and picks "I'm OK now, stop".
- **Talk**: say phrases out loud, grouped as **Quick** (yes, no, thank you, please wait), **Needs** (water, toilet, turn me over, too hot, too cold), **Feelings** (I'm in pain, I'm tired, I'm OK, I'm uncomfortable) and **People** (I love you, call my family, can you come here?), or spell anything on a scanning keyboard. Family or carers can **edit the phrases** in Settings to fit the person. Speech uses your computer's own voices.
- **Play Connect Four** against the computer, one switch press per move.
- **Rest**: stop the highlight until you do your action again, so chatting and smiling pick nothing.

Light and dark themes, large targets, and the Atkinson Hyperlegible typeface.

| | |
|---|---|
| ![The start screen](docs/screens/welcome.png) | ![Home: Call for help, Talk, Connect Four, Rest](docs/screens/home.png) |
| **Start screen** | **Home**: the highlight steps through the tiles |
| ![Talk: phrases grouped Quick, Needs, Feelings, People, and a keyboard](docs/screens/talk.png) | ![Calling for help](docs/screens/call.png) |
| **Talk**: phrases by group, or spell anything | **Call for help**: repeats until stopped |
| ![Find your switch results: four scorecards](docs/screens/results.png) | ![Connect Four](docs/screens/game.png) |
| **Your results**: each action measured | **Connect Four**, one press per move |

Built for the DEV × Presage SmartSpectra SDK Challenge: Round Two.

## How it uses SmartSpectra

The SDK runs in Electron's main process with native camera capture at 30 frames per second, with telemetry off. One Switch requests four face metrics and nothing else (no pulse, breathing or HRV):

| SmartSpectra metric | Used for |
|---|---|
| `FACE_LANDMARKS` (478 points, every frame) | eye openness, eyebrow height and mouth opening, each as a ratio of the face's own size so distance to the camera doesn't matter |
| `EXPRESSIONS` (happy score) | the smile switch |
| `TALKING`, `BLINKING` | talking is shown live in the top bar; both are recorded for the validation analysis |
| validation status (`NoFaceFound`, `TooDark`, …) | the camera check, and **no face, no scanning**: the highlight pauses whenever the face is lost, so nothing can be chosen by accident |

```mermaid
flowchart LR
  CAM[Webcam] --> SDK["SmartSpectra SDK<br/>main process, 30 fps"]
  SDK -->|478 landmarks| FEAT["features.js<br/>eye / brow / mouth ratios"]
  SDK -->|happy score| SW
  FEAT --> SW["switch.js<br/>threshold · hold · hysteresis"]
  SDK -->|no face or too dark| PAUSE[Pause scanning]
  SW -->|press + onset time| SCAN["scanner.js<br/>row-column scanning"]
  SCAN --> CALL[Call for help]
  SCAN --> TALK[Talk: speak a phrase]
  SCAN --> GAME[Connect Four]
```

How a face action becomes a clean switch press (`src/core/switch.js`):

- **Personal thresholds.** Each threshold sits between *your* resting range (from the first 20 s of the game) and *your* prompted actions, not a fixed number.
- **Minimum hold.** Most natural blinks in my recordings lasted under 300 ms; the long-blink switch needs 350 ms (a rare slow blink can still pass, and the scorecard counts it). The mouth needs 400 ms, so most speech doesn't count.
- **Hysteresis and a refractory period**, so a wobbling signal can't press twice.
- **Onset-time selection.** A press remembers when the action *started*. The scanner chooses what was highlighted at that moment, not when the hold finished, so a slower action never lands on the next item.

```mermaid
flowchart TD
  R["Rest 20 s<br/>learn your resting range"] --> P["The lantern lights 5 times per action<br/>blink · eyebrow · mouth · smile"]
  P --> T["Read a sentence aloud<br/>the talking test"]
  T --> S["Replay the real detector<br/>over the whole session"]
  S --> C["Scorecard per action<br/>hits · false presses · reaction time"]
  C --> B["The best action becomes your switch<br/>scan speed from your reaction time"]
```

How "Find your switch" scores each action (`src/core/calibration.js`): after the game, the real detector is replayed over the **whole** session. A press inside an action's own prompt window is a hit. A press during rest, while talking, or while doing one of the other actions is a **false trigger**: the switch firing by itself. The ranking rewards hits, punishes false triggers and breaks ties by reaction time. See [docs/VALIDATION.md](docs/VALIDATION.md) for the measured results.

## Try it

### Without a camera or an API key
1. Download the Windows build from the [Releases page](https://github.com/PawanBhandari03/One-Switch/releases/latest) (or run from source, below). Windows may say "Windows protected your PC" because the app isn't code-signed: click **More info → Run anyway**.
2. Click **Watch a recorded session**: a real "Find your switch" session (numbers only: face points and scores, no video) plays back through the same code as a live one (at 5× by default; 2× and 10× in the top bar), and ends with its results.
3. Or click **try it with the spacebar** to use scanning, Call for help, Talk and Connect Four with the spacebar as the switch.

### With your camera
1. Get a free Presage API key at [physiology.presagetech.com](https://physiology.presagetech.com).
2. Open **Settings**, paste the key and click **Save key** (it is stored encrypted with Windows' safeStorage).
3. Click **Find my switch**, choose your camera, tick the consent box, click **Turn on camera**, and follow the camera check (face, light, frame rate).
4. Play the 3-minute game. Each time the lantern lights, do the action once, then relax.
5. On the results screen, click **Start using it**.

**Best results:** light in front of your face (a window or lamp ahead of you, not behind), the camera at eye height, and a camera that gives 25–30 frames per second (the camera check shows it).

### Run from source
Requires Windows 10/11 and Node.js 20+.
```
npm install
copy .env.example .env      (then paste your key after PRESAGE_API_KEY=)
npm start
```
`npm test` runs the unit tests. `node scripts/analyze-recording.js` re-scores the latest recorded session exactly as the app does.

## Consent and data handling

- **Consent.** The camera stays off until you tick the consent box and click **Turn on camera**. While it is on, a **LIVE** badge and your camera view are visible, and **Turn camera off** is always in the top bar.
- **Video.** One Switch never saves or uploads video. Frames are read by the SDK on this computer; a small, downscaled copy is shown only to you.
- **What is stored.** On this computer only: your switch settings (`profile.json`), and the numbers from each "Find your switch" game (face points, blink and talking flags, expression scores, and the game's timing) in the `recordings` folder, so results can be checked and replayed. Nothing is stored while you use Talk or Connect Four, and messages you type are not saved.
- **Sharing.** Nothing is shared. There are no accounts, no analytics and no AI services.
- **Retention and deletion.** Data is kept until you delete it: **Settings → Delete all my data** removes the settings and every recording; **Open data folder** shows the files.
- **SDK telemetry and network.** SDK telemetry is switched off. When the camera starts, the SDK contacts Presage to check the API key and credits and to authorize the requested measurements. Speech uses Windows' built-in voices.
- **Not medical.** One Switch is an everyday accessibility tool. It makes no diagnosis and no health claims, and it is meant for a person choosing to use their own face as a switch, never for monitoring anyone.
- **Honest limits.** Tested by me, on my own face (three sessions and a use test in [docs/VALIDATION.md](docs/VALIDATION.md)). In real conversation a smile switch picked something twice in a few minutes, so pick Rest before chatting, or choose the eyebrow raise; it is not certified assistive technology. It needs reasonable light and a face that stays roughly in view. Glasses, facial hair, and conditions that affect facial movement can change which action works best, which is exactly why the game measures all four instead of assuming one.

## Project layout

```
src/main/main.js          SDK (native camera), preview, recordings, profile, settings
src/preload/preload.js    the bridge exposed to the window
src/core/features.js      face landmarks -> eye / brow / mouth ratios
src/core/switch.js        the switch detector (thresholds, hold, hysteresis, onset time)
src/core/calibration.js   "Find your switch" scoring
src/core/scanner.js       row-column and linear scanning
src/core/connect4.js      Connect Four and the computer player
src/core/sources.js       recorded-session playback
src/renderer/             the screens
scripts/                  build, start, timing spike, recording analysis
tests/                    unit tests
```

The SDK plumbing (native capture in the main process, the preview, recording/replay) is adapted from my earlier SmartSpectra project, CrossRoads. Everything else is new.

## License

MIT. Built with the Presage SmartSpectra SDK, Electron, esbuild, and the Atkinson Hyperlegible typeface (SIL Open Font License), designed by the Braille Institute for readers with low vision.
