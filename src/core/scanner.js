// Switch scanning: the highlight steps through choices on its own; one press picks the highlighted one.
//
// Row-column mode: rows are highlighted in turn; a press enters the row, then its items are
// highlighted; a press picks the item. After `loops` passes over a row with no press, it returns
// to the rows. Linear mode: items are highlighted one by one.
//
// Every highlight change is kept with its time, so a press can be resolved against what was
// highlighted at the press ONSET (when the person started the action).

class Scanner {
  constructor({ intervalMs = 1500, firstHoldFactor = 1.5, loops = 2 } = {}) {
    this.intervalMs = intervalMs;
    this.firstHoldFactor = firstHoldFactor;
    this.loops = loops;
    this.rows = [];
    this.mode = 'rows';
    this.history = [];
  }

  // rows: array of arrays of items. Items with { disabled: true } are skipped.
  setLayout(rows, { linear = false } = {}, now = 0) {
    this.rows = rows;
    this.linear = linear;
    this.reset(now);
  }

  reset(now = 0) {
    this.level = this.linear ? 'items' : 'rows';
    this.row = this.linear ? 0 : this._nextRow(-1);
    this.col = this.linear ? this._nextCol(0, -1) : -1;
    this.passes = 0;
    this.nextAt = now + this.intervalMs * this.firstHoldFactor;
    this.history = [];
    this._log(now);
  }

  _enabledCols(r) {
    return (this.rows[r] || []).map((it, i) => (it && !it.disabled ? i : -1)).filter((i) => i >= 0);
  }

  _nextRow(from) {
    const n = this.rows.length;
    for (let k = 1; k <= n; k++) {
      const r = (from + k + n) % n;
      if (this._enabledCols(r).length) return r;
    }
    return -1;
  }

  _nextCol(r, from) {
    const cols = this._enabledCols(r);
    if (!cols.length) return -1;
    return cols.find((c) => c > from) ?? cols[0];
  }

  _log(t) {
    this.history.push({ t, level: this.level, row: this.row, col: this.col });
    if (this.history.length > 200) this.history.splice(0, 100);
  }

  state() {
    return { level: this.level, row: this.row, col: this.col };
  }

  // Advance the highlight if its time is up. Returns true if it moved.
  tick(now) {
    if (now < this.nextAt || this.row < 0) return false;
    if (this.level === 'rows') {
      this.row = this._nextRow(this.row);
    } else {
      const cols = this._enabledCols(this.row);
      const next = this._nextCol(this.row, this.col);
      if (next <= this.col || cols.length === 1) {
        this.passes += 1;
        if (!this.linear && this.passes >= this.loops) {
          this.level = 'rows';
          this.col = -1;
          this.passes = 0;
          this.nextAt = now + this.intervalMs;
          this._log(now);
          return true;
        }
      }
      this.col = next;
    }
    this.nextAt = now + this.intervalMs;
    this._log(now);
    return true;
  }

  // What was highlighted at time t (latest change at or before t).
  stateAt(t) {
    for (let i = this.history.length - 1; i >= 0; i--) if (this.history[i].t <= t) return this.history[i];
    return this.history[0] || this.state();
  }

  // A press whose action started at `onset`. Returns { picked: item } or { entered: row } or null.
  press(onset, now) {
    let s = this.stateAt(onset);
    // If the scanner has since changed level (e.g. returned to rows), the old state no longer applies.
    if (s.level !== this.level) s = this.state();
    if (s.row < 0) return null;
    if (s.level === 'rows') {
      this.level = 'items';
      this.row = s.row;
      this.col = this._nextCol(s.row, -1);
      this.passes = 0;
      this.nextAt = now + this.intervalMs * this.firstHoldFactor;
      this._log(now);
      return { entered: s.row };
    }
    const item = this.rows[s.row] && this.rows[s.row][s.col];
    if (!item || item.disabled) return null;
    if (!this.linear) {
      this.level = 'rows';
      this.col = -1;
    }
    this.passes = 0;
    this.nextAt = now + this.intervalMs * this.firstHoldFactor;
    this._log(now);
    return { picked: item, row: s.row, col: s.col };
  }
}

module.exports = { Scanner };
