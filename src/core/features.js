// Face features for the switch, from the SDK's 478 face landmarks (MediaPipe face-mesh indexing,
// pixel coordinates of the camera frame). Every feature is a ratio, so it does not change when
// the person moves closer to or further from the camera.

const IDX = {
  eyeOuterL: 33, eyeInnerL: 133, eyeTopL: 159, eyeBotL: 145,
  eyeOuterR: 263, eyeInnerR: 362, eyeTopR: 386, eyeBotR: 374,
  browL: 105, browR: 334,
  lipTop: 13, lipBot: 14, mouthL: 61, mouthR: 291,
  noseTip: 1,
};

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

function faceFeatures(pts) {
  if (!pts || pts.length < 468) return null;
  const p = (i) => pts[i];
  const iod = dist(p(IDX.eyeOuterL), p(IDX.eyeOuterR));
  if (!(iod > 1)) return null;
  const eyeL = dist(p(IDX.eyeTopL), p(IDX.eyeBotL)) / (dist(p(IDX.eyeOuterL), p(IDX.eyeInnerL)) || 1);
  const eyeR = dist(p(IDX.eyeTopR), p(IDX.eyeBotR)) / (dist(p(IDX.eyeInnerR), p(IDX.eyeOuterR)) || 1);
  return {
    eye: (eyeL + eyeR) / 2, // eye openness: drops towards 0 when the eyes close
    // Brow height above the eye CORNERS (which don't move when the eyelid blinks): rises with raised brows.
    brow: (dist(p(IDX.browL), mid(p(IDX.eyeOuterL), p(IDX.eyeInnerL))) + dist(p(IDX.browR), mid(p(IDX.eyeOuterR), p(IDX.eyeInnerR)))) / 2 / iod,
    mouth: dist(p(IDX.lipTop), p(IDX.lipBot)) / (dist(p(IDX.mouthL), p(IDX.mouthR)) || 1), // rises with an open mouth
    iod,
  };
}

module.exports = { faceFeatures, IDX };
