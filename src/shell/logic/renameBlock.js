/** Terms with one block renamed; the block keeps its id and all its data. */
export function renameBlockInTerms(terms = [], blockId, name) {
  const next = String(name || "").replace(/\s+/g, " ").trim();
  if (!next) throw new Error("Enter a block name.");
  if (next.length > 60) throw new Error("Keep the block name under 60 characters.");
  let found = false;
  const out = terms.map(term => ({ ...term, blocks: (term.blocks || []).map(block => {
    if (block.id !== blockId) return block;
    found = true;
    return { ...block, name: next };
  }) }));
  if (!found) throw new Error("That block is no longer in your term list.");
  return out;
}
