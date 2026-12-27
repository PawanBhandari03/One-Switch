<div align="center">

<img src="docs/icon.png" width="104" alt="One Switch logo">

# One Switch

### A voice and a call bell, for people who can't move or speak.

One Switch turns your webcam into a switch you press with your face,<br>and finds the one face movement that works for you.

[![Download for Windows](https://img.shields.io/badge/Download-Windows-0d111c?style=for-the-badge&logo=windows&logoColor=white)](https://github.com/PawanBhandari03/One-Switch/releases/latest)
[![Try without a camera](https://img.shields.io/badge/No_camera%3F-Watch_a_recorded_session-ffd21f?style=for-the-badge)](#without-a-camera-or-an-api-key)

![Presage SmartSpectra SDK](https://img.shields.io/badge/Presage-SmartSpectra_SDK-1f2a44?style=flat-square)
![Electron](https://img.shields.io/badge/Electron-desktop-47848F?style=flat-square&logo=electron&logoColor=white)
![Runs locally](https://img.shields.io/badge/video-never_saved_or_uploaded-0f9b6c?style=flat-square)
![Accessibility](https://img.shields.io/badge/track-Accessibility-6b7280?style=flat-square)
![License MIT](https://img.shields.io/badge/license-MIT-6b7280?style=flat-square)

[What it does](#what-it-does) · [How it works](#how-it-works) · [Try it](#try-it) · [Privacy](#consent-and-data-handling) · [Validation](docs/VALIDATION.md)

<img src="docs/screens/home.png" width="860" alt="Home screen: Call for help, Talk, Connect Four, Rest">

</div>

---

## The problem

People who can't use a keyboard, mouse or touch screen often use a **switch**: one big button, and a highlight that steps through the choices on screen. Press when the highlight is on what you want. Switches are standard assistive technology, but they are extra hardware, and the right one depends on what your body can still do reliably.

People living with **ALS, a stroke or a spinal injury** may have only a few reliable movements left, and those change over time. Every day they still need to ask for water, say they're in pain, or call someone into the room.

## What it does

One Switch makes the switch out of a **face movement**, read through an ordinary webcam with the [Presage SmartSpectra SDK](https://smartspectra.presagetech.com/). No special hardware.

| | |
|---|---|
| 🔔 **Call for help** | A chime and a spoken *"I need help, please come."* that repeat until someone comes and picks "I'm OK now, stop". |
| 💬 **Talk** | Say phrases out loud, grouped as **Quick**, **Needs**, **Feelings** and **People**, or spell anything on a scanning keyboard. Family or carers can **edit every phrase** in Settings. |
| 🎯 **Find your switch** | A 3-minute game tests four movements (long blink, eyebrow raise, open mouth, smile) and **measures** each one. The most reliable one becomes your switch. |
| 🎲 **Connect Four** | Play against the computer, one switch press per move. Because sometimes you just want to play. |
| ⏸️ **Rest** | Stop the highlight until you do your movement again, so chatting and smiling pick nothing. |

Light and dark themes, large targets, and the **Atkinson Hyperlegible** typeface, designed for readers with low vision.

<table>
<tr>
<td width="50%"><img src="docs/screens/talk.png" alt="Talk: phrases grouped Quick, Needs, Feelings, People, and a keyboard"><br><b>Talk</b>: phrases by group, or spell anything</td>
<td width="50%"><img src="docs/screens/call.png" alt="Calling for help"><br><b>Call for help</b>: keeps calling until stopped</td>
</tr>
<tr>
<td><img src="docs/screens/results.png" alt="Find your switch results: four scorecards"><br><b>Your results</b>: each movement measured</td>
<td><img src="docs/screens/game.png" alt="Connect Four"><br><b>Connect Four</b>: one press per move</td>
</tr>
<tr>
<td><img src="docs/screens/welcome.png" alt="The start screen"><br><b>Start screen</b></td>
<td><img src="docs/screens/dark.png" alt="Dark theme"><br><b>Dark theme</b></td>
</tr>
</table>

## How it works

### From first launch to first words

```mermaid
flowchart LR
  A["Open One Switch"] --> B{"Camera and<br/>Presage key?"}
  B -- "yes" --> C["Consent, then<br/>camera check"]
  B -- "no" --> D["Recorded session<br/>or spacebar"]
  C --> E["Find your switch<br/>3-minute game"]
  E --> F["Your best movement<br/>becomes the switch"]
  D --> G
  F --> G["Home"]
  G --> H["🔔 Call for help"]
  G --> I["💬 Talk"]
  G --> J["🎲 Connect Four"]
  G --> K["⏸️ Rest"]
```

### The SmartSpectra pipeline

The SDK runs in Electron's main process with native camera capture at 30 frames per second, with telemetry off. One Switch requests four face metrics and nothing else (no pulse, breathing or HRV):

| SmartSpectra metric | Used for |
|---|---|
| `FACE_LANDMARKS` (478 points, every frame) | eye openness, eyebrow height and mouth opening, each as a ratio of the face's own size so distance to the camera doesn't matter |
| `EXPRESSIONS` (happy score) | the smile switch |
| `TALKING`, `BLINKING` | talking is shown live in the top bar; both are recorded for the validation analysis |
| validation status (`NoFaceFound`, `TooDark`, …) | the camera check, and **no face, no scanning**: the highlight pauses whenever the face is lost, so nothing can be chosen by accident |

```mermaid
flowchart LR
  CAM["📷 Webcam"] --> SDK["SmartSpectra SDK<br/>main process · 30 fps"]
  SDK -->|"478 landmarks"| FEAT["features.js<br/>eye · brow · mouth ratios"]
  SDK -->|"happy score"| SW
  FEAT --> SW["switch.js<br/>threshold · hold · hysteresis"]
  SDK -->|"no face / too dark"| PAUSE["⏸ Pause scanning"]
  SW -->|"press + onset time"| SCAN["scanner.js<br/>row-column scanning"]
  SCAN --> CALL["🔔 Call for help"]
  SCAN --> TALK["💬 Speak a phrase"]
  SCAN --> GAME["🎲 Connect Four"]
```

### One press, end to end

```mermaid
sequenceDiagram
  autonumber
  participant P as Person
  participant S as SmartSpectra SDK
  participant D as Switch detector
  participant N as Scanner
  participant A as App
  N->>A: highlight "I'm in pain"
  P->>S: raises eyebrows
  S->>D: face landmarks, every frame
  D->>D: past threshold, note the onset time
  D->>D: held long enough (250 ms)
  D->>N: press, with its onset time
  N->>N: what was highlighted at the onset?
  N->>A: pick "I'm in pain"
  A->>P: says it out loud
```

### Turning a face movement into a clean press

From `src/core/switch.js`:

- **Personal thresholds.** Each threshold sits between *your* resting range (from the first 20 s of the game) and *your* prompted movements, not a fixed number.
- **Minimum hold.** Most natural blinks in my recordings lasted under 300 ms; the long-blink switch needs 350 ms (a rare slow blink can still pass, and the scorecard counts it). The mouth needs 400 ms, so most speech doesn't count.
- **Hysteresis and a refractory period**, so a wobbling signal can't press twice.
- **Onset-time selection.** A press remembers when the movement *started*. The scanner chooses what was highlighted at that moment, not when the hold finished, so a slower movement never lands on the next item.

```mermaid
stateDiagram-v2
  direction LR
  [*] --> Idle
  Idle --> Candidate: past threshold, refractory over
  Candidate --> Idle: drops before the hold time
  Candidate --> Held: held long enough = PRESS
  Held --> Idle: falls past the lower release level
  Idle --> Idle: no face, or Rest
```

### Row-column scanning

```mermaid
flowchart TD
  R["Rows light up in turn"] -->|"press"| I["Items in that row<br/>light up in turn"]
  I -->|"press"| P["✅ Pick the item"]
  I -->|"no press after a few passes"| R
  P --> R
```

### Find your switch: measuring, not guessing

```mermaid
flowchart TD
  R["Rest 20 s<br/>learn your resting range"] --> P["The lantern lights 5 times per movement<br/>blink · eyebrow · mouth · smile"]
  P --> T["Read a sentence aloud<br/>the talking test"]
  T --> S["Replay the real detector<br/>over the whole session"]
  S --> C["Scorecard per movement<br/>hits · false presses · reaction time"]
  C --> B["The best movement becomes your switch<br/>scan speed from your reaction time"]
```

After the game, the real detector is replayed over the **whole** session (`src/core/calibration.js`). A press inside a movement's own prompt window is a **hit**. A press during rest, while talking, or while doing one of the other movements is a **false trigger**: the switch firing by itself. The ranking rewards hits, punishes false triggers and breaks ties by reaction time.

On my own face this matters: in earlier sessions the **smile** won; in the session recorded for the demo video, the **eyebrow raise** worked 5 of 5 and never fired by itself. The game picks what works *today*. See [docs/VALIDATION.md](docs/VALIDATION.md) for the measured results.

## Try it

### Without a camera or an API key
1. Download the Windows build from the [Releases page](https://github.com/PawanBhandari03/One-Switch/releases/latest) (or run from source, below). Windows may say "Windows protected your PC" because the app isn't code-signed: click **More info → Run anyway**.
2. Click **Watch a recorded session**: a real "Find your switch" session (numbers only: face points and scores, no video) plays back through the same code as a live one (at 5× by default; 2× and 10× in the top bar), and ends with its results.
3. Or click **try it with the spacebar** to use scanning, Call for help, Talk and Connect Four with the spacebar as the switch.

### With your camera
1. Get a free Presage API key at [physiology.presagetech.com](https://physiology.presagetech.com).
2. Open **Settings**, paste the key and click **Save key** (it is stored encrypted with Windows' safeStorage).
3. Click **Find my switch**, choose your camera, tick the consent box, click **Turn on camera**, and follow the camera check (face, light, frame rate).
4. Play the 3-minute game. Each time the lantern lights, do the movement once, then relax.
5. On the results screen, click **Start using it**.

> **Best results:** light in front of your face (a window or lamp ahead of you, not behind), the camera at eye height, and a camera that gives 25–30 frames per second (the camera check shows it).

### Run from source
Requires Windows 10/11 and Node.js 20+.
```
npm install
copy .env.example .env      (then paste your key after PRESAGE_API_KEY=)
npm start
```
`npm test` runs the unit tests. `node scripts/analyze-recording.js` re-scores the latest recorded session exactly as the app does.

## Consent and data handling

```mermaid
flowchart LR
  subgraph PC["🖥️ Stays on your computer"]
    V["Camera frames"] --> SDK2["SmartSpectra SDK"]
    SDK2 --> N2["Face numbers"]
    N2 --> PR["profile.json<br/>your switch settings"]
    N2 --> REC["recordings folder<br/>game numbers only"]
  end
  SDK2 -. "key and credit check only" .-> PS["Presage"]
  V -. "never saved or uploaded" .-> X["❌ Video file"]
```

- **Consent.** The camera stays off until you tick the consent box and click **Turn on camera**. While it is on, a **LIVE** badge and your camera view are visible, and **Turn camera off** is always in the top bar.
- **Video.** One Switch never saves or uploads video. Frames are read by the SDK on this computer; a small, downscaled copy is shown only to you.
- **What is stored.** On this computer only: your switch settings (`profile.json`), and the numbers from each "Find your switch" game (face points, blink and talking flags, expression scores, and the game's timing) in the `recordings` folder, so results can be checked and replayed. Nothing is stored while you use Talk or Connect Four, and messages you type are not saved.
- **Sharing.** Nothing is shared. There are no accounts, no analytics and no AI services.
- **Retention and deletion.** Data is kept until you delete it: **Settings → Delete all my data** removes the settings and every recording; **Open data folder** shows the files.
- **SDK telemetry and network.** SDK telemetry is switched off. When the camera starts, the SDK contacts Presage to check the API key and credits and to authorize the requested measurements. Speech uses Windows' built-in voices.
- **Not medical.** One Switch is an everyday accessibility tool. It makes no diagnosis and no health claims, and it is meant for a person choosing to use their own face as a switch, never for monitoring anyone.
- **Honest limits.** Tested by me, on my own face (three sessions and a use test in [docs/VALIDATION.md](docs/VALIDATION.md)). In real conversation a smile switch picked something twice in a few minutes, so pick Rest before chatting, or choose the eyebrow raise; it is not certified assistive technology. It needs reasonable light and a face that stays roughly in view. Glasses, facial hair, and conditions that affect facial movement can change which movement works best, which is exactly why the game measures all four instead of assuming one.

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

MIT. Built for the **DEV × Presage SmartSpectra SDK Challenge** (Round Two, Accessibility track) with the Presage SmartSpectra SDK, Electron, esbuild, and the Atkinson Hyperlegible typeface (SIL Open Font License), designed by the Braille Institute for readers with low vision.

<div align="center"><sub>One Switch · your face is the button</sub></div>
