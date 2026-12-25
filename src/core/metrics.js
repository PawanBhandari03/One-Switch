// MetricType codes One Switch requests (values from @smartspectra/node-sdk MetricType).
// Only what the switch needs: face landmarks for the actions, the SDK's blink and talking flags,
// and expressions for the smile switch. No pulse, breathing or HRV are requested.
const REQUESTED_METRICS = [
  11, // FACE_LANDMARKS
  12, // BLINKING
  13, // TALKING
  14, // EXPRESSIONS
];

module.exports = { REQUESTED_METRICS };
