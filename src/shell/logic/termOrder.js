/** The number in "Term 3", or null for a name like "Comprehensive". */
const termNumber = (term) => { const m = String(term?.name || "").match(/\bterm\s*(\d+)\b/i); return m ? Number(m[1]) : null; };

/**
 * Terms in side-menu order. Until the learner drags one, that is by number with
 * the unnumbered ones last. After that it is their order (`position`), and a
 * term added later goes in after the terms with a lower number.
 */
export function orderTerms(terms) {
  const list = Array.isArray(terms) ? terms : [];
  const byNumber = list.filter((t) => t.position == null && termNumber(t) != null).sort((a, b) => termNumber(a) - termNumber(b));
  const unnumbered = list.filter((t) => t.position == null && termNumber(t) == null);
  const placed = list.filter((t) => t.position != null).sort((a, b) => a.position - b.position);
  if (!placed.length) return [...byNumber, ...unnumbered];
  for (const term of byNumber) {
    const before = placed.findLastIndex((t) => termNumber(t) != null && termNumber(t) < termNumber(term));
    placed.splice(before < 0 ? placed.length : before + 1, 0, term);
  }
  return [...placed, ...unnumbered];
}

/** `list` with the item at `from` moved to where the item at `to` was. */
function move(list, from, to) {
  const next = [...list];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/** Terms with one dropped onto another's place. Returns the same array when nothing moves. */
export function moveTerm(terms, fromId, toId) {
  const ordered = orderTerms(terms);
  const from = ordered.findIndex((t) => t.id === fromId), to = ordered.findIndex((t) => t.id === toId);
  if (from < 0 || to < 0 || from === to) return terms;
  return move(ordered, from, to).map((t, position) => ({ ...t, position }));
}

/**
 * Terms with one block dropped onto another's place in the same term. Sub-blocks
 * stay in their group: they move only among themselves, and another block
 * dropped on one passes the whole group. A block never changes term here,
 * because its lectures are filed under the term too.
 */
export function moveBlock(terms, fromId, toId) {
  const term = (terms || []).find((t) => (t.blocks || []).some((b) => b.id === fromId));
  const blocks = term?.blocks || [];
  const from = blocks.findIndex((b) => b.id === fromId);
  let to = blocks.findIndex((b) => b.id === toId);
  if (from < 0 || to < 0 || from === to) return terms;
  const group = blocks[to].groupTitle || null;
  if ((blocks[from].groupTitle || null) !== group) {
    if (blocks[from].groupTitle) return terms;
    const inGroup = (b) => b.groupTitle === group;
    to = to > from ? blocks.findLastIndex(inGroup) : blocks.findIndex(inGroup);
  }
  return terms.map((t) => (t.id === term.id ? { ...t, blocks: move(blocks, from, to) } : t));
}
