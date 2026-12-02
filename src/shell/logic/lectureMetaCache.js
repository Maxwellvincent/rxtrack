/**
 * The lecture list in localStorage holds metadata only. Slide text, NotebookLM
 * notes and full teaching maps live on the Firestore lecture document; a
 * 290-lecture account carried 2.5MB of them here and filled the browser quota.
 *
 * Lecture matching (question-bank linking) reads only a teaching map's summary,
 * clinical hook and section titles/relevance, so that slice is kept under a
 * separate field. It must not be written back as `teachingMap`: lecture pushes
 * merge into the cloud document, and Firestore replaces arrays wholesale, so a
 * slimmed `sections` array would erase the cloud map's section content.
 */
export function stripLectureBodyForLocalCache(lecture = {}) {
  const metadata = { ...lecture };
  for (const field of ["chunks", "fullText", "extractedText", "content", "notebooklmNotes"]) delete metadata[field];
  if (metadata.teachingMap) {
    const map = metadata.teachingMap;
    delete metadata.teachingMap;
    metadata.teachingMapIndex = {
      summary: map.summary,
      clinicalHook: map.clinicalHook,
      sections: (map.sections || []).map((section) => ({ title: section?.title, clinicalRelevance: section?.clinicalRelevance })),
    };
  }
  return metadata;
}

/** The teaching-map fields lecture matching reads, from a full or cached row. */
export function teachingMapForMatching(lecture) {
  return lecture?.teachingMap || lecture?.teachingMapIndex || {};
}

/** Lecture metadata as it may be merged into the cloud document. */
export function lectureMetaForCloud(meta = {}) {
  const { teachingMapIndex: _localOnly, ...rest } = meta;
  return rest;
}
