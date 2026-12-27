---
title: "One Switch: a voice and a call bell for people who can't move or speak, pressed with your face"
published: false
tags: devchallenge, presagechallenge, ai, a11y
---

*This is a submission for the [Presage SmartSpectra SDK Challenge: Round Two](https://dev.to/challenges/presage-2026-12-09)*

## What I Built

Try this: put both hands in your lap, keep them there, and say "thank you" to someone through your computer. No keyboard, no mouse, no voice.

For many people that isn't a thought experiment. People with ALS, cerebral palsy, a spinal cord injury, or after a stroke often use a **switch**: one big button, and a highlight that steps through the choices on screen. You press when the highlight is on what you want. It's slow, it's simple, and it works, as long as the switch matches something your body can do *reliably*. The hard part isn't the button. It's finding the movement that works every time and never fires by itself.

**One Switch turns an ordinary webcam into that switch**, using the Presage SmartSpectra SDK. And instead of guessing which face action to use, it **measures**:

1. **Find your switch** (a 3-minute game). A lantern lights up five times for each of four actions: a long blink, an eyebrow raise, an open mouth, a smile. Every time you do it, a firefly is caught. Then you read a sentence out loud. At the end, each action gets a scorecard: how often it **worked when asked**, how often it **fired by itself** (while resting, talking, or doing the other actions), and how fast you were.
2. **Pick by waiting.** The most reliable action becomes your switch, and the scan speed is set from *your* reaction time.
3. **Call, talk and play.** **Call for help** rings a chime and says "I need help, please come." until someone comes and picks "I'm OK now, stop". **Talk** says phrases out loud, grouped the way the day goes: Quick (yes, no, thank you), Needs (water, toilet, turn me over, too hot, too cold), Feelings (I'm in pain, I'm tired) and People (I love you, call my family), or spells anything on a scanning keyboard. Family or carers can edit every phrase in Settings, so the board fits the person. **Connect Four** against the computer, one press per move. And **Rest** stops the highlight until you want it back.

![The results of "Find your switch": a scorecard for each of the four face actions](https://raw.githubusercontent.com/PawanBhandari03/One-Switch/main/docs/screens/results.png)

## Demo

{% embed https://youtu.be/NWZaBrw7Q_s %}

In the video I keep my hands in my lap the whole time. Everything is picked with an eyebrow raise.

**Try it without a camera or a key:** download One Switch from the [GitHub Release](https://github.com/PawanBhandari03/One-Switch/releases/latest) and click **Watch a recorded session**. It replays a real "Find your switch" session of mine (numbers only: face points and scores, no video) through the same code a live one uses (at 5×, so it takes about 30 seconds), and ends on its real results. Or click **try it with the spacebar** to try the scanning, the call bell, Talk and Connect Four. (Windows may say "Windows protected your PC" because the app isn't code-signed: **More info → Run anyway**.)

## Code

[github.com/PawanBhandari03/One-Switch](https://github.com/PawanBhandari03/One-Switch) (MIT). The README has setup steps (Windows 10/11, Node 20+, `npm install`, `npm start`, a free Presage API key) and a "Try it" section for judges. `npm test` runs the unit tests; `npm run analyze` re-scores the latest recorded session exactly as the app does.

## How It Responds to Human Signals

**What it reads.** One Switch asks the SDK for four face measurements and nothing else: `FACE_LANDMARKS` (478 points, every frame), `EXPRESSIONS`, `BLINKING` and `TALKING`. No pulse, no breathing, no HRV: a switch should only know what it needs. The SDK runs in Electron's main process with native camera capture at 30 frames per second.

From the landmarks I compute three ratios that don't change when you move closer or further: eye openness, eyebrow height (measured from the eye *corners*, more on that below) and mouth opening. The smile switch uses the SDK's happy expression score.

**How a face action becomes a press.** A switch has two jobs: never miss, and never press by itself. So:

- **Thresholds are personal.** Each one sits between *your* resting range (the first 20 seconds of the game) and *your* prompted actions.
- **Duration separates intention from reflex, mostly.** Most of my natural blinks lasted under 300 ms, so the long-blink switch needs 350 ms. But one slow natural blink lasted 484 ms, longer than some of my deliberate ones. Duration can't fully separate them, and the scorecard shows it (below). An open mouth needs 400 ms, longer than most openings in speech.
- **Hysteresis and a short refractory period**, so a wobbling signal can't press twice.
- **The press counts from when you started.** The scanner remembers what was highlighted at every moment and selects what was lit when the action *began*, not when the hold finished, so a slower action never lands on the next item.
- **No face, no scanning.** When the SDK reports no face, the highlight pauses ("Paused: I can't see your face"), so nothing can be chosen while you're turned away.

**Testing it on real sessions.** After the game, the real detector is replayed over the *whole* session. A press inside an action's prompt window is a hit; a press anywhere it wasn't asked for (rest, talking, the other actions) is a false trigger. My second session, the one bundled as the demo:

| Action | Worked when asked | Fired by itself | Reaction |
|---|---|---|---|
| **Smile** (chosen) | **5 / 5** | **never** | **0.57 s** |
| Eyebrow raise | 5 / 5 | never | 0.80 s |
| Open mouth | 5 / 5 | once in 20 s of reading aloud | 0.77 s |
| Long blink | 4 / 5 | once in 20 s of rest (a slow natural blink) | 0.59 s |

To be clear about what this is: each session sets its thresholds from itself and then scores itself (that's what the app does for every user), and I used these sessions to tune the detector. It's an honest scorecard, not an independent study. One person, one camera. A third session, recorded after the detector was final, picked Smile again (5/5, no false triggers, 0.53 s), with Eyebrow raise also at 5/5.

**And on another day, a different winner.** In the session I filmed for the demo, the game chose the **eyebrow raise**: 5 of 5, never fired by itself, 0.61 s. My smile, the winner twice before, worked only **1 time in 5** that day. The long blink worked 5 of 5 but fired by itself about 3 times a minute. If the app had just assumed "smile", it would have been nearly useless that day. That is the whole point of measuring instead of guessing: the movement that works can change from day to day, and so can the person.

**Then I just used it.** With the saved smile switch I spoke six phrases, spelled two letters and pressed Speak: 9 picks in 70 seconds, every one the item I meant. Then I left it scanning and talked out loud for a few minutes without trying to pick anything. **It picked a tile twice**, both times "Find my switch again", which starts the 3-minute test. Both were real smiles in conversation. The detector did its job, but a smile switch can't tell a "pick this" smile from a friendly one. Two changes came from that:

- "Find my switch again" now needs **two picks within 12 s**. One stray pick just shows "Start the test?".
- The home screen tells you to **pick Rest before chatting**, which is what switch users already do. A smile then picks nothing until you bring the highlight back.

This is also why the scorecard matters. If you smile a lot when you talk, choose the eyebrow raise.

**What the first session taught me** (full details in [docs/VALIDATION.md](https://github.com/PawanBhandari03/One-Switch/blob/main/docs/VALIDATION.md)):

- *Eyebrows scored 0 of 5.* I measured eyebrow height from the eyelid, which moves every time you blink. Measuring from the eye corners shrank the resting range several times over, and the next session scored 5 of 5 with zero false triggers.
- *The SDK's `TALKING` flag turns on for a silent open mouth.* My first version blocked mouth and smile actions while "talking", which blocked them exactly when they were used. Now a minimum hold does that job instead.
- *People hold the action.* I held smiles for 3 to 6 seconds, and one hold ran into the next prompt. The game now says "do it once, then relax", and the next lantern waits until your face has relaxed.
- *Smiling squints the eyes.* The long-blink switch fired three times during the smile round. That's exactly the cross-talk the scorecard exists to catch: someone who smiles a lot gets steered away from the blink.

## Prize Categories

**Best Accessibility or Wellbeing Use.** One Switch is built on how switch access already works (scanning, one input, the speed set to the person), and uses SmartSpectra to remove the hardware and the guesswork about which movement to use. Everything is reachable with the one switch, including Rest and the call bell, which is the first tile so it's never more than one press away. Large, high-contrast targets, a bright scan highlight, sounds on each step, and Atkinson Hyperlegible, a typeface designed by the Braille Institute for low-vision readers. Consent is explicit, video never leaves the computer, and the app is honest about its limits.

**Best Game or Interactive Experience.** "Find your switch" is a game: catch fireflies by lighting a lantern with your face, and the score is a real measurement. Then a full Connect Four game played entirely with a smile (or an eyebrow, or a blink).

## Consent and Data Handling

- **Consent.** The camera stays off until you tick "I agree to turn on the camera while I use One Switch" and click **Turn on camera**. While it's on, a LIVE badge and your camera view are visible, and **Turn camera off** is always in the top bar.
- **Video.** Never saved, never uploaded. The SDK reads frames on this computer; a small downscaled copy is shown only to you.
- **Storage.** On your computer only: your switch settings, and the numbers from each "Find your switch" game (face points, blink and talking flags, expression scores, the game's timing), so the results can be checked and replayed. Nothing is recorded while you use Talk or Connect Four, and typed messages aren't saved.
- **Sharing.** None. No accounts, no analytics, no AI services. Speech uses Windows' built-in voices.
- **Retention and deletion.** Kept until you delete it: **Settings → Delete all my data** removes everything; **Open data folder** shows the files.
- **SDK telemetry and network.** SDK telemetry is switched off. When the camera starts, the SDK contacts Presage to check the API key and credits and to authorize the requested measurements.
- **Not medical.** An everyday accessibility tool, not a medical device. It makes no diagnosis and no health claims, and it's for a person choosing to use their own face as a switch, never for watching anyone else.
- **Limits.** Tested by me on my own face, in three sessions and one use test, with one camera. Natural smiles while chatting can still pick something unless you pick Rest first. It isn't certified assistive technology. It needs reasonable light. Glasses, facial hair, and conditions that change facial movement can change which action works best, which is exactly why it measures all four instead of assuming one.

Built with the [Presage SmartSpectra SDK](https://smartspectra.presagetech.com/), Electron and esbuild.
