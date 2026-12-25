// Connect Four, 7 columns x 6 rows. Player 1 = the person (one switch), player 2 = the computer.

const COLS = 7;
const ROWS = 6;

const newBoard = () => Array.from({ length: ROWS }, () => Array(COLS).fill(0));
const canDrop = (b, c) => b[0][c] === 0;
const validCols = (b) => [...Array(COLS).keys()].filter((c) => canDrop(b, c));

function drop(b, c, player) {
  for (let r = ROWS - 1; r >= 0; r--) {
    if (b[r][c] === 0) {
      b[r][c] = player;
      return r;
    }
  }
  return -1;
}

const copy = (b) => b.map((row) => row.slice());

// Returns { player, cells } for a winning line, or null.
function winner(b) {
  const dirs = [[0, 1], [1, 0], [1, 1], [1, -1]];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const p = b[r][c];
      if (!p) continue;
      for (const [dr, dc] of dirs) {
        const cells = [[r, c]];
        for (let k = 1; k < 4; k++) {
          const rr = r + dr * k;
          const cc = c + dc * k;
          if (rr < 0 || rr >= ROWS || cc < 0 || cc >= COLS || b[rr][cc] !== p) break;
          cells.push([rr, cc]);
        }
        if (cells.length === 4) return { player: p, cells };
      }
    }
  }
  return null;
}

const isFull = (b) => validCols(b).length === 0;

// Simple, beatable computer: win if it can, block a win, avoid handing a win, prefer the centre.
function computerMove(b, rand = Math.random) {
  const cols = validCols(b);
  for (const c of cols) { const t = copy(b); drop(t, c, 2); if (winner(t)) return c; }
  for (const c of cols) { const t = copy(b); drop(t, c, 1); if (winner(t)) return c; }
  const safe = cols.filter((c) => {
    const t = copy(b);
    drop(t, c, 2);
    return !validCols(t).some((c2) => { const u = copy(t); drop(u, c2, 1); return !!winner(u); });
  });
  const pool = safe.length ? safe : cols;
  // Weight towards the centre, with some randomness so it is not the same game every time.
  const weighted = pool.map((c) => ({ c, w: 4 - Math.abs(3 - c) + rand() * 2.5 }));
  weighted.sort((x, y) => y.w - x.w);
  return weighted[0].c;
}

module.exports = { COLS, ROWS, newBoard, canDrop, validCols, drop, winner, isFull, computerMove };
