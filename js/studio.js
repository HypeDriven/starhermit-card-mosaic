// Open Studio uses the ordinary board and commands with a renewable supply.
import { directionBetween, effectiveEdges, neighbors } from './rules.js';
import { createRng } from './rng.js';

function requirements(state, cell) {
  const edges = [null, null, null, null];
  for (const neighbor of neighbors(state, cell)) {
    const card = state.cards[state.cells[neighbor]];
    if (card) {
      const dir = directionBetween(state, cell, neighbor);
      edges[dir] = effectiveEdges(card)[(dir + 2) % 4];
    }
  }
  return edges;
}

function fits(card, edges) {
  const actual = effectiveEdges(card);
  return edges.every((edge, i) => edge === null || edge === actual[i]);
}

function nextRotation(card, edges) {
  for (let step = 1; step < 4; step++) {
    const rot = (card.rot + step) % 4;
    if (fits({ ...card, rot }, edges)) return rot;
  }
  return null;
}

function dealCard(state, slot, edges = [null, null, null, null]) {
  const rng = createRng(`${state.seed}:studio:${state.tick}:${slot}`);
  const exposed = edges.indexOf(null);
  const accent = createRng(`${state.seed}:studio:${state.tick}`).int(state.palette);
  const id = `studio-${state.tick}-${slot}`;
  const old = state.tray[slot];
  if (old !== null) delete state.cards[old];
  state.cards[id] = {
    id,
    edges: edges.map((edge, dir) => edge ?? (exposed === dir ? (accent + slot) % state.palette : rng.int(state.palette))),
    rot: 0,
    slot,
    locked: false,
  };
  state.tray[slot] = id;
}

const OK = Object.freeze({ ok: true });
const reject = reason => ({ ok: false, reason });

// Returning null delegates ordinary tray rotation and other shared commands.
export function validateStudioCommand(state, cmd) {
  const { cell, tray, type } = cmd;
  switch (type) {
    case 'place':
      if (!Number.isInteger(tray) || tray < 0 || tray >= state.tray.length) return reject('bad-tray-slot');
      if (state.tray[tray] === null) return reject('tray-slot-empty');
      break;
    case 'studioOffer':
    case 'recall':
    case 'rotateCell':
      break;
    case 'swap':
      return reject('unknown-command');
    case 'lock':
      return reject('lock-disabled');
    default:
      return null;
  }
  if (!Number.isInteger(cell) || cell < 0 || cell >= state.cells.length) return reject('bad-cell');
  const id = state.cells[cell];
  if (type === 'place' || type === 'studioOffer') {
    if (id !== null) return reject('cell-occupied');
    if (type === 'studioOffer') return OK;
    return fits(state.cards[state.tray[tray]], requirements(state, cell)) ? OK : reject('studio-edge-mismatch');
  }
  if (id === null) return reject('cell-empty');
  if (type === 'recall') return OK;
  return nextRotation(state.cards[id], requirements(state, cell)) === null ? reject('studio-edge-mismatch') : OK;
}

export function applyStudioCommand(state, cmd, events) {
  const { cell, tray, type } = cmd;
  switch (type) {
    case 'studioOffer': {
      const edges = requirements(state, cell);
      for (let slot = 0; slot < state.tray.length; slot++) dealCard(state, slot, edges);
      events.push({ type, cell });
      return true;
    }
    case 'place': {
      const card = state.tray[tray];
      state.tray[tray] = null;
      state.cards[card].slot = -1;
      state.cells[cell] = card;
      dealCard(state, tray);
      events.push({ type, card, tray, cell });
      break;
    }
    case 'recall': {
      const card = state.cells[cell];
      state.cells[cell] = null;
      delete state.cards[card];
      events.push({ type, card, cell });
      break;
    }
    case 'rotateCell': {
      const card = state.cards[state.cells[cell]];
      card.rot = nextRotation(card, requirements(state, cell));
      events.push({ type, card: card.id, cell, rot: card.rot });
      break;
    }
    default:
      return false;
  }
  state.movesUsed++;
  return true;
}

export function studioLegalCommands(state) {
  const commands = [];
  state.cells.forEach((id, cell) => {
    const edges = requirements(state, cell);
    if (id === null) {
      commands.push({ type: 'studioOffer', cell });
      state.tray.forEach((card, tray) => {
        if (card !== null && fits(state.cards[card], edges)) commands.push({ type: 'place', tray, cell });
      });
    } else {
      commands.push({ type: 'recall', cell });
      if (nextRotation(state.cards[id], edges) !== null) commands.push({ type: 'rotateCell', cell });
    }
  });
  state.tray.forEach((card, tray) => {
    if (card !== null) commands.push({ type: 'rotateTray', tray });
  });
  return commands;
}
