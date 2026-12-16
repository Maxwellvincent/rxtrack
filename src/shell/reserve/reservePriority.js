// Today publishes its plan order here (today's queue, then the next days'
// planned lectures) so the background question reserve fills lectures in the
// order they will be studied. Kept in memory and in localStorage so the order
// survives a reload before Today renders again.
const KEY = blockId => `rxt-reserve-priority:${blockId}`;
const memory = new Map();
const listeners = new Set();

export function readReservePriority(blockId) {
  if (!blockId) return [];
  if (memory.has(blockId)) return memory.get(blockId);
  try {
    const saved = JSON.parse(localStorage.getItem(KEY(blockId)) || "[]");
    const ids = Array.isArray(saved) ? saved.filter(id => typeof id === "string") : [];
    memory.set(blockId, ids);
    return ids;
  } catch {
    return [];
  }
}

export function setReservePriority(blockId, ids = []) {
  if (!blockId) return;
  const next = [...new Set(ids.filter(id => typeof id === "string" && id))];
  const current = readReservePriority(blockId);
  if (current.length === next.length && current.every((id, index) => id === next[index])) return;
  memory.set(blockId, next);
  try { localStorage.setItem(KEY(blockId), JSON.stringify(next)); } catch { /* memory copy still applies */ }
  listeners.forEach(listener => listener());
}

export function subscribeReservePriority(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
