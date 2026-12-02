import { describe, expect, it } from "vitest";
import { stripLectureBodyForLocalCache, lectureMetaForCloud, teachingMapForMatching } from "./lectureMetaCache.js";

describe("stripLectureBodyForLocalCache", () => {
  it("keeps list metadata but leaves slide bodies to the on-demand cloud fetch", () => {
    const row = stripLectureBodyForLocalCache({
      id: "lec-1", blockId: "b1", lectureTitle: "Liver Function Tests",
      chunks: [{ markdown: "full slide text" }], fullText: "duplicate full text",
      extractedText: "legacy extracted text", content: "legacy content", images: [{ file: "figure.png" }],
    });
    expect(row).toEqual({ id: "lec-1", blockId: "b1", lectureTitle: "Liver Function Tests", images: [{ file: "figure.png" }] });
  });

  it("keeps only the teaching-map fields lecture matching reads, under a separate field", () => {
    const teachingMap = { summary: "S", clinicalHook: "H", bigPicture: "B",
      sections: [{ title: "T1", clinicalRelevance: "C1", coreContent: "long prose", anchorQuestion: "Q", keyTerms: ["k"] }] };
    const row = stripLectureBodyForLocalCache({ id: "lec-1", teachingMap, notebooklmNotes: "350KB of notes" });
    expect(row.teachingMap).toBeUndefined();
    expect(row.notebooklmNotes).toBeUndefined();
    expect(row.teachingMapIndex).toEqual({ summary: "S", clinicalHook: "H", sections: [{ title: "T1", clinicalRelevance: "C1" }] });
    expect(teachingMapForMatching(row)).toEqual(row.teachingMapIndex);
    expect(teachingMapForMatching({ teachingMap })).toBe(teachingMap);
    expect(teachingMapForMatching({})).toEqual({});
  });

  it("never sends the local index to the cloud, so a merge cannot replace the full map", () => {
    const row = stripLectureBodyForLocalCache({ id: "lec-1", teachingMap: { sections: [{ title: "T" }] } });
    expect(lectureMetaForCloud(row)).toEqual({ id: "lec-1" });
  });
});
