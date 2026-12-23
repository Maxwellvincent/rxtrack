import { describe, expect, it, vi } from "vitest";
import { decodeValue, selectDocuments } from "./firestoreSelect.js";
import { withLocalChanges } from "./firebaseData.js";

describe("selectDocuments", () => {
  const reply = (rows, ok = true) => vi.fn(async () => ({ ok, status: ok ? 200 : 403, json: async () => rows }));
  const getToken = async () => "tok";

  it("asks only for the named fields and decodes ids and values", async () => {
    const fetchImpl = reply([{ document: { name: "projects/p/databases/(default)/documents/users/u/lectures/a%2Fb", fields: { data: { mapValue: { fields: { n: { integerValue: "3" }, t: { nullValue: null } } } } } } }, { readTime: "x" }]);
    expect(await selectDocuments("u", "lectures", ["data"], { fetchImpl, getToken })).toEqual([{ id: "a/b", data: { data: { n: 3, t: null } } }]);
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body).structuredQuery.select.fields).toEqual([{ fieldPath: "data" }]);
  });

  it("throws when refused or cut off, so the caller can fall back", async () => {
    await expect(selectDocuments("u", "lectures", [], { fetchImpl: reply([], false), getToken })).rejects.toThrow("403");
    await expect(selectDocuments("u", "lectures", [], { fetchImpl: reply([{ error: { code: 4 } }]), getToken })).rejects.toThrow("interrupted");
  });

  it("decodes nested and empty values", () => {
    expect(decodeValue({ arrayValue: {} })).toEqual([]);
    expect(decodeValue({ arrayValue: { values: [{ stringValue: "" }, { booleanValue: false }, { mapValue: {} }] } })).toEqual(["", false, {}]);
  });
});

it("a pull keeps what was added, edited or deleted here while it downloaded", () => {
  const before = [{ id: "same", v: 1 }, { id: "edited", v: 1 }, { id: "deletedHere" }, { id: "deletedElsewhere" }];
  const current = [{ id: "same", v: 1 }, { id: "edited", v: 2 }, { id: "deletedElsewhere" }, { id: "uploaded" }];
  const cloud = [{ id: "same", v: 9 }, { id: "edited", v: 1 }, { id: "deletedHere" }, { id: "fromPhone" }];
  expect(withLocalChanges(cloud, before, current)).toEqual([{ id: "same", v: 9 }, { id: "edited", v: 2 }, { id: "fromPhone" }, { id: "uploaded" }]);
});
