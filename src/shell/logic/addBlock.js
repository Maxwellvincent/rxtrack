const clean = (value) => String(value || "").replace(/\s+/g, " ").trim();
const same = (a, b) => clean(a).toLowerCase() === clean(b).toLowerCase();

/**
 * Terms with one more block, in an existing term (`termId`) or a new one
 * (`termName`). A new-term name that already exists uses that term, so typing
 * "Term 3" twice cannot split it in two.
 * Returns the next terms plus the new block's id; the input is not changed.
 */
export function addBlockToTerms(terms, { termId = null, termName = "", blockName }, { idgen = () => crypto.randomUUID(), now = new Date() } = {}) {
  const name = clean(blockName);
  if (!name) throw new Error("Enter a block name.");
  const list = terms || [];
  let term = termId ? list.find((t) => t.id === termId) : list.find((t) => same(t.name, termName));
  if (termId && !term) throw new Error("That term no longer exists. Reopen this and try again.");
  if (!term && !clean(termName)) throw new Error("Enter a term name.");
  if (term && (term.blocks || []).some((b) => same(b.name, name))) throw new Error(`${term.name} already has a block called ${name}.`);

  const block = { id: idgen(), name, type: "standard", status: "upcoming", startDate: null, createdAt: now.toISOString() };
  if (!term) {
    term = { id: idgen(), name: clean(termName), color: "#2563eb", blocks: [block] };
    return { terms: [...list, term], blockId: block.id };
  }
  return { terms: list.map((t) => (t.id === term.id ? { ...t, blocks: [...(t.blocks || []), block] } : t)), blockId: block.id };
}
