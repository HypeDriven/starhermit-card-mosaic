import { play } from './lib.mjs';
await play({
  name: 'phone',
  viewport: { width: 390, height: 844 },
  mobile: true,
  steps: [
    ['wait', 4000],
    ['shot'],                  // 00: title screen
    ['key', 'Enter'],          // Play -> Journey Stage 1
    ['wait', 4000],
    ['shot'],                  // 01: Stage 1 initial board (recessed tray, no false pre-select, tip banner)
    ['tap', 93, 582],          // tap tray slot 1
    ['shot'],                  // 02: tray 1 selected, legal cells glow
    ['tap', 195, 344],         // deliberate mismatch into r2c2
    ['shot'],                  // 03: mismatched card (coral rim bar, ZERO layout jump!)
    ['key', 'KeyU'],           // undo mismatch (live stars drop 3 -> 2!)
    ['tap', 297, 582],         // tap tray slot 3 (correct for r2c2)
    ['tap', 195, 344],         // place into r2c2 (match!)
    ['shot'],                  // 04: green match bars, live 2-star preview after Undo
    ['tap', 93, 582],          // tap tray slot 1
    ['tap', 307, 344],         // place into r2c3
    ['tap', 195, 582],         // tap tray slot 2
    ['tap', 195, 456],         // place into r3c2 -> Stage 1 complete!
    ['wait', 6000],
    ['shot'],                  // 05: Floating Results card over completed mosaic (no scroll!)
    ['key', 'Enter'],          // Next stage -> Stage 2
    ['wait', 4000],
    ['shot'],                  // 06: Stage 2 board
    ['tap', 46, 26],           // open Goal drawer
    ['shot'],                  // 07: Goal drawer (clean HUD, Moves: 0, Par, non-zero score)
  ],
});
