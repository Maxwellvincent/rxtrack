/**
 * Where a lecture's content came from, and whether this term's course has
 * confirmed it.
 *
 * Decks from an earlier term are loaded before the real syllabus exists, so
 * they are provisional: worth studying, not yet known to be taught, and likely
 * to be renumbered. Rows with neither field (everything uploaded before this
 * existed) are the course's own lectures and count as confirmed.
 */
export const PRIOR_TERM = "prior-term";
export const OFFICIAL = "official";

export const UNCONFIRMED = "unconfirmed";
export const CONFIRMED = "confirmed";
export const REMOVED = "removed";
export const CONFIRMATIONS = [UNCONFIRMED, CONFIRMED, REMOVED];

export const confirmationOf = (lecture) => lecture?.confirmation || CONFIRMED;
export const isUnconfirmed = (lecture) => confirmationOf(lecture) === UNCONFIRMED;
export const isRemoved = (lecture) => confirmationOf(lecture) === REMOVED;

/** The fields an import stamps on each lecture it writes. */
export function provenanceFor(source, { label = "", now = new Date() } = {}) {
  if (source === PRIOR_TERM) {
    return { contentSource: PRIOR_TERM, contentSourceLabel: String(label || "").trim() || "Prior term", confirmation: UNCONFIRMED, confirmedAt: null };
  }
  return { contentSource: OFFICIAL, contentSourceLabel: null, confirmation: CONFIRMED, confirmedAt: now.toISOString() };
}

/**
 * Best first guess for a set of files, from the teaching dates in their names:
 * a term lasts under two months, so older dates mean an earlier term's decks.
 * With only a "(2026)" tag, a past year is an earlier term, but the current
 * year could be either, so `source` is null and the learner has to say.
 */
export function guessSource(dates, now = new Date(), years = []) {
  const known = (dates || []).filter(Boolean).sort();
  const year = known.length ? null : Math.max(0, ...years.filter(Boolean));
  if (year) return year < now.getFullYear() ? { source: PRIOR_TERM, label: `${year} term` } : { source: null, label: `${year} term` };
  if (!known.length || now - new Date(`${known[known.length - 1]}T12:00:00`) < 60 * 86400000) return { source: OFFICIAL, label: "" };
  const month = new Date(`${known[0]}T12:00:00`).toLocaleDateString("en-US", { month: "short", year: "numeric" });
  return { source: PRIOR_TERM, label: `${month} term` };
}

/** Short badge text, or null for a confirmed lecture. */
export function provenanceBadge(lecture) {
  if (isRemoved(lecture)) return "Not taught this term";
  if (isUnconfirmed(lecture)) return `${lecture.contentSourceLabel || "Prior term"} · unconfirmed`;
  return null;
}

/**
 * Objectives minus those that belong to a lecture dropped from this term. They
 * stay in the store, so restoring the lecture brings them and their answers back.
 */
export function withoutRemovedObjectives(objectives, lectures) {
  const removed = new Set((lectures || []).filter(isRemoved).flatMap((l) => [l.id, ...(l.mergedFrom || []).map((m) => m?.id)]));
  if (!removed.size || !Array.isArray(objectives)) return objectives;
  return objectives.filter((objective) => !removed.has(objective?.linkedLecId));
}

/** Lecture numbers this row had before the course renumbered it. */
export function numbersAfterRenumber(lecture, nextNumber) {
  const previous = lecture?.previousLectureNumbers || [];
  const current = lecture?.lectureNumber;
  if (current == null || nextNumber == null || Number(current) === Number(nextNumber)) return previous;
  return [...new Set([...previous, Number(current)])];
}
