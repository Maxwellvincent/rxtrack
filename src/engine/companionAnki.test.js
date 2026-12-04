import { describe, expect, it } from "vitest";
import { weaknessTargets, normalizeCards, isDuplicate, cardTags, companionDeck, ankiImportText, ankiNotes, lectureTags, NOTE_TYPE } from "./companionAnki.js";

const units = [{ id: "u1", title: "Hypersomnolence & Narcolepsy", start: 13, end: 18, objectiveIds: ["o1"] }, { id: "u2", title: "OSA", start: 19, end: 24, objectiveIds: ["o2"] }];
const objectives = [{ id: "o1", code: "SOM.NB.0175", objective: "Describe narcolepsy" }, { id: "o2", code: "SOM.NB.0176", objective: "Describe OSA" }];
const tagMap = { objectives: { "SOM.NB.0175": [["0175", "PL_Lec::NB_3::NB_Lecture_62_Sleep_Wake_Disorders"]] } };

describe("targeted Anki cards", () => {
  it("collects weak spots only: rebuild gaps, recurring wrong associations and missed questions, high priority first", () => {
    const progress = { u1: { reconstruction: { result: { missing: [{ point: "hypocretin (orexin) neuron loss", slide: 15 }], incorrect: [{ claim: "cataplexy causes loss of consciousness", fix: "consciousness preserved", slide: 16 }], incomplete: [] } } } };
    const evidence = { learningJournal: [{ questionKey: "q1", objectiveIds: ["o2"], correct: false, at: 2, learningContext: { topic: "OSA", keyed: "Upper airway collapse", selected: "Central apnea" } },
      { questionKey: "q2", objectiveIds: ["o2"], correct: true, at: 3 }, { questionKey: "q3", objectiveIds: ["o2"], correct: false, assisted: true, at: 4, learningContext: { keyed: "x", selected: "y" } }] };
    const misconceptions = [{ key: "c", selected: "Central apnea", keyed: ["Upper airway collapse"], count: 2, objectiveIds: ["o2"], resolved: false }, { key: "r", selected: "z", keyed: [], count: 2, objectiveIds: ["o1"], resolved: true }];
    const t = weaknessTargets({ units, progress, objectives, evidence, misconceptions });
    expect(t.map(x => [x.kind, x.code, x.priority, x.unitId])).toEqual([
      ["wrong claim", "K", "high", "u1"], ["recurring wrong association", "D", "high", "u2"], ["missed fact", "T", "medium", "u1"], ["missed question", "K", "medium", "u2"]]);
    expect(t[0].text).toContain("consciousness preserved");
  });

  it("keeps single-fact clozes tied to a weak spot", () => {
    const targets = [{ id: "a", kind: "missed fact", code: "T", priority: "medium", unitId: "u1", objectiveIds: ["o1"] }];
    const cards = normalizeCards({ cards: [
      { targetId: "a", text: "Narcolepsy type 1 = loss of {{c1::hypocretin (orexin)}} neurons.", extra: "No orexin, no wake stabilizer." },
      { targetId: "a", text: "Narcolepsy type 1 = loss of {{c1::hypocretin (orexin)}} neurons.", extra: "dup" },
      { targetId: "a", text: "{{c1::A}} and {{c2::B}}", extra: "" }, { targetId: "zz", text: "x {{c1::y}}" }, { targetId: "a", text: "no cloze" }] }, targets);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ code: "T", unitId: "u1", objectiveIds: ["o1"] });
  });

  it("flags near-duplicates of existing notes, ignoring cloze markup and HTML", () => {
    expect(isDuplicate("Narcolepsy type 1 = loss of {{c1::hypocretin}} neurons in hypothalamus", ["Narcolepsy type 1: loss of <b>hypocretin</b> neurons in the {{c1::hypothalamus}}"])).toBe(true);
    expect(isDuplicate("CPAP treats {{c1::obstructive}} sleep apnea", ["Narcolepsy type 1 = loss of hypocretin neurons"])).toBe(false);
  });

  it("tags with the Proper Learning scheme plus unit, error code and priority", () => {
    const card = { text: "x {{c1::y}}", extra: "e", code: "K", priority: "high", unitId: "u1", objectiveIds: ["o1"], kind: "wrong claim" };
    expect(lectureTags(objectives, tagMap)).toEqual(["PL_Lec::NB_3::NB_Lecture_62_Sleep_Wake_Disorders"]);
    expect(cardTags(card, { objectives, units, tagMap })).toEqual(["PL_Atomic", "PL_Companion", "PL_Lec::NB_3::NB_Lecture_62_Sleep_Wake_Disorders", "PL_Obj::0175", "PL_Unit::Hypersomnolence_Narcolepsy", "PL_Err::K", "PL_Priority::high"]);
    const ctx = { objectives, units, tagMap, lectureTitle: "NB 62 Sleep-Wake Disorders", deck: "D::Companion" };
    const file = ankiImportText([card], ctx).split("\n");
    expect(file.slice(0, 5)).toEqual(["#separator:tab", "#html:true", `#notetype:${NOTE_TYPE}`, "#deck:D::Companion", "#tags column:4"]);
    expect(file[5].split("\t")).toHaveLength(4);
    expect(file[5]).toContain("Objective 0175: Describe narcolepsy");
    expect(ankiNotes([card], ctx)[0]).toMatchObject({ deckName: "D::Companion", modelName: NOTE_TYPE, fields: { Text: "x {{c1::y}}", Extra: "e" }, options: { allowDuplicate: false } });
  });

  it("puts cards in the lecture's Proper Learning deck under ::Companion", () => {
    const decks = ["AnKing::Mikey Med School::62 - Sleep Wake Disorders", "AnKing::Proper Learning::Term 2::NB 3::Week-16::NB Lecture-62: Sleep-Wake Disorders", "AnKing::Proper Learning::Term 2::NB 3::Week-16::NB Lecture-62: Sleep-Wake Disorders::Pickle"];
    expect(companionDeck(decks, "NB 62 Sleep-Wake Disorders")).toBe("AnKing::Proper Learning::Term 2::NB 3::Week-16::NB Lecture-62: Sleep-Wake Disorders::Companion");
    expect(companionDeck([], "NB 62 Sleep-Wake")).toBe("AnKing::Proper Learning::RxTrack Companion::NB 62 Sleep-Wake");
  });
});
