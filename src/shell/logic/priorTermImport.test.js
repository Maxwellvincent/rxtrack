// The whole provisional-lecture path: last term's decks go in first, then the
// real course arrives renumbered. File names are the ones the course site uses.
import { describe, expect, it, vi } from "vitest";
import { OFFICIAL, PRIOR_TERM, provenanceFor } from "../../lectureProvenance.js";
import { objectiveLectureNumberConflict } from "../../engine/lectureIdentity.js";
import { planBulkImport, summarizePlan, toLocalRow, withSavedLecture } from "./bulkIngest.js";
import { filenameDate, parseLectureFilename, upsertLecture } from "./lectureIngest.js";
import { setLectureConfirmation, updateLectureNumber } from "./lectureStatus.js";

const file = (name) => ({ name });
const uploaded = (id, lectureNumber, lectureTitle, extra = {}) => toLocalRow({
  id, blockId: "b", lectureType: "LEC", lectureNumber, lectureTitle, uploadedAt: "2026-12-23", chunks: [{ text: "x" }], ...provenanceFor(PRIOR_TERM), ...extra,
});

describe("course-site file names", () => {
  it.each([
    ["2026-06-08_Lecture 01_PUBH_Foundations to Wellness - EOH_Slides.pdf", "LEC", 1, "Foundations to Wellness - EOH"],
    ["2026-06-08_DLA 01_Community Medicine - Culture and Medicine _HPWP_.pdf", "DLA", 1, "Community Medicine - Culture and Medicine HPWP"],
    ["2026-06-09_Lecture 03_Micro I Bacteriology_students.pdf", "LEC", 3, "Micro I Bacteriology"],
    ["2026-06-09_Lecture 04_PUBH_Culture _ Medicine_Updated Slides.pdf", "LEC", 4, "Culture Medicine"],
    ["2026-06-11_Lecture 08-Normal Distribution-Student Slides.pdf", "LEC", 8, "Normal Distribution"],
    ["2026-06-19_Lecture 20 Patient Safety II - Student.pdf", "LEC", 20, "Patient Safety II"],
    ["2026-06-24_Lecture 26_ETHC_Confidentiality and Malpractice_Student.pdf", "LEC", 26, "Confidentiality and Malpractice"],
    ["2026-06-23_Informed Consent_Slides_Student.pdf", "LEC", null, "Informed Consent"],
    ["2026-07-08_Lecture 41 _Hypersensitivity_students.pdf", "LEC", 41, "Hypersensitivity"],
    ["2026-07-14_Lecture49_A Difficult Patient_StudentVersion.pdf", "LEC", 49, "A Difficult Patient"],
    ["Lecture 31 Ethics_End of Life_Fall 2026_Student Version.pdf", "LEC", 31, "Ethics End of Life"],
    ["Lecture 37_Humoral Immune Response I_students.pdf", "LEC", 37, "Humoral Immune Response I"],
    ["Lecture 40-Is This Test Good.pdf", "LEC", 40, "Is This Test Good"],
    ["DLA 04 _Antibiotics_Students_Post.pdf", "DLA", 4, "Antibiotics"],
    ["DLA_11_PUBH_Biomedical_Informatics.pdf", "DLA", 11, "Biomedical Informatics"],
    ["2026-DLA_9_Ethical and Legal Issues in End of Life.pdf", "DLA", 9, "Ethical and Legal Issues in End of Life"],
    ["BPM 502_DLA_08_Organization_Delivery_Healthcare_Services.pdf", "DLA", 8, "Organization Delivery Healthcare Services"],
    ["2026_DLA_Communication and Empathy.pdf", "DLA", null, "Communication and Empathy"],
    ["DLA - Communication and Empathy (2026).pdf", "DLA", null, "Communication and Empathy"],
    ["DLA (2026) - Communication and Empathy.pdf", "DLA", null, "Communication and Empathy"],
    ["Lecture 03 - Micro I Bacteriology (2026).pdf", "LEC", 3, "Micro I Bacteriology"],
  ])("%s", (name, type, number, title) => {
    expect(parseLectureFilename(name)).toMatchObject({ type, number, title });
  });

  it("takes a date only from the front of the name", () => {
    expect(filenameDate("2026-06-09_Lecture 03_Micro.pdf")).toBe("2026-06-09");
    expect(filenameDate("Lecture 03 2026-06-09.pdf")).toBeNull();
    expect(filenameDate("2026-DLA_9_Ethics.pdf")).toBeNull();
  });
});

describe("loading an earlier term, then the real one", () => {
  it("fills the numbered schedule slot without taking last term's date", () => {
    const stub = { id: "slot3", blockId: "b", lectureType: "LEC", lectureNumber: 3, lectureTitle: "", lectureDate: "2027-01-12" };
    const [row] = planBulkImport([file("2026-06-09_Lecture 03_Micro I Bacteriology_students.pdf")], [stub], "b", { source: PRIOR_TERM });
    expect(row).toMatchObject({ action: "fill", fillsId: "slot3", lectureDate: null });
    const { lecture } = upsertLecture([stub], { id: "new", blockId: "b", lectureType: "LEC", lectureNumber: 3, lectureTitle: "Micro I Bacteriology", lectureDate: row.lectureDate, chunks: [{ text: "x" }], ...provenanceFor(PRIOR_TERM) });
    expect(lecture).toMatchObject({ id: "slot3", lectureDate: "2027-01-12", confirmation: "unconfirmed" });
  });

  it("recognises the official deck under its new number and keeps the lecture's id", () => {
    const old = uploaded("prior", 37, "Humoral Immune Response I");
    const [row] = planBulkImport([file("2027-02-03_Lecture 35_Humoral Immune Response I_students.pdf")], [old], "b", { source: OFFICIAL });
    expect(row).toMatchObject({ action: "fill", fillsId: "prior", movedFrom: 37, lectureDate: "2027-02-03" });
    const { lecture } = upsertLecture([old], { id: "new", blockId: "b", lectureType: "LEC", lectureNumber: 35, lectureTitle: "Humoral Immune Response I", chunks: [{ text: "y" }], ...provenanceFor(OFFICIAL) });
    expect(lecture).toMatchObject({ id: "prior", lectureNumber: 35, previousLectureNumbers: [37], confirmation: "confirmed", contentSourceLabel: null });
    // Its objectives were extracted while it was Lecture 37; they still count.
    expect(objectiveLectureNumberConflict({ lectureNumber: 37 }, lecture)).toBe(false);
    expect(objectiveLectureNumberConflict({ lectureNumber: 12 }, lecture)).toBe(true);
  });

  it("matches a title whether or not it kept its department tag", () => {
    const old = uploaded("prior", 2, "PUBH - Biostatistics - Probability", { lectureType: "DLA" });
    const [row] = planBulkImport([file("DLA 03_PUBH_Biostatistics - Probability.pdf")], [old], "b", { source: OFFICIAL });
    expect(row).toMatchObject({ action: "fill", fillsId: "prior", movedFrom: 2 });
  });

  it("does not overwrite a different uploaded lecture that has the same number", () => {
    const old = uploaded("prior", 5, "Virology");
    expect(old.chunks).toEqual([]);
    const { lectures, action } = upsertLecture([old], { id: "new", blockId: "b", lectureType: "LEC", lectureNumber: 5, lectureTitle: "Biostatistics", chunks: [{ text: "y" }], ...provenanceFor(OFFICIAL) });
    expect(action).toBe("added");
    expect(lectures.map((l) => l.id)).toEqual(["prior", "new"]);
  });

  it("skips an earlier deck when this term's version is already in", () => {
    const real = uploaded("real", 3, "Micro I Bacteriology", provenanceFor(OFFICIAL));
    const plan = planBulkImport([file("2026-06-09_Lecture 03_Micro I Bacteriology_students.pdf")], [real], "b", { source: PRIOR_TERM });
    expect(plan[0].action).toBe("keep");
    expect(summarizePlan(plan)).toMatchObject({ add: 0, fill: 0, keep: 1 });
  });

  it("keeps lectures saved by the other imports running at the same time", () => {
    expect(withSavedLecture([{ id: "a" }, { id: "b" }], { id: "c" }).map((l) => l.id)).toEqual(["a", "b", "c"]);
    expect(withSavedLecture([{ id: "a", v: 1 }], { id: "a", v: 2 })).toEqual([{ id: "a", v: 2 }]);
  });
});

describe("changing a lecture's status or number", () => {
  const storeOf = (rows) => {
    let state = rows;
    return { read: () => state, write: (_u, next) => { state = next; } };
  };

  it("confirms several lectures and leaves a failed one unconfirmed", async () => {
    const store = storeOf([uploaded("a", 1, "A"), uploaded("b", 2, "B")]);
    const save = vi.fn(async (_u, row) => ({ saved: row.id === "a" }));
    const now = new Date("2027-01-11T12:00:00Z");
    expect(await setLectureConfirmation("u", ["a", "b"], "confirmed", { store, save, now })).toEqual({ saved: ["a"], failed: ["b"] });
    expect(store.read()).toMatchObject([{ confirmation: "confirmed", confirmedAt: now.toISOString() }, { confirmation: "unconfirmed" }]);
    // Metadata only: sending chunks would replace the cloud copy of the text.
    expect(save.mock.calls[0][1]).not.toHaveProperty("chunks");
  });

  it("renumbers a lecture, remembering the old number", async () => {
    const store = storeOf([uploaded("a", 37, "A")]);
    const save = vi.fn(async () => ({ saved: true }));
    await updateLectureNumber("u", "a", "35", { store, save });
    expect(store.read()[0]).toMatchObject({ id: "a", lectureNumber: 35, previousLectureNumbers: [37] });
    await expect(updateLectureNumber("u", "a", "0", { store, save })).rejects.toThrow("1 to 999");
    expect(save).toHaveBeenCalledTimes(1);
  });
});
