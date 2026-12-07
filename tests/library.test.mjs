import assert from 'node:assert/strict';
import { test } from './helpers.mjs';
import { practiceContent, DAILY_TASKS } from '../js/content.js';
import { bookmarkKey, saveBookmark, removeBookmark } from '../js/library.js';
import { mergeDocs, normalize } from '../js/migrate.js';
import { Session } from '../js/session.js';

test('a bookmarked deal restores the same tray, board and optional clock', () => {
  const original = practiceContent('expert', 'saved-deal', { timed: true });
  const key = bookmarkKey(original);
  const saved = saveBookmark({}, original, 123);
  const merged = mergeDocs(normalize({ progress: { bookmarks: saved } }), normalize({}));
  const restored = merged.progress.bookmarks[key].content;
  const a = new Session(original);
  const b = new Session(restored);
  assert.deepEqual(b.state, a.state);
  assert.deepEqual(restored.goals, original.goals);
});

test('a newer removal survives cloud conflicts in either merge order', () => {
  const content = practiceContent('casual', 'deleted-deal', { timed: false });
  const key = bookmarkKey(content);
  const initial = saveBookmark({}, content, 100);
  const active = normalize({ progress: { bookmarks: initial } });
  const removed = normalize({ progress: { bookmarks: removeBookmark(initial, key, 200) } });
  assert.equal(mergeDocs(active, removed).progress.bookmarks[key].content, null);
  assert.equal(mergeDocs(removed, active).progress.bookmarks[key].content, null);
});

test('a cloud merge grants the month mark when it brings together all completed tasks', () => {
  const device = {};
  const account = {};
  for (let n = 1; n <= 28; n++) {
    const day = `2026-02-${String(n).padStart(2, '0')}`;
    device[day] = {};
    account[day] = {};
    for (const [index, task] of DAILY_TASKS.entries()) {
      const source = index % 2 ? account : device;
      source[day][task.id] = { score: 400, completed: true };
    }
  }
  const result = mergeDocs(normalize({ progress: { dailyTasks: device } }), normalize({ progress: { dailyTasks: account } }));
  assert.equal(result.progress.monthMarks['2026-02'], true);
  assert.equal(result.progress.dailyTasks['2026-02-01'].fit.score, 400);
});
