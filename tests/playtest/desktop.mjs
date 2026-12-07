import { play } from './lib.mjs';
await play({
  name: 'desktop',
  viewport: { width: 1440, height: 900 },
  steps: [
    ['wait', 4000],
    ['shot'],                  // 00: title screen
    ['key', 'Enter'],          // Play -> Journey Stage 1
    ['wait', 4000],
    ['shot'],                  // 01: Stage 1 full desktop HUD + board (zero-clutter score, no duplicate stars)
    ['key', 'KeyH'],           // Hint -> persistent HUD tip + pulsing targets + stars drop 3 -> 2!
    ['shot'],                  // 02: Hint active & visible
    ['key', 'Digit3'],         // 1-9 quick hotkey selects tray slot 3!
    ['click', 706, 391],       // place into r2c2 (match!)
    ['shot'],                  // 03: matched edge bars, Moves: 1, score jump
    ['key', 'Digit2'],         // select tray slot 2 via hotkey
    ['click', 898, 391],       // deliberate mismatch into r2c3
    ['shot'],                  // 04: coral mismatch edge bar
    ['key', 'KeyU'],           // Undo
    ['key', 'Digit1'],         // select tray slot 1 via hotkey
    ['click', 898, 391],       // place into r2c3
    ['key', 'Digit2'],         // select tray slot 2 via hotkey
    ['click', 706, 583],       // place into r3c2 -> Stage 1 complete!
    ['wait', 6000],
    ['shot'],                  // 05: Compact floating Results card over completed mosaic (no scroll!)
    ['key', 'Enter'],          // Next stage -> Stage 2
    ['wait', 4000],
    ['shot'],                  // 06: Stage 2 board
    ['key', 'KeyP'],           // Pause overlay
    ['shot'],                  // 07: Pause menu
  ],
});
