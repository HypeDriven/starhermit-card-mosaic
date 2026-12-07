// content.test.mjs — validators over every shipped content source, plus
// determinism and versioned-field shape checks for generated documents.

import assert from 'node:assert/strict';
import {
  MOTIFS, THEMES, CONTENT_VERSION,
  generatePuzzle, instantiate, validateContent,
  JOURNEY, journeyContent,
  dailyKey, dailyContent,
  PRACTICE_DIFFICULTIES, practiceContent,
  CHALLENGES, challengeContent,
  LESSONS, lessonContent,
  DAILY_TASKS, dailyTaskContent, dailyTaskCleared,
  monthKey, daysInMonth, completedMonthDays, isFullMonth, monthlyContent,
  DEFAULT_CUSTOM_RULES, encodeCustomRules, decodeCustomRules, customContent,
  openStudioContent, featuredContentById,
} from '../js/content.js';
import { Session } from '../js/session.js';
import { test } from './helpers.mjs';

function assertValid(doc, label) {
  const v = validateContent(doc);
  assert.equal(v.ok, true, label + ' invalid: ' + v.errors.join(', '));
  assert.match(v.solutionHash, /^[0-9a-f]{8}$/, label + ' solutionHash');
  return v;
}

// ---------------------------------------------------------------------------
// catalog shape
// ---------------------------------------------------------------------------

test('catalog: >=40 journey stages, 5 themes, 8 motifs', () => {
  assert.ok(JOURNEY.length >= 40, 'journey stages: ' + JOURNEY.length);
  assert.equal(JOURNEY.length, 50);
  assert.equal(THEMES.length, 5);
  assert.equal(MOTIFS.length, 8);
  assert.equal(PRACTICE_DIFFICULTIES.length, 4);
  assert.equal(CHALLENGES.length, 5);
  assert.equal(LESSONS.length, 6);
});

// ---------------------------------------------------------------------------
// every shipped content doc validates
// ---------------------------------------------------------------------------

test('validateContent: all 50 journey stages', () => {
  for (let i = 0; i < JOURNEY.length; i++) {
    const doc = journeyContent(i);
    assertValid(doc, 'journey-' + i);
  }
});

test('validateContent: all 5 challenges, two seeds each', () => {
  for (const c of CHALLENGES) {
    for (const seed of ['content-seed-a', 'content-seed-b']) {
      assertValid(challengeContent(c.id, seed), c.id + '/' + seed);
    }
  }
});

test('validateContent: all 6 lessons', () => {
  for (const l of LESSONS) {
    const { content } = lessonContent(l.id);
    assert.ok(content, l.id);
    assertValid(content, l.id);
    assert.ok(Array.isArray(l.steps) && l.steps.length >= 1, l.id + ' steps');
    for (const s of l.steps) {
      assert.ok(['place', 'recall', 'rotateTray', 'lock', 'terminal'].includes(s.require.type),
        l.id + '/' + s.id + ' require.type');
    }
  }
});

test('validateContent: all 4 practice difficulties, two seeds each', () => {
  for (const d of PRACTICE_DIFFICULTIES) {
    for (const seed of ['content-seed-a', 'content-seed-b']) {
      assertValid(practiceContent(d.id, seed), d.id + '/' + seed);
    }
  }
});

test('validateContent: 7 consecutive daily dates', () => {
  const base = Date.parse('2026-08-10T00:00:00Z');
  for (let i = 0; i < 7; i++) {
    const key = dailyKey(new Date(base + i * 86400000));
    const doc = dailyContent(key);
    assert.equal(doc.contentId, 'daily-' + key);
    assertValid(doc, key);
  }
});

test('five daily tasks issue distinct shared and solvable deals with their advertised constraints', () => {
  assert.deepEqual(DAILY_TASKS.map(({ id }) => id), ['fit', 'clean', 'clock', 'score', 'decoys']);
  for (const date of ['2026-12-03', '2028-02-29', '2029-01-01']) {
    const docs = DAILY_TASKS.map(({ id }) => dailyTaskContent(date, id));
    assert.equal(new Set(docs.map(({ seed }) => seed)).size, 5);
    for (const doc of docs) {
      assertValid(doc, doc.contentId);
      assert.deepEqual(featuredContentById(doc.contentId), doc);
      assert.notEqual(doc.contentId, dailyContent(date).contentId);
    }
    const [fit, clean, clock, score, decoys] = docs;
    assert.equal(fit.mechanics.rotation, false);
    assert.equal(clean.goals.noHints, true);
    assert.equal(clock.goals.timeLimitMs, 75000);
    assert.equal(score.goals.scoreTarget, 400);
    assert.equal(score.mechanics.lock, true);
    assert.equal(decoys.cards.filter((card) => card.decoy).length, 5);
  }
  assert.equal(dailyTaskContent('2029-02-29', 'fit'), null);
  assert.equal(dailyTaskContent('2026-12-03', 'other'), null);
});

test('a daily objective is graded by completion, use of hints, the clock and total points', () => {
  const date = '2026-12-03';
  const result = { terminalReason: 'complete', elapsedMs: 74900, score: { total: 400 }, assists: { hints: 0, undos: 1 } };
  for (const { id } of DAILY_TASKS) {
    assert.equal(dailyTaskCleared(dailyTaskContent(date, id), result), true);
    assert.equal(dailyTaskCleared(dailyTaskContent(date, id), { ...result, terminalReason: 'conceded' }), false);
  }
  assert.equal(dailyTaskCleared(dailyTaskContent(date, 'clean'), { ...result, assists: { hints: 1 } }), false);
  assert.equal(dailyTaskCleared(dailyTaskContent(date, 'clock'), { ...result, elapsedMs: 75000 }), false);
  assert.equal(dailyTaskCleared(dailyTaskContent(date, 'score'), { ...result, score: { total: 399 } }), false);
});

test('the score target is attainable with consecutive locks through real play', () => {
  const doc = dailyTaskContent('2026-12-03', 'score');
  const round = new Session(doc, { mode: 'daily', sessionId: 'score-target' });
  const anchoredCells = doc.cards.filter((card) => card.cell >= 0).map((card) => card.cell);
  for (const cell of anchoredCells.slice(0, 3)) {
    assert.equal(round.dispatch({ type: 'lock', cell }).ok, true);
  }
  for (const [cell, { card }] of Object.entries(doc.solution)) {
    const { slot } = round.state.cards[card];
    if (slot < 0) continue;
    assert.equal(round.dispatch({ type: 'place', tray: slot, cell: Number(cell) }, 12000).ok, true);
  }
  assert.ok(round.result);
  assert.equal(dailyTaskCleared(doc, round.result), true);
});

test('the calendar mark requires all five tasks on every date of that UTC month', () => {
  const month = '2028-02';
  assert.equal(monthKey(new Date('2028-03-01T00:30:00+02:00')), month);
  assert.equal(daysInMonth(month), 29);
  assert.equal(daysInMonth('2029-02'), 28);
  assert.equal(daysInMonth('2027-12'), 31);
  assert.equal(daysInMonth('2028-13'), 0);
  const wins = {};
  for (let day = 1; day <= 29; day++) {
    wins[month + '-' + String(day).padStart(2, '0')] = Object.fromEntries(DAILY_TASKS.map(({ id }) => [id, { score: 500, completed: true }]));
  }
  assert.equal(isFullMonth(month, wins), true);
  wins['2028-02-29'].clock.completed = false;
  assert.equal(completedMonthDays(month, wins), 28);
  assert.equal(isFullMonth(month, wins), false);
  assert.equal(isFullMonth('2028-13', wins), false);
});

test('the monthly challenge stays shared and has a separate solvable board each UTC month', () => {
  const nov = monthlyContent('2026-11');
  const dec = monthlyContent('2026-12');
  assertValid(nov, 'November monthly');
  assertValid(dec, 'December monthly');
  assert.notDeepEqual(nov.cards, dec.cards);
  assert.deepEqual(featuredContentById(dec.contentId), dec);
  assert.notEqual(dec.seed, dailyTaskContent('2026-12-01', 'fit').seed);
  assert.equal(monthlyContent('2026-00'), null);
});

test('practice timing keeps the deal and only adds a soft scoring clock when enabled', () => {
  const untimed = practiceContent('skilled', 'same-seed', { timed: false });
  const timed = practiceContent('skilled', 'same-seed', { timed: true });
  assert.notEqual(timed.contentId, untimed.contentId);
  assert.equal(timed.seed, untimed.seed);
  assert.deepEqual(timed.cards, untimed.cards);
  assert.deepEqual(timed.initialRotations, untimed.initialRotations);
  assert.equal(timed.goals.timeLimitMs, null);
  assert.equal(untimed.goals.timeLimitMs, null);
  assert.ok(timed.goals.scoreParMs > 0);
  assert.equal(untimed.goals.timerVisible, false);
  assert.equal(untimed.goals.par.ms, null);
  assert.deepEqual(featuredContentById(timed.contentId), timed);
  assert.deepEqual(featuredContentById(untimed.contentId), untimed);
});

test('versioned custom code shares the exact deal and rejects edited, malformed and out-of-range rules', () => {
  const rules = { width: 8, height: 2, motifs: 8, decoys: 12, rotation: false, seed: 0xfedcba98 };
  const code = encodeCustomRules(rules);
  assert.deepEqual(decodeCustomRules(' ' + code.toLowerCase() + ' '), rules);
  const doc = customContent(code);
  assertValid(doc, 'custom');
  assert.deepEqual(featuredContentById(doc.contentId), doc);
  assert.deepEqual(doc.grid, { w: 8, h: 2 });
  assert.equal(doc.palette, 8);
  assert.equal(doc.mechanics.rotation, false);
  assert.equal(doc.traySize, Math.ceil(16 * 0.55) + 12);
  assert.notDeepEqual(doc.cards, customContent(encodeCustomRules({ ...rules, seed: rules.seed - 1 })).cards);
  const corrupt = code.slice(0, -1) + (code.endsWith('0') ? '1' : '0');
  assert.equal(decodeCustomRules(corrupt), null);
  assert.equal(decodeCustomRules('CM2-' + code.slice(4)), null);
  assert.equal(encodeCustomRules({ ...DEFAULT_CUSTOM_RULES, seed: 0x100000000 }), null);
  assert.equal(encodeCustomRules({ ...DEFAULT_CUSTOM_RULES, decoys: 13 }), null);
  assert.equal(encodeCustomRules({ ...DEFAULT_CUSTOM_RULES, width: 1 }), null);
  const largest = customContent(encodeCustomRules({ ...rules, height: 8 }));
  assertValid(largest, 'largest custom board');
  assert.equal(largest.traySize, 28);
});

test('open studio content has a larger empty board, reusable starter supply and no time or move par', () => {
  const doc = openStudioContent('fixtures');
  assertValid(doc, 'studio');
  assert.deepEqual(doc.grid, { w: 6, h: 6 });
  assert.equal(doc.mechanics.studio, true);
  assert.deepEqual(doc.solution, {});
  assert.equal(doc.traySize, 4);
  assert.equal(doc.goals.moveLimit, null);
  assert.equal(doc.goals.timeLimitMs, null);
  assert.deepEqual(doc.goals.par, { moves: null, ms: null });
  assert.deepEqual(featuredContentById(doc.contentId), doc);
  assert.equal(validateContent({ ...doc, goals: { ...doc.goals, moveLimit: 3 } }).ok, false);
  assert.equal(validateContent({ ...doc, mechanics: { ...doc.mechanics, lock: true } }).ok, false);
  assert.equal(validateContent({ ...doc, cards: doc.cards.map((card) => ({ ...card, id: 'duplicate' })) }).ok, false);
});

// ---------------------------------------------------------------------------
// determinism
// ---------------------------------------------------------------------------

test('determinism: identical generatePuzzle inputs -> byte-identical JSON', () => {
  const params = { w: 4, h: 4, palette: 5, removed: 8, rotation: true, lock: true, decoys: 2, prelocked: 1 };
  const a = generatePuzzle('det', 'det-seed', params);
  const b = generatePuzzle('det', 'det-seed', params);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  // and across the content sources
  assert.equal(JSON.stringify(journeyContent(7)), JSON.stringify(journeyContent(7)));
  assert.equal(JSON.stringify(dailyContent('2026-08-18')), JSON.stringify(dailyContent('2026-08-18')));
});

test('determinism: different seeds -> different docs', () => {
  const params = { w: 4, h: 4, palette: 5, removed: 8, rotation: true, lock: true, decoys: 1 };
  const a = generatePuzzle('det', 'seed-one', params);
  const b = generatePuzzle('det', 'seed-two', params);
  assert.notEqual(JSON.stringify(a.cards), JSON.stringify(b.cards));
  const pa = practiceContent('expert', 'aaa');
  const pb = practiceContent('expert', 'bbb');
  assert.notEqual(JSON.stringify(pa.cards), JSON.stringify(pb.cards));
});

// ---------------------------------------------------------------------------
// versioned document shape
// ---------------------------------------------------------------------------

test('content docs carry required versioned fields', () => {
  const docs = [
    journeyContent(0),
    journeyContent(49),
    dailyContent('2026-08-18'),
    practiceContent('master', 'shape'),
    challengeContent('grand', 'shape'),
    lessonContent('lesson-place').content,
  ];
  for (const doc of docs) {
    assert.equal(doc.version, CONTENT_VERSION, doc.contentId);
    assert.equal(typeof doc.contentId, 'string');
    assert.equal(typeof doc.seed, 'string');
    assert.ok(doc.goals && typeof doc.goals === 'object', doc.contentId + ' goals');
    assert.ok('moveLimit' in doc.goals && 'timeLimitMs' in doc.goals, doc.contentId + ' goal keys');
    assert.ok(doc.goals.par && Number.isInteger(doc.goals.par.moves) && Number.isInteger(doc.goals.par.ms),
      doc.contentId + ' par');
    assert.ok(doc.mechanics && typeof doc.mechanics.rotation === 'boolean'
      && typeof doc.mechanics.lock === 'boolean' && typeof doc.mechanics.decoys === 'boolean',
      doc.contentId + ' mechanics');
    assert.ok(THEMES.some((t) => t.id === doc.theme), doc.contentId + ' theme');
    assert.ok(doc.solution && doc.cards.length > 0 && Number.isInteger(doc.traySize));
  }
});

// ---------------------------------------------------------------------------
// validators reject corrupted docs
// ---------------------------------------------------------------------------

test('validateContent rejects corrupted documents', () => {
  const good = journeyContent(0);
  const cases = {
    'grid-out-of-bounds': (d) => { d.grid.w = 9; },
    'palette-out-of-bounds': (d) => { d.palette = 99; },
    'edge-out-of-palette': (d) => { d.cards[0].edges[0] = 99; },
    'bad-cell (duplicate)': (d) => { d.cards[1].cell = d.cards[0].cell; },
    'move-limit-below-minimum': (d) => { d.goals.moveLimit = 0; },
    'time-limit-too-tight': (d) => { d.goals.timeLimitMs = 100; },
  };
  for (const [label, mutate] of Object.entries(cases)) {
    const doc = JSON.parse(JSON.stringify(good));
    mutate(doc);
    const v = validateContent(doc);
    assert.equal(v.ok, false, label + ' must be rejected');
    assert.ok(v.errors.length > 0);
    assert.equal(v.solutionHash, null);
  }
});

// every validated doc instantiates into a Session without throwing
test('validated content instantiates into sessions', () => {
  const docs = [
    journeyContent(0), journeyContent(25), journeyContent(49),
    dailyContent('2026-08-18'), practiceContent('master', 'inst'),
    challengeContent('glasswork', 'inst'), lessonContent('lesson-decoy').content,
  ];
  for (const doc of docs) {
    const session = new Session(doc, { mode: 'practice', sessionId: 'inst-' + doc.contentId });
    assert.ok(session.stateHash.length === 8);
    const st = instantiate(doc);
    assert.equal(st.status, 'active');
  }
});
