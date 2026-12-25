// The switch: turns one face signal into clean "presses".
//
// A press needs the signal past its threshold for a minimum hold time (so a natural 100-300 ms
// blink never counts as a long blink), ends when the signal falls back past a lower release level
// (hysteresis, so a wobbling signal can't double-press), and is followed by a short refractory
// period. A press carries its ONSET time: the scanner selects whatever was highlighted when the
// person started the action, not when the hold finished.

const ACTIONS = {
  'long-blink': {
    // Natural blinks reach the same depth, so the rest EDGE is the rest median: duration (holdMs) is what
    // separates a deliberate long blink from a natural one.
    label: 'Long blink', feature: 'eye', dir: -1, holdMs: 350, suppressWhenTalking: false, edgeFrom: 'median',
    how: 'Close both eyes for about half a second, then open.', minDelta: 0.06,
  },
  'brow-raise': {
    label: 'Eyebrow raise', feature: 'brow', dir: 1, holdMs: 250, suppressWhenTalking: false,
    how: 'Raise your eyebrows, then relax.', minDelta: 0.02,
  },
  'mouth-open': {
    // The SDK's talking flag also turns on for a silent wide-open mouth, so it can't be used to block
    // this action. A longer hold keeps ordinary speech (short openings) from counting.
    label: 'Open mouth', feature: 'mouth', dir: 1, holdMs: 400, suppressWhenTalking: false,
    how: 'Open your mouth wide (no sound needed), then close.', minDelta: 0.1,
  },
  smile: {
    label: 'Smile', feature: 'happy', dir: 1, holdMs: 400, suppressWhenTalking: false,
    how: 'Give a big smile, then relax.', minDelta: 20,
  },
};
const ACTION_IDS = Object.keys(ACTIONS);

class SwitchDetector {
  constructor(actionId, { threshold, release, holdMs, refractoryMs = 600 } = {}) {
    this.action = ACTIONS[actionId];
    this.actionId = actionId;
    this.threshold = threshold;
    this.release = release ?? threshold;
    this.holdMs = holdMs ?? this.action.holdMs;
    this.refractoryMs = refractoryMs;
    this.reset();
  }

  reset() {
    this.state = 'idle'; // idle | candidate | held
    this.onset = null;
    this.lastPressAt = -Infinity;
    this.level = 0;
  }

  _past(value, level) {
    return this.action.dir * (value - level) >= 0;
  }

  // ctx: { talking, faceOk }. Returns a press { onset, at } or null.
  update(t, value, ctx = {}) {
    if (value == null || !Number.isFinite(value) || ctx.faceOk === false) {
      this.state = 'idle';
      this.onset = null;
      this.level = 0;
      return null;
    }
    const suppressed = this.action.suppressWhenTalking && ctx.talking;
    const active = !suppressed && this._past(value, this.threshold);
    // UI level: 0 at release, 1 at threshold (and above)
    const span = this.threshold - this.release;
    this.level = suppressed ? 0 : span !== 0 ? Math.max(0, Math.min(1.2, (value - this.release) / span)) : active ? 1 : 0;

    if (this.state === 'held') {
      if (!this._past(value, this.release) || suppressed) this.state = 'idle';
      return null;
    }
    if (this.state === 'idle') {
      if (active && t - this.lastPressAt >= this.refractoryMs) {
        this.state = 'candidate';
        this.onset = t;
      }
      return null;
    }
    // candidate
    if (!active) {
      this.state = 'idle';
      this.onset = null;
      return null;
    }
    if (t - this.onset >= this.holdMs) {
      this.state = 'held';
      this.lastPressAt = t;
      return { onset: this.onset, at: t };
    }
    return null;
  }

  // 0..1 progress of the current hold, for the on-screen meter.
  holdProgress(t) {
    if (this.state === 'held') return 1;
    if (this.state !== 'candidate') return 0;
    return Math.min(1, (t - this.onset) / this.holdMs);
  }
}

module.exports = { ACTIONS, ACTION_IDS, SwitchDetector };
