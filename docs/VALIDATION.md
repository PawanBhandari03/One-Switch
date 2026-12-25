# Validation: does each face action make a reliable switch?

A switch that misses presses is frustrating. A switch that **presses by itself** is worse: it picks the wrong letter, sends the wrong phrase, drops the disc in the wrong column. So One Switch measures both, for every action, for every person, before choosing one.

All numbers below come from `node scripts/analyze-recording.js <session>`, which re-scores a recorded "Find your switch" session with the same code the app uses (`src/core/calibration.js`). The second session is bundled with the app as the recorded demo (`samples/sample.jsonl`).

## Setup

- Windows 11 laptop; camera: a Samsung S21 Ultra used as a webcam (Windows virtual camera), indoor light in front of the face.
- SmartSpectra SDK 3.5 (Node), native capture, telemetry off. Requested metrics: `FACE_LANDMARKS`, `BLINKING`, `TALKING`, `EXPRESSIONS`.
- The SDK delivered **30 frames per second** and **478 face landmarks per frame** in both sessions; the time from a frame's SDK timestamp to its arrival in the app was **14 ms median** (25 ms at the 90th percentile).

Each session (about 2½ minutes): 20 s of rest; then each action prompted 5 times; then 20 s of reading a paragraph out loud. A **hit** is a press that starts within 3.5 s of a prompt (up to 0.4 s early allowed). A **false trigger** is any press during rest, while talking, or while doing one of the *other* actions.

**Read these as calibration results, not an independent test.** By design, each session sets its own thresholds from its own rest range and prompted actions, and then scores itself, which is exactly what the app does for every user. On top of that, both sessions were used while developing the detector (the fixes below, including the hold times). A held-out check, calibrating once and then using the saved switch on a fresh task, is listed under Limits.

## Results

### Session 2 (the bundled demo): Smile chosen

| Action | Worked when asked | Fired by itself: rest (20 s) | talking (20 s) | other actions (~90 s) | Reaction (median) |
|---|---|---|---|---|---|
| **Smile** | **5 / 5** | 0 | 0 | 0 | **0.57 s** |
| Eyebrow raise | 5 / 5 | 0 | 0 | 0 | 0.80 s |
| Open mouth | 5 / 5 | 0 | **1** | 0 | 0.77 s |
| Long blink | 4 / 5 | **1** | 0 | 0 | 0.59 s |

One false trigger in 20 s of reading aloud is a lot for a switch used while talking: it is why the open mouth is not chosen when an alternative exists.

Scan speed set from the chosen switch's reaction time: **1.1 s per step**.

### Session 1: before fixing the instructions

| Action | Worked when asked | Fired by itself: rest (20 s) | talking (20 s) | other actions (~90 s) |
|---|---|---|---|---|
| Smile | 4 / 5 | 0 | 0 | 0 |
| Eyebrow raise | 3 / 5 | 0 | 0 | 1 (open-mouth intro) |
| Open mouth | 2 / 5 | 0 | 1 | 0 |
| Long blink | 1 / 5 | 0 | 0 | 3 (while smiling) |

Session 1 is kept because it found real problems (next section).

## What the sessions changed

1. **Eyebrow height was measured from the eyelid**, which moves with every blink, so natural blinks looked like raised eyebrows and the rest range swallowed the real raises (0 of 5 in session 1 as first scored). It is now measured from the eye *corners*, which don't move when you blink: the rest range shrank from 0.217–0.313 to 0.296–0.320, and session 2 scored 5 of 5 with no false triggers.
2. **The SDK's `TALKING` flag turns on for a silent, wide-open mouth.** Version 1 ignored mouth and smile actions while "talking", which blocked the mouth switch exactly when it was used. Talking is no longer used to block; instead the mouth needs a **400 ms hold**, which ordinary speech openings don't reach (1 false trigger in 20 s of reading aloud).
3. **A natural blink reaches the same depth as a deliberate one**, so the long-blink threshold starts from the *median* resting eye openness and **duration** has to do the separating. It only partly can: the 11 natural blinks during the two rest periods lasted 110, 125, 138, 142, 168, 188, 205, 235, 297, 371 and 484 ms, while the prompted long blinks in session 2 lasted 296–635 ms. With a 350 ms hold, the slow 484 ms blink counted as a press (the one false trigger at rest), and one quick 296 ms prompted blink was missed. The long blink is the hardest of the four to separate for this person, and the scorecard says so.
4. **People hold the action, and catch the rhythm.** In session 1 actions were often held 3–6 s and sometimes started just before the lantern lit, so one long hold ran into the next prompt and was scored as a false trigger. The game now says *"do it once, then relax"*, and the next lantern **waits until the face has relaxed** (switch idle for 0.8 s).
5. **Smiling squints the eyes.** In session 1 the long-blink switch fired 3 times during the smile round. This is the kind of cross-talk the scoring exists to catch: it counts against the long blink, so a person who smiles a lot is steered away from it.
6. **Whole-pixel landmarks repeat on a still face.** The first build treated a repeated landmark set as "tracking lost" and threw away about 60% of the frames. Only a face frozen for over a second is now treated as lost.

## Limits

- Two sessions, one person (the developer), one camera. The numbers show that the method works and is honest about misses; they are not population statistics.
- The sessions are in-sample (see above). The next step is a held-out use test: calibrate once, then use the saved switch to pick named phrases (counting correct picks, wrong picks and time), and leave the scanner running for several minutes of talking and looking around (counting accidental picks).
- 20 s of talking is a short control.
- Good light matters: in a dark room the SDK reported `TooDark` for most frames and face tracking was patchy.
- One Switch is not certified assistive technology and is not a medical device.
