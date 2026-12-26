import React, { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { describe, expect, it } from "vitest";
import { installDomStorage } from "../../stores/testEnv.js";
import { useStoreResource } from "./useStoreResource.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

/** A store with the three-function contract, driven by the test. */
function makeStore(initial, extras = {}) {
  let value = initial;
  const listeners = new Set();
  return {
    read: () => value,
    write: (_uid, next) => { value = next; listeners.forEach((l) => l()); return next; },
    subscribe: (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
    set: (next) => { value = next; listeners.forEach((l) => l()); },
    ...extras,
  };
}

async function mount(store, onRender) {
  installDomStorage();
  const root = createRoot(document.createElement("div"));
  function Probe() {
    const res = useStoreResource(store, "u1");
    useEffect(() => { onRender(res); }, [res]);
    return null;
  }
  await act(async () => { root.render(<Probe />); });
  return root;
}

describe("useStoreResource", () => {
  it("reports data, with loading false for a synchronous store", async () => {
    const seen = [];
    await mount(makeStore({ a: 1 }), (r) => seen.push(r));
    expect(seen.at(-1)).toMatchObject({ data: { a: 1 }, loading: false, error: null });
  });

  it("reports loading until a cloud-backed store hydrates", async () => {
    let hydrated = false;
    const store = makeStore({}, { isHydrated: () => hydrated, readError: () => null });

    const seen = [];
    await mount(store, (r) => seen.push({ loading: r.loading, data: r.data }));
    expect(seen[0].loading).toBe(true);

    hydrated = true;
    await act(async () => { store.set({ a: 1 }); });
    expect(seen.at(-1)).toMatchObject({ loading: false, data: { a: 1 } });
  });

  it("re-renders when an empty fallback finishes hydrating", async () => {
    let hydrated = false;
    const store = makeStore({}, { isHydrated: () => hydrated, readError: () => null });
    const seen = [];
    await mount(store, (r) => seen.push({ loading: r.loading, data: r.data }));
    expect(seen.at(-1).loading).toBe(true);

    hydrated = true;
    await act(async () => { store.set({}); });
    expect(seen.at(-1)).toEqual({ loading: false, data: {} });
  });

  it("surfaces a store's read error", async () => {
    const store = makeStore({}, { isHydrated: () => true, readError: () => new Error("permission-denied") });
    const seen = [];
    await mount(store, (r) => seen.push(r));
    expect(seen.at(-1).error?.message).toBe("permission-denied");
  });

  it("treats a snapshot with reordered keys as unchanged", async () => {
    // Firestore does not preserve map key order. The same document reordered is
    // not a change, and treating it as one re-renders every consumer for nothing.
    const store = makeStore({ a: 1, b: 2, c: 3 });
    const seen = [];
    await mount(store, (r) => seen.push(r.data));
    const renders = seen.length;

    await act(async () => { store.set({ c: 3, a: 1, b: 2 }); });

    expect(seen.length).toBe(renders);        // no extra effect run
    expect(seen.at(-1)).toEqual({ a: 1, b: 2, c: 3 });
  });

  it("does re-render when a value actually changes", async () => {
    const store = makeStore({ a: 1 });
    const seen = [];
    await mount(store, (r) => seen.push(r.data));

    await act(async () => { store.set({ a: 2 }); });
    expect(seen.at(-1)).toEqual({ a: 2 });
  });

  it("writes through the store", async () => {
    const store = makeStore({ a: 1 });
    let api;
    await mount(store, (r) => { api = r; });
    await act(async () => { api.mutate({ a: 9 }); });
    expect(store.read()).toEqual({ a: 9 });
  });
});

it('keeps derived store data stable across unrelated component renders',async()=>{
 installDomStorage();const store=makeStore({a:1});const read=store.read;store.read=()=>({...read()});
 const host=document.createElement('div'),root=createRoot(host);const seen=[];
 function Probe({tick}){const result=useStoreResource(store,'u1');seen.push(result.data);return <span>{tick}</span>;}
 await act(async()=>root.render(<Probe tick={1}/>));const first=seen.at(-1);
 await act(async()=>root.render(<Probe tick={2}/>));expect(seen.at(-1)).toBe(first);await act(async()=>root.unmount());
});
it('shares large unchanged snapshots without traversing their content on each render',async()=>{
 installDomStorage();let traversals=0;const data={get nested(){traversals++;return {answers:Array.from({length:100},(_,i)=>i)};}};const store=makeStore(data);let subscriptions=0;const original=store.subscribe;store.subscribe=cb=>{subscriptions++;return original(cb);};
 const host=document.createElement('div'),root=createRoot(host);function Probe({tick}){useStoreResource(store,'speed');return <span>{tick}</span>;}
 await act(async()=>root.render(<><Probe tick={1}/><Probe tick={1}/></>));const initial=traversals;
 await act(async()=>root.render(<><Probe tick={2}/><Probe tick={2}/></>));expect(traversals).toBe(initial);expect(subscriptions).toBe(1);await act(async()=>root.unmount());
});

it("shares reconstructed pools between renders and refreshes on notification and remount",async()=>{
  let reads=0, count=1;
  const store=makeStore(null,{snapshotMarker:()=>null,read:()=>{reads++;return {count};}});
  const seen=[];
  const root=await mount(store,r=>seen.push(r.data.count));
  expect(seen.at(-1)).toBe(1);
  expect(reads).toBeLessThan(5);
  count=2;
  await act(async()=>store.set(null));
  expect(seen.at(-1)).toBe(2);
  await act(async()=>root.unmount());
  count=3;
  const second=await mount(store,r=>seen.push(r.data.count));
  expect(seen.at(-1)).toBe(3);
  await act(async()=>second.unmount());
});

it("groups cloud arrivals while keeping edits immediate", async () => {
  let notify, value = 0;
  const seen = [];
  const store = makeStore(null, {
    snapshotMarker: () => null,
    read: () => value,
    subscribe: cb => { notify = cb; return () => {}; },
  });
  const root = await mount(store, r => seen.push(r.data));
  await act(async () => {
    for (value = 1; value < 10; value++) notify.onCloudSnapshot();
    await new Promise(resolve => setTimeout(resolve, 120));
  });
  expect(seen).toEqual([0, 10]);
  await act(async () => { value = 11; notify.onCloudSnapshot(); value = 12; notify(); });
  expect(seen.at(-1)).toBe(12);
  await act(async () => root.unmount());
});
