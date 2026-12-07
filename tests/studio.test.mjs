import assert from 'node:assert/strict';
import { test } from './helpers.mjs';
import { openStudioContent } from '../js/content.js';
import { analyzeBoard, effectiveEdges, isSolved, validateCommand } from '../js/rules.js';
import { Session } from '../js/session.js';

test('Open Studio replenishes cards, enforces their edges, and stays editable after filling', () => {
  const doc = openStudioContent('studio-all-cells');
  const studio = new Session(doc, { mode: 'studio' });
  assert.deepEqual(studio.state.grid, { w: 6, h: 6 });
  assert.equal(studio.state.moveLimit, null);
  assert.equal(studio.state.timeLimitMs, null);
  assert.equal(studio.state.tray.length, 4);

  function offer(cell) {
    assert.equal(studio.dispatch({ type: 'studioOffer', cell }).ok, true);
  }
  function place(tray, cell) {
    const before = studio.state.tray[tray];
    assert.equal(studio.dispatch({ type: 'place', tray, cell }).ok, true);
    assert.equal(studio.state.cells[cell], before);
    assert.notEqual(studio.state.tray[tray], before);
    assert.equal(analyzeBoard(studio.state).mismatched, 0);
  }

  const original = effectiveEdges(studio.state.cards[studio.state.tray[0]]);
  assert.equal(studio.dispatch({ type: 'rotateTray', tray: 0 }).ok, true);
  assert.deepEqual(effectiveEdges(studio.state.cards[studio.state.tray[0]]), [original[3], ...original.slice(0, 3)]);
  place(0, 0);
  offer(1);
  const choices = studio.state.tray.map(id => effectiveEdges(studio.state.cards[id]));
  assert.equal(new Set(choices.map(edges => edges[0])).size, 4);
  assert.equal(new Set(choices.map(edges => edges[3])).size, 1);
  // Rotating a fitting card can break a link to a placed neighbor.
  let badChoice = null;
  for (let tray = 0; tray < choices.length && badChoice === null; tray++) {
    for (let step = 0; step < 4; step++) {
      if (!validateCommand(studio.state, { type: 'place', tray, cell: 1 }).ok) {
        badChoice = tray;
        break;
      }
      studio.dispatch({ type: 'rotateTray', tray });
    }
  }
  assert.notEqual(badChoice, null);
  assert.equal(studio.dispatch({ type: 'place', tray: badChoice, cell: 1 }).reason, 'studio-edge-mismatch');
  assert.equal(studio.state.cells[1], null);

  for (let cell = 1; cell < studio.state.cells.length; cell++) {
    offer(cell);
    place(cell % 4, cell);
  }
  assert.equal(isSolved(studio.state), true);
  assert.equal(studio.result, null);
  assert.equal(Object.keys(studio.state.cards).length, 40);
  assert.equal(studio.dispatch({ type: 'recall', cell: 21 }).ok, true);
  offer(21);
  place(2, 21);
  assert.equal(analyzeBoard(studio.state).mismatched, 0);
  const restored = Session.restore(studio.snapshot());
  assert.equal(studio.stateHash, restored.stateHash);
});
