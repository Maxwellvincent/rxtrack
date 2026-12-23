import * as lecturesStore from "../../stores/lectures.js";
import { saveLectureToCloud } from "../../firebaseData.js";
import { CONFIRMATIONS, CONFIRMED, numbersAfterRenumber } from "../../lectureProvenance.js";

/** Save changed fields for one lecture: cloud first, then the local row. */
async function patchLecture(userId, lectureId, patchOf, deps) {
  const store = deps.store || lecturesStore;
  const save = deps.save || saveLectureToCloud;
  const lecture = (store.read(userId) || []).find((item) => item?.id === lectureId);
  if (!lecture) throw new Error("Lecture not found. Refresh and try again.");
  const patch = patchOf(lecture);
  if (userId) {
    // Metadata only, so the lecture's text is never re-uploaded.
    const result = await save(userId, { id: lecture.id, blockId: lecture.blockId, termId: lecture.termId, ...patch });
    if (!result?.saved) throw new Error("Could not save the change. Please retry.");
  }
  (userId && store.writeCloudSaved ? store.writeCloudSaved : store.write)(userId, (store.read(userId) || []).map((item) =>
    item?.id === lectureId ? { ...item, ...patch } : item));
  return { ...lecture, ...patch };
}

/**
 * Mark lectures confirmed, unconfirmed or not taught this term. Nothing is
 * deleted: a removed lecture keeps its text, objectives and answers.
 * Continues past a failed save and reports it.
 */
export async function setLectureConfirmation(userId, lectureIds, confirmation, deps = {}) {
  if (!CONFIRMATIONS.includes(confirmation)) throw new Error("Unknown lecture status.");
  const now = deps.now || new Date();
  const saved = [], failed = [];
  for (const id of lectureIds) {
    try {
      await patchLecture(userId, id, () => ({ confirmation, confirmedAt: confirmation === CONFIRMED ? now.toISOString() : null }), deps);
      saved.push(id);
    } catch { failed.push(id); }
  }
  return { saved, failed };
}

/** Give a lecture the number this term uses; everything linked to it stays linked. */
export async function updateLectureNumber(userId, lectureId, value, deps = {}) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > 999) throw new Error("Enter a lecture number from 1 to 999.");
  return patchLecture(userId, lectureId, (lecture) => ({
    lectureNumber: number,
    previousLectureNumbers: numbersAfterRenumber(lecture, number),
  }), deps);
}
