import { play } from './lib.mjs';
await play({
  name: 'casual',
  viewport: { width: 1440, height: 900 },
  steps: [
    ['wait', 8000],
    ['shot'],                  // 00: title screen
    ['key', 'Enter'],          // Play -> Journey Stage 1
    ['wait', 4000],
    ['shot'],                  // 01: Stage 1 opening
    ['click', 834, 765],       // pick tray slot 3
    ['move', 706, 391],        // hover over r2c2 to see live ghost card + green edge preview!
    ['shot'],                  // 02: tray card lifted, legal cells glow, live hover match preview!
    ['click', 706, 391],       // place into r2c2
    ['shot'],                  // 03: first match! (Moves: 1, clean score)
    ['click', 578, 765],       // pick tray slot 1
    ['click', 898, 391],       // place into r2c3
    ['click', 706, 765],       // pick tray slot 2
    ['click', 706, 583],       // place into r3c2 -> clean 3-star + No-help bonus complete!
    ['wait', 6000],
    ['shot'],                  // 04: Floating Results card over completed mosaic (3 stars, 300 pts, no scroll!)
    ['key', 'Enter'],          // Next stage -> Stage 2
    ['wait', 4000],
    ['shot'],                  // 05: Stage 2 ready
  ],
});
