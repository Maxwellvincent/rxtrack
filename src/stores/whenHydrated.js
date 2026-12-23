/**
 * Resolve once every store has its cloud copy. A cloud store only starts
 * loading when something reads it, so asking `isHydrated` alone can wait
 * forever on one that no open page uses.
 */
export async function whenHydrated(stores, userId, { timeoutMs = 20000, pollMs = 50 } = {}) {
  if (!userId) return;
  for (const store of stores) store.read(userId);
  const deadline = Date.now() + timeoutMs;
  while (stores.some((store) => store.isHydrated && !store.isHydrated(userId))) {
    if (Date.now() > deadline) throw new Error("Your terms could not be loaded. Check your connection and try again.");
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  // A failed load also counts as hydrated, with nothing in it; saving over that would erase the real data.
  if (stores.some((store) => store.readError?.(userId))) throw new Error("Your terms could not be loaded. Refresh and try again.");
}
