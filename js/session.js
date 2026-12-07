// session.js — session lifecycle around the rules engine: validated commands,
// snapshots, undo, replay envelopes, hints, and elapsed-time plumbing.
// Pure logic module; the host (main.js) owns the wall clock and rendering.

import {
  createInitialState, cloneState, hashState, canonicalStringify,
  validateCommand, applyCommand, applyInvalid, terminalCondition, isSolved,
  analyzeBoard, directionBetween, neighbors, listLegalCommands, effectiveEdges, quantizeElapsed, compareResults,
  SCHEMA_VERSION,
} from './rules.js';
import { instantiate, validateContent } from './content.js';
import { createRng } from './rng.js';

export const BUILD_VERSION = '1.0.0';
export const REPLAY_SCHEMA = 1;

let commandSeq = 0;

/**
 * mode rules: { undoAllowed, hintAllowed, ranked, label }
 */
export const MODES = Object.freeze({
  learn:     { undoAllowed: true,  hintAllowed: true,  ranked: false, label: 'Learn' },
  journey:   { undoAllowed: true,  hintAllowed: true,  ranked: false, label: 'Journey' },
  daily:     { undoAllowed: true,  hintAllowed: false, ranked: true,  label: 'Daily' },
  practice:  { undoAllowed: true,  hintAllowed: true,  ranked: false, label: 'Practice' },
  challenge: { undoAllowed: false, hintAllowed: false, ranked: true,  label: 'Challenge' },
  score:     { undoAllowed: true,  hintAllowed: false, ranked: true,  label: 'Score Chase' },
  monthly:   { undoAllowed: true,  hintAllowed: false, ranked: true,  label: 'Monthly challenge' },
  studio:    { undoAllowed: true,  hintAllowed: false, ranked: false, label: 'Open Studio' },
});

function assistCounts(saved) {
  const count = n => Number.isSafeInteger(n) && n >= 0 ? n : 0;
  return { hints: count(saved?.hints), undos: count(saved?.undos) };
}

function configuredAssists(options) {
  return {
    ...(typeof options?.undoAllowed === 'boolean' ? { undoAllowed: options.undoAllowed } : {}),
    ...(typeof options?.hintAllowed === 'boolean' ? { hintAllowed: options.hintAllowed } : {}),
  };
}

export class Session {
  /**
   * @param content validated content document
   * @param opts { mode, sessionId, undoAllowed?, hintAllowed?, scoreBonuses?, lesson? }
   */
  constructor(content, opts = {}) {
    const v = validateContent(content);
    if (!v.ok) throw new Error('invalid content: ' + v.errors.join(','));
    this.content = content;
    this.mode = opts.mode || 'practice';
    const modeRules = MODES[this.mode] || MODES.practice;
    this.assistOptions = configuredAssists(opts);
    this.undoAllowed = this.assistOptions.undoAllowed ?? modeRules.undoAllowed;
    this.hintAllowed = this.assistOptions.hintAllowed ?? (modeRules.hintAllowed || (this.mode === 'daily' && content.goals.noHints === true));
    this.scoreBonuses = content.goals.scoreBonuses === true || opts.scoreBonuses === true;
    this.ranked = modeRules.ranked;
    this.sessionId = opts.sessionId || ('s-' + hashState(canonicalStringify({ c: content.contentId, t: Date.now(), r: Math.floor(Math.random() * 1e9) })));
    this.lesson = opts.lesson || null;

    this.initialState = instantiate(this.scoreBonuses && content.goals.scoreBonuses !== true
      ? { ...content, goals: { ...content.goals, scoreBonuses: true } } : content);
    this.state = cloneState(this.initialState);
    this.initialHash = hashState(this.state);
    this.commands = [];        // ordered applied commands (incl. invalid markers)
    this.stateHashes = [];     // every 8 applied commands
    this.snapshots = [];       // for undo: state before each command
    this.lastMatched = analyzeBoard(this.state).matched;
    this.result = null;        // set on terminal
    this._assistsUsed = assistCounts(null);
    this._cmdSalt = (commandSeq++ * 2654435761) >>> 0;
  }

  /** Unique, dedupe-safe command id (idempotent retry protection). */
  nextCommandId() {
    let id;
    do {
      this._cmdSalt = (this._cmdSalt + 1) >>> 0;
      id = this.sessionId + ':' + this._cmdSalt;
    } while (this.state.appliedCommandIds.includes(id));
    return id;
  }

  get stateHash() { return hashState(this.state); }

  /** Live assist counts used so far in this session. */
  get assistsUsed() { return { ...this._assistsUsed }; }

  /** Board analysis for UI/HUD. */
  analysis() { return analyzeBoard(this.state); }

  /** Legal commands — single source of truth for hints/tutorials/nav. */
  legalCommands() { return listLegalCommands(this.state); }

  _noHelp() {
    return this.scoreBonuses && (this.undoAllowed || this.hintAllowed) &&
      this._assistsUsed.hints === 0 && this._assistsUsed.undos === 0;
  }

  _snapshotState() {
    this.snapshots.push(cloneState(this.state));
    if (this.state.mechanics.studio && this.snapshots.length > 128) this.snapshots.shift();
  }

  /**
   * Dispatch a player command.
   * @param cmd command object (id optional; one is assigned when absent)
   * @param elapsedMs authoritative active-play milliseconds from the host clock
   * @returns { ok, reason?, events, terminal? }
   */
  dispatch(cmd, elapsedMs = 0) {
    if (this.result) return { ok: false, reason: 'round-over', events: [] };
    if (cmd.id === undefined) cmd = { ...cmd, id: this.nextCommandId() };
    // Stamp quantized authoritative elapsed so replays reproduce auto-settle.
    cmd = { ...cmd, elapsed: quantizeElapsed(elapsedMs) };
    if (cmd.type === 'settle' && this.scoreBonuses) cmd.noHelp = this._noHelp();

    const check = validateCommand(this.state, cmd);
    if (!check.ok) {
      // invalid placement stays reversible: log it, penalize, keep layout
      this._snapshotState();
      const events = applyInvalid(this.state, cmd, check.reason);
      this.commands.push({ ...cmd, invalid: check.reason });
      return { ok: false, reason: check.reason, events };
    }

    this._snapshotState();
    const events = applyCommand(this.state, cmd);
    this.commands.push(cmd);
    this._afterCommand(events, cmd.elapsed, cmd.id);
    return { ok: true, events, terminal: this.result };
  }

  _afterCommand(events, elapsedMs, triggeringId = null) {
    const pending = events.find((e) => e.type === 'terminal-pending');
    const done = events.find((e) => e.type === 'terminal');
    if (pending && !done) {
      // auto-settle through the real pipeline so replays are self-contained;
      // its id derives from the triggering command for replay determinism
      const settle = {
        type: 'settle', id: (triggeringId || this.nextCommandId()) + ':settle', elapsedMs: quantizeElapsed(elapsedMs),
        ...(this.scoreBonuses ? { noHelp: this._noHelp() } : {}),
      };
      const settleEvents = applyCommand(this.state, settle);
      this.commands.push(settle);
      events.push(...settleEvents);
    }
    const term = events.find((e) => e.type === 'terminal');
    if (term) {
      this.result = {
        terminalReason: term.reason,
        score: { ...this.state.score },
        elapsedMs: this.state.elapsedMs,
        movesUsed: this.state.movesUsed,
        swapsUsed: this.state.swapsUsed,
        invalidCount: this.state.invalidCount,
        sessionId: this.sessionId,
        contentId: this.content.contentId,
        contentVersion: this.content.version,
        seed: this.content.seed,
        mode: this.mode,
        assists: { ...this._assistsUsed },
      };
    }
    if (this.commands.length % 8 === 0) {
      this.stateHashes.push({ n: this.commands.length, hash: this.stateHash });
    }
  }

  /** Concede the round. */
  concede(elapsedMs = 0) {
    if (this.result) return { ok: false, reason: 'round-over', events: [] };
    const cmd = { type: 'concede', id: this.nextCommandId(), elapsedMs: quantizeElapsed(elapsedMs) };
    this._snapshotState();
    const events = applyCommand(this.state, cmd);
    this.commands.push(cmd);
    this._afterCommand(events, elapsedMs);
    return { ok: true, events, terminal: this.result };
  }

  /**
   * Refresh the authoritative clock (timed modes): settles automatically when
   * the time limit lapses. Returns terminal result if the round just ended.
   */
  clockUpdate(elapsedMs) {
    if (this.result) return null;
    if (this.state.timeLimitMs !== null && elapsedMs >= this.state.timeLimitMs) {
      const cmd = { type: 'settle', id: this.nextCommandId(), elapsedMs: quantizeElapsed(elapsedMs) };
      this._snapshotState();
      const events = applyCommand(this.state, cmd);
      this.commands.push(cmd);
      this._afterCommand(events, elapsedMs);
      return this.result;
    }
    return null;
  }

  /** Undo the last command (where mode rules permit). */
  undo() {
    if (!this.undoAllowed || this.result || this.snapshots.length === 0) return { ok: false, reason: 'undo-unavailable' };
    this.state = this.snapshots.pop();
    // remove the matching log entry (and an auto-settle if it came along)
    this.commands.pop();
    while (this.stateHashes.at(-1)?.n > this.commands.length) this.stateHashes.pop();
    this._assistsUsed.undos++;
    this.lastMatched = analyzeBoard(this.state).matched;
    return { ok: true, events: [{ type: 'undo' }] };
  }

  /** Show a clue about the current board. Lessons still teach their exact steps. */
  hint() {
    if (!this.hintAllowed || this.result) return null;
    const clue = this.mode === 'learn' ? this._lessonHint() : this._trayClue();
    if (clue) this._assistsUsed.hints++;
    return clue;
  }

  _trayClue() {
    const st = this.state;
    let rotated = null;
    for (let cell = 0; cell < st.cells.length; cell++) {
      if (st.cells[cell] !== null) continue;
      const touching = neighbors(st, cell).filter(n => st.cells[n] !== null);
      if (!touching.length) continue;
      const required = touching.map(n => {
        const direction = directionBetween(st, cell, n);
        const motif = effectiveEdges(st.cards[st.cells[n]])[(direction + 2) % 4];
        return { direction, motif };
      });
      for (const [tray, id] of st.tray.entries()) {
        if (id === null) continue;
        const card = st.cards[id], edges = effectiveEdges(card);
        const fits = turn => required.every(({ direction, motif }) => edges[(direction - turn + 4) % 4] === motif);
        if (fits(0)) return { text: 'A tray card fits an open cell.' };
        if (!rotated && st.mechanics.rotation && [1, 2, 3].some(fits)) {
          rotated = { text: 'Rotate this tray card — its motifs are turned.', card: id, tray };
        }
      }
    }
    if (rotated) return rotated;
    if (st.cells.every(id => id === null) && st.tray.some(id => id !== null)) return { text: 'A tray card fits an open cell.' };
    return { text: 'Try rearranging cards on the table.' };
  }

  _lessonHint() {
    const st = this.state;
    // 1) a tray card that belongs in an empty cell
    for (let t = 0; t < st.tray.length; t++) {
      const id = st.tray[t];
      if (id === null) continue;
      for (let cell = 0; cell < st.cells.length; cell++) {
        const sol = this.content.solution[cell];
        if (!sol || sol.card !== id) continue;
        if (st.cells[cell] !== null) continue;
        const targetRot = sol.rot || 0;
        if (st.cards[id].rot !== targetRot && st.mechanics.rotation) {
          const cmd = { type: 'rotateTray', tray: t };
          if (validateCommand(st, cmd).ok) {
            return { command: cmd, text: 'Rotate this tray card — its motifs are turned.', card: id, tray: t };
          }
        }
        const cmd = { type: 'place', tray: t, cell };
        if (validateCommand(st, cmd).ok) {
          return { command: cmd, text: 'This card fits the highlighted cell.', card: id, tray: t, cell };
        }
      }
    }
    // 2) a misplaced card worth recalling
    for (let cell = 0; cell < st.cells.length; cell++) {
      const id = st.cells[cell];
      if (id === null || st.cards[id].locked) continue;
      const sol = this.content.solution[cell];
      if (!sol || sol.card !== id || st.cards[id].rot !== (sol.rot || 0)) {
        const cmd = { type: 'recall', cell };
        if (validateCommand(st, cmd).ok) {
          return { command: cmd, text: 'This card sits better elsewhere — recall it.', card: id, cell };
        }
      }
    }
    // 3) a lockable card
    if (st.mechanics.lock) {
      for (const cmd of listLegalCommands(st)) {
        if (cmd.type === 'lock') {
          return { command: cmd, text: 'This card matches all its neighbors — lock it.', cell: cmd.cell };
        }
      }
    }
    return null;
  }

  // -------------------------------------------------------------------------
  // replay envelope
  // -------------------------------------------------------------------------

  serializeReplay() {
    return {
      schema: REPLAY_SCHEMA,
      build: BUILD_VERSION,
      mode: this.mode,
      contentVersion: this.content.version,
      contentId: this.content.contentId,
      seed: this.content.seed,
      initialHash: this.initialHash,
      ...(this.scoreBonuses ? { scoreBonuses: true, assists: { ...this._assistsUsed } } : {}),
      ...(Object.keys(this.assistOptions).length ? { assistOptions: { ...this.assistOptions } } : {}),
      startedAt: this.startedAt || null,
      commands: this.commands.map((c) => ({ ...c })),
      stateHashes: this.stateHashes.slice(),
      result: this.result ? { ...this.result } : null,
    };
  }

  /**
   * Deterministically replay an envelope against fresh content.
   * Returns { ok, hash, state, mismatches[] } — used by the authoritative
   * validator (server.js) and the property tests.
   */
  static replay(content, envelope) {
    const session = new Session(content, {
      mode: envelope.mode || 'practice', sessionId: 'replay', scoreBonuses: envelope.scoreBonuses === true,
      ...configuredAssists(envelope.assistOptions),
    });
    if (session.scoreBonuses) session._assistsUsed = assistCounts(envelope.assists);
    const mismatches = [];
    if (envelope.initialHash && envelope.initialHash !== session.initialHash) {
      mismatches.push({ at: 0, expected: envelope.initialHash, actual: session.initialHash });
    }
    session._replayCommands(envelope.commands, mismatches);
    if (envelope.result && session.result) {
      if (envelope.result.terminalReason !== session.result.terminalReason ||
          envelope.result.score.total !== session.result.score.total) {
        mismatches.push({ at: 'result', expected: envelope.result, actual: session.result });
      }
    } else if (!!envelope.result !== !!session.result) {
      mismatches.push({ at: 'result', expected: envelope.result, actual: session.result });
    }
    return { ok: mismatches.length === 0, hash: session.stateHash, state: session.state, result: session.result, mismatches };
  }

  /**
   * Mirror of dispatch() driven purely by the logged command stream.
   * A logged settle that follows an identical auto-settle is verified and
   * consumed rather than applied twice.
   */
  _replayCommands(commands, mismatches = null) {
    for (let i = 0; i < commands.length; i++) {
      const raw = commands[i];
      const cmd = { ...raw };
      const invalid = cmd.invalid;
      delete cmd.invalid;
      if (cmd.type === 'settle' && this.state.status === 'terminal') {
        // auto-settle already applied: verify the logged copy agrees, and keep
        // the dedupe window identical to the live session
        if (mismatches && this.state.elapsedMs !== (cmd.elapsedMs || 0)) {
          mismatches.push({ at: i, expected: cmd.elapsedMs, actual: this.state.elapsedMs });
        }
        if (mismatches && this.scoreBonuses && cmd.noHelp !== this._noHelp()) {
          mismatches.push({ at: i, expected: this._noHelp(), actual: cmd.noHelp });
        }
        if (cmd.id != null && !this.state.appliedCommandIds.includes(cmd.id)) {
          this.state.appliedCommandIds.push(cmd.id);
          if (this.state.appliedCommandIds.length > 64) this.state.appliedCommandIds.shift();
        }
        this.commands.push(raw);
        continue;
      }
      const check = validateCommand(this.state, cmd);
      if (!check.ok) {
        if (mismatches && invalid !== check.reason) {
          mismatches.push({ at: i, expected: 'invalid:' + invalid, actual: 'invalid:' + check.reason });
        }
        this._snapshotState();
        applyInvalid(this.state, cmd, check.reason);
        this.commands.push(raw);
        continue;
      }
      if (cmd.type === 'settle' && this.scoreBonuses && terminalCondition(this.state, cmd.elapsedMs) === 'complete') cmd.noHelp = this._noHelp();
      this._snapshotState();
      const events = applyCommand(this.state, cmd);
      this.commands.push(raw);
      this._afterCommand(events, cmd.elapsed ?? cmd.elapsedMs ?? 0, cmd.id);
      if (this.result) {
        // consume any remaining logged settle copies, then stop
        continue;
      }
    }
  }

  /** Compact resumable snapshot (last-safe local save). */
  snapshot() {
    return {
      schema: REPLAY_SCHEMA,
      savedAt: new Date().toISOString(),
      content: this.content,
      mode: this.mode,
      sessionId: this.sessionId,
      commandSalt: this._cmdSalt,
      ...(this.scoreBonuses ? { scoreBonuses: true } : {}),
      ...(Object.keys(this.assistOptions).length ? { assistOptions: { ...this.assistOptions } } : {}),
      commands: this.commands.map((c) => ({ ...c })),
      lessonStep: this.lessonStep ?? null,
      // assist counters are not derivable from the command log
      assists: { ...(this._assistsUsed || { hints: 0, undos: 0 }) },
    };
  }

  /** Restore from snapshot by replaying the command log (never trusting state). */
  static restore(snapshot) {
    if (!Array.isArray(snapshot?.commands)) return null;
    let session;
    try {
      session = new Session(snapshot.content, {
        mode: snapshot.mode,
        sessionId: snapshot.sessionId,
        lesson: snapshot.lesson || null,
        scoreBonuses: snapshot.scoreBonuses === true,
        ...configuredAssists(snapshot.assistOptions),
      });
    } catch {
      return null;
    }
    const mismatches = [];
    session._assistsUsed = assistCounts(snapshot.assists);
    session._replayCommands(snapshot.commands, mismatches);
    if (mismatches.length > 0) return null; // corrupted snapshot — refuse to resume
    session.lessonStep = snapshot.lessonStep ?? null;
    if (Number.isInteger(snapshot.commandSalt) && snapshot.commandSalt >= 0 && snapshot.commandSalt <= 0xffffffff) {
      session._cmdSalt = snapshot.commandSalt;
    }
    return session;
  }
}

export { compareResults, isSolved, effectiveEdges, createRng };
