import React, { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { beforeEach, expect, it } from "vitest";
import { installDomStorage } from "../../stores/testEnv.js";
import * as lecturesStore from "../../stores/lectures.js";
import { useLectures } from "./useLectures.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => installDomStorage());

it("hides lectures not taught this term, and never writes them away", async () => {
  lecturesStore.write("u1", [{ id: "a", blockId: "b" }, { id: "gone", blockId: "b", confirmation: "removed" }, { id: "x", blockId: "other" }]);
  const seen = {};
  function Probe() {
    const visible = useLectures("b", "u1");
    const all = useLectures("b", "u1", { includeRemoved: true });
    useEffect(() => { Object.assign(seen, { visible, all }); });
    return null;
  }
  await act(async () => { createRoot(document.createElement("div")).render(<Probe />); });
  expect(seen.visible.data.map((l) => l.id)).toEqual(["a"]);
  expect(seen.all.data.map((l) => l.id)).toEqual(["a", "gone"]);
  await act(async () => { seen.visible.mutate([{ id: "a", blockId: "b" }].map((l) => ({ ...l, touched: true }))); });
  expect(lecturesStore.read("u1").map((l) => l.id).sort()).toEqual(["a", "gone", "x"]);
});
