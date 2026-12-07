import assert from 'node:assert/strict';
import { generatePuzzle } from '../js/content.js';
import { Session } from '../js/session.js';
import { makeCtx, placeNextSolutionCard, solveSession, test } from './helpers.mjs';

function puzzle(params = {}, goals = {}) {
  const content = generatePuzzle('scoring-assists', 'scoring-assists', {
    w: 3, h: 3, palette: 4, removed: 3, rotation: false, lock: true, ...params,
  });
  Object.assign(content.goals, { scoreBonuses: true, ...goals });
  return content;
}

test('shuffle replays deterministically, keeps recall reservations and preserves rotations', () => {
  const content = puzzle({ rotation: true, decoys: 2 });
  const session = new Session(content);
  const placed = placeNextSolutionCard(session, makeCtx());
  assert.ok(session.dispatch({ type: 'rotateTray', tray: session.state.tray.findIndex(Boolean) }).ok);
  const before = session.state.tray.slice(), priorCards = structuredClone(session.state.cards);
  const cardOnTable = session.state.cells[placed];
  const reserved = priorCards[cardOnTable].slot;

  assert.ok(session.dispatch({ type: 'shuffleTray', id: 'shuffle' }).ok);
  assert.notDeepEqual(session.state.tray, before);
  assert.equal(session.state.tray[reserved], null);
  assert.equal(session.state.cards[cardOnTable].slot, reserved);
  for (const [slot, id] of session.state.tray.entries()) {
    if (id === null) continue;
    assert.deepEqual(session.state.cards[id], { ...priorCards[id], slot });
  }
  assert.equal(session.state.movesUsed, 1);
  assert.ok(session.dispatch({ type: 'recall', cell: placed }).ok);
  assert.equal(session.state.tray[reserved], cardOnTable);

  const replay = Session.replay(content, session.serializeReplay());
  assert.ok(replay.ok);
  assert.equal(replay.hash, session.stateHash);
});

test('consecutive locks gain rising bonuses and a miss resets the active chain', () => {
  const content = puzzle();
  const session = new Session(content);
  const anchors = session.state.cells.flatMap((id, i) => id ? [i] : []);

  for (const [index, bonus] of [0, 10, 20].entries()) {
    const result = session.dispatch({ type: 'lock', cell: anchors[index] });
    assert.equal(result.events.find(e => e.type === 'lock').chainBonus, bonus);
  }
  assert.equal(session.state.lockChain, 3);
  assert.equal(session.state.score.chainBonus, 30);
  assert.equal(session.dispatch({ type: 'lock', cell: anchors[0] }).reason, 'already-locked');
  assert.equal(session.state.lockChain, 0);
  assert.ok(session.dispatch({ type: 'lock', cell: anchors[3] }).ok);
  assert.equal(session.state.score.chainBonus, 30);
  assert.ok(session.dispatch({ type: 'shuffleTray' }).ok);
  assert.equal(session.state.lockChain, 0);

  solveSession(session);
  const replay = Session.replay(content, session.serializeReplay());
  assert.ok(replay.ok);
  assert.equal(replay.hash, session.stateHash);
});

test('only an unassisted clear in a mode with assists receives the no-help bonus', () => {
  const content = puzzle();
  const solo = new Session(content);
  solveSession(solo);
  assert.equal(solo.result.score.noHelpBonus, 35);
  assert.equal(Session.replay(content, solo.serializeReplay()).hash, solo.stateHash);

  const unaidedMode = new Session(content, { mode: 'challenge' });
  solveSession(unaidedMode);
  assert.equal(unaidedMode.result.score.noHelpBonus, 0);

  const practiceWithoutAssists = Session.restore(new Session(content, { hintAllowed: false, undoAllowed: false }).snapshot());
  solveSession(practiceWithoutAssists);
  assert.equal(practiceWithoutAssists.result.score.noHelpBonus, 0);
  assert.ok(Session.replay(content, practiceWithoutAssists.serializeReplay()).ok);

  const hints = new Session(content);
  assert.equal(hints.hint().text, 'A tray card fits an open cell.');
  solveSession(hints);
  assert.equal(hints.result.score.noHelpBonus, 0);
  assert.ok(Session.replay(content, hints.serializeReplay()).ok);

  const undo = new Session(content);
  placeNextSolutionCard(undo, makeCtx({ idPrefix: 'before' }));
  assert.ok(undo.undo().ok);
  const restored = Session.restore(undo.snapshot());
  solveSession(restored);
  assert.equal(restored.result.score.noHelpBonus, 0);
  assert.equal(restored.result.assists.undos, 1);
  assert.ok(Session.replay(content, restored.serializeReplay()).ok);
  const altered = restored.serializeReplay();
  altered.assists.undos = 0;
  assert.equal(Session.replay(content, altered).ok, false);
});

test('an indirect rotation clue never identifies the destination cell', () => {
  const content = {
    version: 1, contentId: 'one-turn', seed: 'one-turn', grid: { w: 2, h: 2 }, palette: 2,
    mechanics: { rotation: true, lock: false, decoys: false },
    goals: { moveLimit: null, timeLimitMs: null }, traySize: 1, prelocked: [],
    cards: [
      { id: 'c0', edges: [1, 0, 0, 1], cell: -1, slot: 0 },
      { id: 'c1', edges: [1, 1, 1, 0], cell: 1, slot: -1 },
      { id: 'c2', edges: [0, 1, 1, 1], cell: 2, slot: -1 },
      { id: 'c3', edges: [1, 1, 1, 1], cell: 3, slot: -1 },
    ],
    initialRotations: { c0: 1 },
    solution: {
      0: { card: 'c0', rot: 0 }, 1: { card: 'c1', rot: 0 },
      2: { card: 'c2', rot: 0 }, 3: { card: 'c3', rot: 0 },
    },
  };
  const session = new Session(content);
  assert.deepEqual(session.hint(), { text: 'Rotate this tray card — its motifs are turned.', card: 'c0', tray: 0 });
  for (let turn = 0; turn < 3; turn++) assert.ok(session.dispatch({ type: 'rotateTray', tray: 0 }).ok);
  assert.deepEqual(session.hint(), { text: 'A tray card fits an open cell.' });
});

test('a practice score par rewards time without enforcing a time limit', () => {
  const content = puzzle({}, { scoreParMs: 30000, timerVisible: true });
  const quick = new Session(content);
  solveSession(quick, { stepMs: 1000 });
  assert.equal(quick.result.score.timeBonus, 27);
  assert.equal(quick.state.timeLimitMs, null);

  const leisurely = new Session(content);
  assert.equal(leisurely.clockUpdate(60000), null);
  solveSession(leisurely, { startElapsed: 60000 });
  assert.equal(leisurely.result.score.timeBonus, 0);
  assert.equal(leisurely.result.terminalReason, 'complete');

  content.goals.timerVisible = false;
  const hidden = new Session(content);
  solveSession(hidden);
  assert.equal(hidden.result.score.timeBonus, 0);
});
