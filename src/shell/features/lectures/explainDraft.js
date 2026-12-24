// Unfinished answers, saved on this device on every keystroke so closing the
// tab loses nothing. Cleared once the finished answer is saved to the account.
const keyOf = (userId, lectureId, conceptId, kind) => `rxt-explain-draft-v1:${userId || "anon"}:${lectureId}:${conceptId}:${kind}`;

export function readDraft(...id) {
  try { return JSON.parse(globalThis.localStorage?.getItem(keyOf(...id)) || "null"); } catch { return null; }
}
/** Returns false when the browser refused to store it. */
export function writeDraft(draft, ...id) {
  try { globalThis.localStorage.setItem(keyOf(...id), JSON.stringify(draft)); return true; } catch { return false; }
}
export function clearDraft(...id) {
  try { globalThis.localStorage?.removeItem(keyOf(...id)); } catch { /* storage unavailable */ }
}
