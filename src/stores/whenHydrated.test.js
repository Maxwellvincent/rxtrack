import { expect, it, vi } from "vitest";
import { whenHydrated } from "./whenHydrated.js";

/** Like a cloud store: starts loading on first read. */
function lazyStore({ error = null, never = false } = {}) {
  let ready = false;
  return { read: vi.fn(() => { if (!never) setTimeout(() => { ready = true; }, 5); }), isHydrated: () => ready, readError: () => error };
}

it("starts a store nobody has read yet, then waits for it", async () => {
  const store = lazyStore();
  await whenHydrated([store], "u", { pollMs: 1 });
  expect(store.read).toHaveBeenCalledWith("u");
  expect(store.isHydrated()).toBe(true);
});

it("gives up with a message when a store never loads, and refuses one that failed", async () => {
  await expect(whenHydrated([lazyStore({ never: true })], "u", { timeoutMs: 10, pollMs: 1 })).rejects.toThrow("Check your connection");
  await expect(whenHydrated([lazyStore({ error: new Error("x") })], "u", { pollMs: 1 })).rejects.toThrow("Refresh");
});
