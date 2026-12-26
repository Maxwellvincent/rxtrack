/**
 * Local caps for stores whose history belongs in Firestore.
 *
 * Some stores are append-only and grow without limit: every generated MCQ,
 * every missed question, forever. Mirroring all of that into localStorage cost
 * ~630KB of a ~5MB budget that the lectures and objectives actually need, and
 * it only grows as more blocks are imported.
 *
 * The full history stays in the cloud — these keys are pushed to `kv` like any
 * other. What is kept locally is a working set: the recent entries, which are
 * the ones a session actually reads.
 */

/** Newest-last arrays (missed questions): keep the tail. */
export function capArray(list, max) {
  const arr = Array.isArray(list) ? list : [];
  return arr.length <= max ? arr : arr.slice(arr.length - max);
}

/**
 * Keyed maps (the MCQ bank, keyed `${objectiveId}_r${round}`): keep the most
 * recently touched entries.
 *
 * Ordering falls back to insertion order when an entry carries no timestamp,
 * which is what the existing bank entries look like — so this degrades to
 * "keep the last N added" rather than dropping everything.
 */
export function capMapEntries(map, max, stampOf = (v) => v?.savedAt || v?.updatedAt || v?.createdAt || null) {
  const obj = map && typeof map === "object" && !Array.isArray(map) ? map : {};
  const keys = Object.keys(obj);
  if (keys.length <= max) return obj;

  const ordered = keys
    .map((k, i) => ({ k, i, t: stampOf(obj[k]) }))
    .sort((a, b) => {
      if (a.t && b.t) return String(a.t).localeCompare(String(b.t));
      if (a.t) return 1;   // stamped entries are newer than unstamped ones
      if (b.t) return -1;
      return a.i - b.i;    // otherwise insertion order
    });

  const keep = ordered.slice(ordered.length - max);
  const out = {};
  for (const { k } of keep) out[k] = obj[k];
  return out;
}

/** How much of each capped store stays on this device. */
export const LOCAL_CAPS = {
  "rxt-mcq-bank": 40,
  "rxt-missed-questions": 50,
};

/**
 * Weak concepts carry their own evidence: the questions that produced them, the
 * lectures they touch. That evidence is most of the 696KB — the concept itself
 * is a line of text. Keep a couple of each locally; the cloud keeps the rest.
 */
export function trimWeakConcepts(store) {
  if (!store || typeof store !== "object") return store;
  const out = {};
  for (const [blockId, list] of Object.entries(store)) {
    out[blockId] = Array.isArray(list)
      ? list.map((c) => ({
          ...c,
          sourceQuestions: (c?.sourceQuestions || []).slice(-2),
          lectureLabels: (c?.lectureLabels || []).slice(-3),
          linkedLecIds: (c?.linkedLecIds || []).slice(-3),
        }))
      : list;
  }
  return out;
}

/**
 * Keys whose local copy is derived, not authoritative.
 *
 * Applied on the way IN as well as out: a pull that restores the full history
 * undoes the cap, which is exactly what happened — dl-sessions came back at
 * 881KB after a reload, twice.
 */
export function applyLocalCap(key, value) {
  if (key === "rxt-weak-concepts") return trimWeakConcepts(value);
  const max = LOCAL_CAPS[key];
  if (!max) return value;
  return Array.isArray(value) ? capArray(value, max) : capMapEntries(value, max);
}

/**
 * Keys the pull must not restore at all.
 *
 * DeepLearn sessions live in users/{uid}/dlSessions, a document each, because
 * together they crossed the 900KB doc guard. The legacy kv blob is still there
 * and restoring it puts 881KB straight back.
 *
 * Question banks are read straight from Firestore by stores/questionBanks.js —
 * 51 files, 618KB — so a local copy is dead weight that only competes with the
 * store for the same document.
 */
// These stores already hydrate directly from Firestore; restoring kv copies
// into localStorage duplicates data without improving offline durability.
export const SKIP_ON_PULL = new Set([
  "rxt-source-use-v1", "rxt-anki-objective-tags-v1", "rxt-calibration", "rxt-dl-sessions", "rxt-question-banks", "rxt-gen-questions",
  "rxt-lecture-quiz-sessions", "rxt-lecture-qstats", "rxt-learner-evidence-v1",
  "rxt-question-ratings-v1", "rxt-question-style-profile-v1",
]);

/**
 * Per-file and per-block caches whose stores read Firestore whenever a user is
 * signed in (stores/questionBanks.js, questionBankAnalysis.js, atomTermIndex.js,
 * generatedQuestions.js).
 * A local copy is never read back, so the sign-in pull does not restore them and
 * reclaims older copies only after comparing with a server snapshot.
 */
const CLOUD_SERVED_PREFIXES = [
  "rxt-learner-evidence-v1-shard-",
  "rxt-review-pages-v1:", "rxt-question-figures:", "rxt-study-guides-v1:",
  "rxt-source-relationships-v1:", "rxt-lecture-companion-v1:",
  "rxt-lecture-concepts-v1:", "rxt-objective-parts-v1:",
  "rxt-question-bank-v2:",
  "rxt-question-bank-index-v2",
  "rxt-question-bank-analysis-v1:",
  "rxt-atom-index-",
  "rxt-gen-questions-v2:",
  "rxt-gen-questions-index-v2",
];

export function skipLocalRestore(key) {
  return SKIP_ON_PULL.has(key) || isCloudServedKey(key);
}

export function isCloudServedKey(key) {
  return typeof key === "string" && CLOUD_SERVED_PREFIXES.some((prefix) => key === prefix || key.startsWith(prefix));
}
