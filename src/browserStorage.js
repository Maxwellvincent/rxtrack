// Small preferences remain usable for this session if browser storage is full.
const sessionPreferences = new Map();
export function readPreference(key, fallback = null) {
  if (sessionPreferences.has(key)) return sessionPreferences.get(key);
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
}
export function writePreference(key, value) {
  sessionPreferences.set(key, value);
  try { localStorage.setItem(key, value); sessionPreferences.delete(key); return true; }
  catch { return false; }
}
export function storageReport(storage = globalThis.localStorage) {
  const entries = [];
  try {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (!key?.startsWith('rxt')) continue;
      const value = storage.getItem(key) || '';
      entries.push({ key: key.replace(/^rxt:[^:]+:/, ''), bytes: 2 * (key.length + value.length) });
    }
  } catch { /* unavailable browser storage */ }
  return { bytes: entries.reduce((sum, entry) => sum + entry.bytes, 0), entries: entries.sort((a, b) => b.bytes - a.bytes) };
}
// Firestore may reorder map fields. Keep arrays ordered and never coerce
// primitive values, truncate history or compare only IDs/counts.
function equalRecord(a,b) {
  if (Object.is(a,b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length &&
    keys.every(k => Object.hasOwn(b,k) && equalRecord(a[k],b[k]));
}

function matchesRecord(raw, confirmed) {
  if (raw == null) return false;
  if (raw === confirmed) return true;
  const local = JSON.parse(raw);
  // Restrict the fallback to round-trippable JSON written by the app.
  return JSON.stringify(local) === raw && equalRecord(local,JSON.parse(confirmed));
}

// Never remove a divergent local copy: it may contain work not yet synced.
// A legacy reader can require that the retained mirror also matches.
export function releaseConfirmedCloudCopy(key, value, storage = globalThis.localStorage, retainKey) {
  try {
    const raw = storage.getItem(key);
    if (raw == null || value == null || key === retainKey) return false;
    const confirmed = JSON.stringify(value);
    if (!matchesRecord(raw, confirmed)) return false;
    if (retainKey && !matchesRecord(storage.getItem(retainKey), confirmed)) return false;
    if (storage.getItem(key) !== raw) return false;
    storage.removeItem(key);
    return true;
  } catch { return false; }
}
