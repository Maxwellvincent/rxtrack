// @vitest-environment jsdom
// (push/pull round-trip through localStorage, which the default 'node' test
// environment doesn't provide; jsdom is scoped to just this file.)
import {installDomStorage} from "./stores/testEnv.js";
import { describe, it, expect, beforeAll } from "vitest";
import { createUserWithEmailAndPassword, signInWithEmailAndPassword } from "firebase/auth";
import { doc } from "firebase/firestore";
import { auth, db } from "./firebase";
import { __test } from "./firebaseData"; // export the primitives under __test

describe.skipIf(!globalThis.process?.env?.FIRESTORE_EMULATOR_HOST || !globalThis.process?.env?.FIREBASE_AUTH_EMULATOR_HOST)("firestore doc primitives", () => {
  let uid;
  beforeAll(async () => {
    installDomStorage();
    try { await createUserWithEmailAndPassword(auth, "d@d.com", "pw1234"); } catch {}
    const cred = await signInWithEmailAndPassword(auth, "d@d.com", "pw1234");
    uid = cred.user.uid;
  });
  it("writeDoc then readDoc round-trips the JSON value", async () => {
    const ref = __test.stateRef(uid, "terms");
    await __test.writeDoc(ref, [{ id: "t1", name: "Term 1" }]);
    const got = await __test.readDoc(ref);
    expect(got).toEqual([{ id: "t1", name: "Term 1" }]);
  });

  it("pull makes the cloud terms authoritative and push never re-adds a deleted block", async () => {
    await __test.writeDoc(__test.stateRef(uid, "terms"), [{ id: "t1", blocks: [{ id: "b1" }] }]);
    localStorage.setItem("rxt-terms", JSON.stringify([{ id: "t1", blocks: [{ id: "b1" }, { id: "deleted" }] }]));
    const { pushAllLocalDataToCloud, pullAllDataFromCloud } = await import("./firebaseData");
    await pushAllLocalDataToCloud(uid);
    expect((await __test.readDoc(__test.stateRef(uid, "terms")))[0].blocks.map(b => b.id)).toEqual(["b1"]);
    await pullAllDataFromCloud(uid);
    expect(JSON.parse(localStorage.getItem("rxt-terms"))[0].blocks.map(b => b.id)).toEqual(["b1"]);
  });

  it("pull is not empty for a kv-only account (no state/objectives/lectures)", async () => {
    // Fresh user so no state/terms/objectives/lectures docs exist at all —
    // the ONLY cloud data for this account is a single kv doc. This is the
    // exact shape that used to trip the early `{ empty: true }` return and
    // silently skip pullUserKvFromCloud.
    try { await createUserWithEmailAndPassword(auth, "kvonly@d.com", "pw1234"); } catch {}
    const cred = await signInWithEmailAndPassword(auth, "kvonly@d.com", "pw1234");
    const kvUid = cred.user.uid;

    const kvRef = doc(db, "users", kvUid, "kv", __test.encodeDocId("rxt-question-notes"));
    await __test.writeDoc(kvRef, { note: "hello" });

    localStorage.clear();
    const { pullAllDataFromCloud } = await import("./firebaseData");
    const result = await pullAllDataFromCloud(kvUid);
    expect(result).not.toEqual({ empty: true });

    // pullUserKvFromCloud runs in the background (fire-and-forget) off the
    // non-empty path — give it a tick to land in localStorage.
    await new Promise((r) => setTimeout(r, 300));
    expect(JSON.parse(localStorage.getItem("rxt-question-notes"))).toEqual({ note: "hello" });
  });

  it("the lecture list is read without slide text, and matches a whole-document read", async () => {
    await signInWithEmailAndPassword(auth, "d@d.com", "pw1234");
    const { selectDocuments } = await import("./firestoreSelect.js");
    const { saveLectureToCloud, pullAllDataFromCloud, hasPulledBefore } = await import("./firebaseData");
    const lecture = { id: "lec 1/a%b.c", blockId: "b1", termId: "t1", lectureTitle: "Micro", lectureNumber: 3, score: 0.5, confirmedAt: null, isOn: true, tags: ["x", { y: 1 }], none: [] };
    await saveLectureToCloud(uid, { ...lecture, chunks: [{ markdown: "SLIDE TEXT ".repeat(1000) }] });
    const rows = await selectDocuments(uid, "lectures", ["data"]);
    expect(rows.find((r) => r.id === lecture.id).data).toEqual({ data: lecture });

    localStorage.clear();
    expect(hasPulledBefore(uid)).toBe(false);
    await pullAllDataFromCloud(uid);
    expect(hasPulledBefore(uid)).toBe(true);
    expect(hasPulledBefore("someone-else")).toBe(false);
    const { read } = await import("./stores/lectures.js");
    expect(read(uid).find((l) => l.id === lecture.id)).toEqual(lecture);
  });

  it("the background pull leaves question caches in the cloud", async () => {
    await __test.writeDoc(doc(db, "users", uid, "kv", __test.encodeDocId("rxt-gen-questions-v2:lec1:0")), { q: 1 });
    await __test.writeDoc(doc(db, "users", uid, "kv", __test.encodeDocId("rxt-question-notes")), { note: "kept" });
    localStorage.clear();
    localStorage.setItem("rxt-gen-questions-v2:lec1:0", "old copy");
    const { pullUserKvFromCloud } = await import("./firebaseData");
    await pullUserKvFromCloud(uid);
    expect(localStorage.getItem("rxt-gen-questions-v2:lec1:0")).toBe("old copy");
    expect(JSON.parse(localStorage.getItem("rxt-question-notes"))).toEqual({ note: "kept" });
  });

  it("saveMcqBankEntry then pull restores the question", async () => {
    // The previous test signed in as a different user (kvonly@d.com) —
    // restore auth to the original `uid` before writing to its subtree,
    // or Firestore rules' owner(uid) check denies the write.
    await signInWithEmailAndPassword(auth, "d@d.com", "pw1234");
    const { saveMcqBankEntry, pullMcqBankFromCloud } = await import("./firebaseData");
    await saveMcqBankEntry(uid, "obj1", 0, { stem: "Q?" });
    localStorage.removeItem("rxt-mcq-bank");
    await pullMcqBankFromCloud(uid);
    const bank = JSON.parse(localStorage.getItem("rxt-mcq-bank"));
    expect(bank["obj1_r0"].stem).toBe("Q?");
  });
});
