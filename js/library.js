import { validateContent } from './content.js';
import { canonicalStringify, hashState } from './rules.js';

const MAX_SAVED = 24;
const MAX_RECORDS = 56;

function storedContent(content, validate = false) {
  if (!content || !Array.isArray(content.cards) || content.cards.length > 120 ||
      typeof content.contentId !== 'string' || typeof content.seed !== 'string' ||
      !content.goals || !content.grid || !Number.isInteger(content.grid.w) || !Number.isInteger(content.grid.h) ||
      content.grid.w < 2 || content.grid.w > 8 || content.grid.h < 2 || content.grid.h > 8) return null;
  try {
    const text = JSON.stringify(content);
    if (text.length > 14000 || (validate && !validateContent(content).ok)) return null;
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function bookmarkKey(content) {
  return hashState({ id: content.contentId, seed: content.seed, goals: content.goals });
}

export function normalizeBookmarks(records) {
  if (!records || typeof records !== 'object' || Array.isArray(records)) return {};
  const valid = [];
  let saved = 0;
  const latest = Object.entries(records)
    .filter(([key, item]) => /^[a-f0-9]{8}$/.test(key) && Number.isSafeInteger(item?.updatedAt) && item.updatedAt >= 0)
    .sort(([ka, a], [kb, b]) => b.updatedAt - a.updatedAt || ka.localeCompare(kb));
  for (const [key, item] of latest) {
    if (valid.length >= MAX_RECORDS) break;
    if (item.content === null) {
      valid.push([key, { updatedAt: item.updatedAt, content: null }]);
    } else if (saved < MAX_SAVED) {
      const content = storedContent(item.content);
      if (content && bookmarkKey(content) === key) {
        valid.push([key, { updatedAt: item.updatedAt, content }]);
        saved++;
      }
    }
  }
  return Object.fromEntries(valid);
}

export function saveBookmark(records, content, time) {
  const key = bookmarkKey(content);
  if (!records[key]?.content && Object.values(records).filter(item => item.content).length >= MAX_SAVED) return null;
  const copy = storedContent(content, true);
  if (!copy) return null;
  return { ...records, [key]: { updatedAt: Math.max(time, (records[key]?.updatedAt ?? -1) + 1), content: copy } };
}

export function removeBookmark(records, key, time) {
  if (!records[key]?.content) return records;
  return normalizeBookmarks({ ...records, [key]: { updatedAt: Math.max(time, records[key].updatedAt + 1), content: null } });
}

export function mergeBookmarks(device, account) {
  const records = { ...device };
  for (const [key, item] of Object.entries(account || {})) {
    const known = records[key];
    // Untimed conflicts are resolved consistently whichever device merges first.
    if (!known || item.updatedAt > known.updatedAt || (item.updatedAt === known.updatedAt &&
        (item.content === null || known.content && canonicalStringify(item) < canonicalStringify(known)))) records[key] = item;
  }
  return normalizeBookmarks(records);
}
