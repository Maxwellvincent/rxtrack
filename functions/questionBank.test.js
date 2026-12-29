import { describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const qb = require("./questionBank.js");

// Minimal Firestore + Storage fakes: enough for the handlers' calls.
function fakeDb(initial = {}) {
  const docs = new Map(Object.entries(initial));
  const ref = (path) => ({
    path,
    get: async () => snapshotOf(path),
    set: async (value, options) => write(path, value, options),
  });
  const snapshotOf = (path) => ({ exists: docs.has(path), data: () => docs.get(path), ref: ref(path), id: path.split("/").at(-1) });
  const write = (path, value, options) => {
    const resolved = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, v && v.__increment !== undefined ? (Number(docs.get(path)?.[k]) || 0) + v.__increment : v]));
    docs.set(path, options?.merge ? { ...(docs.get(path) || {}), ...resolved } : resolved);
  };
  return {
    docs,
    doc: ref,
    collection: (path) => ({ get: async () => { const list = [...docs.keys()].filter((key) => key.startsWith(`${path}/`) && key.split("/").length === path.split("/").length + 1).map(snapshotOf); return { forEach: (fn) => list.forEach(fn), docs: list, size: list.length }; } }),
    collectionGroup: (name) => ({ get: async () => { const list = [...docs.keys()].filter((key) => key.split("/").at(-2) === name).map(snapshotOf); return { docs: list, size: list.length }; } }),
    runTransaction: async (fn) => fn({ get: async (r) => snapshotOf(r.path), set: (r, value, options) => write(r.path, value, options) }),
  };
}
function fakeBucket() {
  const files = new Map();
  return { files, file: (path) => ({ save: async (data) => { files.set(path, data); }, download: async () => [Buffer.from(files.get(path))] }) };
}
const allow = () => {};
const input = { lectureId: "lec.1", lectureTitle: "Porphyrias", blockId: "b1", objectives: Array.from({ length: 10 }, (_, i) => ({ id: `o${i}` })), lectureText: "text" };
const ts = () => "TS";
const increment = (n) => ({ __increment: n });

describe("enqueueQuestionBankHandler", () => {
  it("saves the snapshot to Storage and queues the lecture", async () => {
    const db = fakeDb(), bucket = fakeBucket();
    const result = await qb.enqueueQuestionBankHandler({ auth: { uid: "u1" }, data: { input } }, { db, bucket, assertAllowed: allow, now: Date.parse("2026-12-17T10:00:00Z") });
    expect(result).toEqual({ status: "queued", ready: 0, target: 30 });
    expect(bucket.files.has("question-bank-jobs/u1/lec%2E1.json")).toBe(true);
    expect(db.docs.get("users/u1/questionBankJobs/lec%2E1")).toEqual(expect.objectContaining({ status: "queued", target: 30, lectureTitle: "Porphyrias" }));
  });

  it("marks a test run as single-run so it never re-queues itself", async () => {
    const db = fakeDb();
    await qb.enqueueQuestionBankHandler({ auth: { uid: "u1" }, data: { input, singleRun: true } }, { db, bucket: fakeBucket(), assertAllowed: allow, now: Date.parse("2026-12-17T10:00:00Z") });
    expect(db.docs.get("users/u1/questionBankJobs/lec%2E1").singleRun).toBe(true);
    await qb.enqueueQuestionBankHandler({ auth: { uid: "u1" }, data: { input } }, { db, bucket: fakeBucket(), assertAllowed: allow, now: Date.parse("2026-12-17T11:00:00Z") });
    expect(db.docs.get("users/u1/questionBankJobs/lec%2E1").singleRun).toBe(false);
  });

  it("does not queue a full bank or a lecture already running", async () => {
    const now = Date.parse("2026-12-17T10:00:00Z");
    const db = fakeDb({
      "users/u1/questionBankJobs/lec%2E1": { status: "ready", ready: 30, target: 30 },
    });
    await expect(qb.enqueueQuestionBankHandler({ auth: { uid: "u1" }, data: { input } }, { db, bucket: fakeBucket(), assertAllowed: allow, now })).resolves.toMatchObject({ status: "ready" });
    db.docs.set("users/u1/questionBankJobs/lec%2E1", { status: "running", startedAtMs: now - 60_000, ready: 5 });
    await expect(qb.enqueueQuestionBankHandler({ auth: { uid: "u1" }, data: { input } }, { db, bucket: fakeBucket(), assertAllowed: allow, now })).resolves.toMatchObject({ status: "running" });
  });

  it("rejects a lecture without text or objectives", async () => {
    const deps = { db: fakeDb(), bucket: fakeBucket(), assertAllowed: allow };
    await expect(qb.enqueueQuestionBankHandler({ auth: { uid: "u1" }, data: { input: { ...input, lectureText: "" } } }, deps)).rejects.toThrow(/no text/);
    await expect(qb.enqueueQuestionBankHandler({ auth: { uid: "u1" }, data: { input: { ...input, objectives: [] } } }, deps)).rejects.toThrow(/objectives/);
  });
});

describe("processQuestionBankJobHandler", () => {
  const setup = (job, spend) => {
    const db = fakeDb({ "users/u1/questionBankJobs/lec1": job, ...(spend ? { "questionBankSpend/2026-12-17": spend } : {}) });
    const bucket = fakeBucket();
    bucket.files.set("question-bank-jobs/u1/lec1.json", JSON.stringify(input));
    return { db, bucket, ref: db.doc("users/u1/questionBankJobs/lec1") };
  };
  const now = () => Date.parse("2026-12-17T10:00:00Z");

  it("ignores writes that are not a new queued token", async () => {
    const { db, bucket, ref } = setup({ status: "running" });
    const deps = { db, bucket, dailyCapUsd: 3, now, serverTimestamp: ts, increment, providers: {} };
    await expect(qb.processQuestionBankJobHandler({ uid: "u1", before: null, after: { status: "running" }, ref }, deps)).resolves.toEqual({ skipped: "not-queued" });
    await expect(qb.processQuestionBankJobHandler({ uid: "u1", before: { status: "queued", runToken: "t" }, after: { status: "queued", runToken: "t" }, ref }, deps)).resolves.toEqual({ skipped: "same-token" });
  });

  it("does not run once the day's spending cap is used", async () => {
    const job = { status: "queued", runToken: "t1", inputPath: "question-bank-jobs/u1/lec1.json", target: 30 };
    const { db, bucket, ref } = setup(job, { usd: 3.2 });
    const result = await qb.processQuestionBankJobHandler({ uid: "u1", before: null, after: job, ref }, { db, bucket, dailyCapUsd: 3, now, serverTimestamp: ts, increment, providers: {} });
    expect(result).toEqual({ status: "capped" });
    expect(db.docs.get("users/u1/questionBankJobs/lec1").status).toBe("capped");
  });

  it("marks a job failed when its input cannot be read, without throwing", async () => {
    const job = { status: "queued", runToken: "t1", inputPath: "question-bank-jobs/u1/missing.json", target: 30 };
    const { db, bucket, ref } = setup(job);
    const result = await qb.processQuestionBankJobHandler({ uid: "u1", before: null, after: job, ref }, { db, bucket, dailyCapUsd: 3, now, serverTimestamp: ts, increment, providers: {}, logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } });
    expect(result).toEqual({ status: "failed" });
    expect(db.docs.get("users/u1/questionBankJobs/lec1")).toEqual(expect.objectContaining({ status: "failed" }));
  });

  it("runs the real engine, records spend, and re-queues only while making progress", async () => {
    const job = { status: "queued", runToken: "t1", inputPath: "question-bank-jobs/u1/lec1.json", target: 30 };
    const { db, bucket, ref } = setup(job);
    bucket.files.set("question-bank-jobs/u1/lec1.json", JSON.stringify({ ...input, lectureId: "lec1", objectives: [{ id: "o1", code: "o1", objective: "Describe heme synthesis" }], lectureText: "Heme synthesis begins in mitochondria with ALA synthase. ".repeat(40) }));
    // A provider whose drafts are unusable: the engine runs, rejects, and stops.
    const provider = { name: "p", provider: "ollama-cloud", model: "gemma4:31b", complete: vi.fn(async () => ({ text: '{"questions":[]}', inputTokens: 1000, outputTokens: 100 })) };
    const logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const result = await qb.processQuestionBankJobHandler({ uid: "u1", before: null, after: job, ref }, { db, bucket, dailyCapUsd: 3, now: () => Date.now(), serverTimestamp: ts, increment, providers: { writer: [provider], reviewer: [provider] }, logger });
    expect(provider.complete).toHaveBeenCalled();
    expect(result).toEqual(expect.objectContaining({ status: "short", added: 0, requeue: false }));
    const saved = db.docs.get("users/u1/questionBankJobs/lec1");
    expect(saved).toEqual(expect.objectContaining({ status: "short", ready: 0, target: 30, runsToday: 1 }));
    const spendDay = new Date().toISOString().slice(0, 10);
    expect(db.docs.get(`questionBankSpend/${spendDay}`).usd).toBeGreaterThan(0);
  });
});

describe("dailyQuestionBankTopUpHandler", () => {
  it("re-queues short, failed and stuck jobs, and leaves full or active ones", async () => {
    const now = Date.parse("2026-12-17T10:00:00Z");
    const db = fakeDb({
      "users/u1/questionBankJobs/a": { status: "short", ready: 5, target: 30, singleRun: true },
      "users/u1/questionBankJobs/b": { status: "failed", ready: 0, target: 30 },
      "users/u1/questionBankJobs/c": { status: "ready", ready: 30, target: 30 },
      "users/u1/questionBankJobs/d": { status: "running", startedAtMs: now - 60 * 60_000, ready: 2, target: 30 },
      "users/u1/questionBankJobs/e": { status: "running", startedAtMs: now - 60_000, ready: 2, target: 30 },
    });
    const result = await qb.dailyQuestionBankTopUpHandler({ db, now, logger: { info: vi.fn() } });
    expect(result).toEqual({ queued: 3 });
    expect(["a", "b", "c", "d", "e"].map((id) => db.docs.get(`users/u1/questionBankJobs/${id}`).status)).toEqual(["queued", "queued", "ready", "queued", "running"]);
    expect(db.docs.get("users/u1/questionBankJobs/a").singleRun).toBe(false);
  });
});

it("discovers only linked lectures for the configured account and queues the missing order", async () => {
  const db = fakeDb({
    "users/u1/lectures/a": { blockId:"b", data:{ id:"a" }, chunks:[{markdown:"lecture body"}] },
    "users/u1/lectures/b": { blockId:"b", data:{ id:"b" }, chunks:[{markdown:"other"}] },
    "users/u1/objectives/b": { data:[{id:"one",linkedLecId:"a",objective:"Explain the mechanism of the target process"}] },
    "users/u1/questionBankJobs/a": { lectureId:"a",status:"ready",ready:20,target:20,secondOrder:20,thirdOrder:0 }
  });
  const collection = db.collection;
  db.collection = path => ({...collection(path),select:()=>collection(path)});
  const bucket = fakeBucket();
  const result = await qb.dailyQuestionBankTopUpHandler({db,bucket,uid:"u1",assertAllowed:allow,logger:console});
  expect(result.queued).toBe(1);
  expect(db.docs.get("users/u1/questionBankJobs/a")).toMatchObject({status:"queued",reserveOnly:true,target:20});
  expect(bucket.files.size).toBe(1);
});

it("reissues only stale tokens up to worker capacity without touching progress or exceeding the daily budget", async () => {
  const now = Date.parse("2026-12-17T10:00:00Z");
  const root = "users/u1/questionBankJobs/";
  const job = { status:"queued", reserveOnly:true, runToken:"old", queuedAtMs:now - 600000 };
  const db = fakeDb({
    [root+"a"]: job, [root+"b"]: {...job,status:"pending"}, [root+"c"]: {...job,status:"ready"},
    [root+"d"]: {...job,status:"running",startedAtMs:now}, [root+"e"]: {...job,queuedAtMs:now}
  });
  const deps = {db,uid:"u1",assertAllowed:allow,now,dailyCapUsd:10};
  expect(await qb.resumeReserveJobs(deps)).toBe(1);
  expect(db.docs.get(root+"a").runToken).not.toBe("old");
  expect(db.docs.get(root+"b").status).toBe("pending");
  expect(await qb.resumeReserveJobs(deps)).toBe(0);
  db.docs.set("questionBankSpend/2026-12-17",{usd:10});
  expect(await qb.resumeReserveJobs({...deps,now:now+600000})).toBe(0);
});

it("hands off only the configured account once without starting a cloud provider", async () => {
  const path="users/u1/questionBankJobs/lec";
  const after={status:"queued", runToken:"same"};
  const db=fakeDb({[path]:after});
  const event={uid:"u1",ref:db.doc(path),after};
  for(let i=0;i<2;i++) await qb.processQuestionBankJobHandler(event,{db,codexUid:"u1"});
  expect(db.docs.size).toBe(1);
  expect(db.docs.get(path)).toEqual({...after,status:"codex-pending",reserveOnly:true,target:20});
});

it("queues a future lecture again when one integration is hidden by surplus applications",async()=>{
  const path="users/u1/questionBankJobs/lec%2E1";
  const db=fakeDb({[path]:{status:"ready",ready:31,target:30,secondOrder:30,thirdOrder:1}});
  const result=await qb.enqueueQuestionBankHandler({auth:{uid:"u1"},data:{input}},{db,bucket:fakeBucket(),assertAllowed:allow});
  expect(result.status).toBe("queued");
  expect(db.docs.get(path).interactiveUpload).toBe(true);
});
