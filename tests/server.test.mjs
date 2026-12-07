import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { dailyTaskContent, journeyContent, monthKey, monthlyContent, practiceContent } from '../js/content.js';
import { Session } from '../js/session.js';
import { solveSession, test } from './helpers.mjs';

async function withServer(run) {
  const data = await mkdtemp(join(tmpdir(), 'card-mosaic-api-'));
  const entrypoint = fileURLToPath(new URL('../server.js', import.meta.url));
  const child = spawn(process.execPath, [entrypoint, '0'], {
    env: { ...process.env, CARD_MOSAIC_DATA: data },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    const console = createInterface({ input: child.stdout });
    const line = await new Promise((resolve, reject) => {
      console.once('line', resolve);
      child.once('exit', () => reject(new Error('Card Mosaic API stopped before listening')));
      child.once('error', reject);
    });
    const url = /http:\/\/localhost:\d+/.exec(line)?.[0];
    assert.ok(url, line);
    await run(url.replace('localhost', '127.0.0.1'));
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await once(child, 'exit');
    }
    await rm(data, { recursive: true, force: true });
  }
}

function completed(content, mode, { lock = false, hint = false } = {}) {
  const session = new Session(content, { mode });
  if (hint) assert.ok(session.hint());
  solveSession(session, { lock });
  return { result: session.result, replay: session.serializeReplay() };
}

async function post(url, entry) {
  const response = await fetch(url + '/api/v1/scores', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ board: entry.result.contentId, entry }),
  });
  return { status: response.status, data: await response.json() };
}

test('dev API serves and verifies featured daily and monthly challenges alongside legacy results', () => withServer(async url => {
  const current = await fetch(url + '/api/v1/daily').then(response => response.json());
  assert.equal(current.contentId, 'daily-' + current.key);
  assert.deepEqual(current.tasks.map(task => task.id), ['fit', 'clean', 'clock', 'score', 'decoys']);
  assert.equal(current.monthly.contentId, 'monthly-' + current.monthly.key);

  const legacy = completed(journeyContent(0), 'journey');
  assert.deepEqual(await post(url, legacy), { status: 200, data: { ok: true, rank: 1, total: 1 } });

  const target = completed(dailyTaskContent(current.key, 'score'), 'daily', { lock: true });
  assert.ok(target.result.score.chainBonus > 0);
  assert.deepEqual(await post(url, target), { status: 200, data: { ok: true, rank: 1, total: 1 } });
  assert.deepEqual(await post(url, target), { status: 200, data: { ok: true, rank: 1, total: 1 } });
  const assisted = completed(dailyTaskContent(current.key, 'clean'), 'daily', { hint: true });
  assert.deepEqual(await post(url, assisted), { status: 400, data: { error: 'daily-goal-incomplete' } });

  const monthly = completed(monthlyContent(current.monthly.key), 'monthly');
  assert.deepEqual(await post(url, monthly), { status: 200, data: { ok: true, rank: 1, total: 1 } });
  const lastYear = new Date();
  lastYear.setUTCFullYear(lastYear.getUTCFullYear() - 1);
  const expired = completed(monthlyContent(monthKey(lastYear)), 'monthly');
  assert.deepEqual(await post(url, expired), { status: 400, data: { error: 'content-window-closed' } });
}));

test('dev API restores the clock variant and rejects inaccurate board modes or seeds', () => withServer(async url => {
  const timed = completed(practiceContent('casual', 'verify-clock', { timed: true }), 'practice');
  assert.ok(timed.result.score.timeBonus > 0);
  assert.equal((await post(url, timed)).status, 200);
  const calm = completed(practiceContent('casual', 'verify-clock', { timed: false }), 'practice');
  assert.equal(calm.result.score.timeBonus, 0);
  assert.equal((await post(url, calm)).status, 200);

  timed.replay.mode = 'score';
  assert.deepEqual(await post(url, timed), { status: 400, data: { error: 'mode-mismatch' } });
  timed.replay.mode = 'practice';
  timed.replay.seed = 'different';
  assert.deepEqual(await post(url, timed), { status: 400, data: { error: 'seed-mismatch' } });
}));
