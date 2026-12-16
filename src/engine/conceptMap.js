/**
 * One-screen concept map for a lecture, built only from data already saved:
 * the concept bar (status per objective) and the stored, reviewed connection
 * map (objectiveConnectionMap). No AI at view time.
 *
 * Nodes are the lecture's objectives, coloured by concept status. Two
 * objectives are linked when their reviewed connections are taught on the
 * same source page(s); each node keeps at most MAX_LINKS_PER_NODE of its
 * strongest links so the picture stays readable.
 */
export const MAX_LINKS_PER_NODE = 3;

/** Even ring layout inside a width × height box (single node sits in the middle). */
export function ringLayout(count, { width = 360, height = 360, margin = 34 } = {}) {
  const cx = width / 2, cy = height / 2;
  if (count <= 0) return [];
  if (count === 1) return [{ x: cx, y: cy }];
  const radius = Math.max(10, Math.min(width, height) / 2 - margin);
  return Array.from({ length: count }, (_, index) => {
    const angle = -Math.PI / 2 + (2 * Math.PI * index) / count;
    return { x: Math.round((cx + radius * Math.cos(angle)) * 10) / 10, y: Math.round((cy + radius * Math.sin(angle)) * 10) / 10 };
  });
}

/**
 * concepts: lectureConceptBar(...).concepts ({ id, code, text, status }).
 * map: objectiveConnectionMap(...) groups ({ objective, connections, mapped }).
 */
export function conceptMapModel({ concepts = [], map = [], width = 360, height = 360 } = {}) {
  const groups = new Map((map || []).map((group) => [String(group.objective?.id), group]));
  const positions = ringLayout(concepts.length, { width, height });
  const nodes = concepts.map((concept, index) => {
    const connections = groups.get(String(concept.id))?.connections || [];
    const byId = new Map(connections.map((row) => [row.id, row]));
    return {
      ...concept,
      index: index + 1,
      ...positions[index],
      pages: [...new Set(connections.map((row) => Number(row.page)).filter(Number.isFinite))].sort((a, b) => a - b),
      connections: connections.map((row) => ({
        id: row.id,
        label: row.label,
        state: row.practiceState || null,
        page: row.page ?? null,
        buildsOn: (row.learning?.prerequisiteIds || []).map((id) => byId.get(id)?.label).filter(Boolean),
      })),
    };
  });
  const candidates = [];
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const shared = nodes[i].pages.filter((page) => nodes[j].pages.includes(page));
      if (shared.length) candidates.push({ from: nodes[i].id, to: nodes[j].id, pages: shared });
    }
  }
  candidates.sort((a, b) => b.pages.length - a.pages.length);
  const kept = new Map();
  const edges = [];
  for (const edge of candidates) {
    const a = kept.get(edge.from) || 0, b = kept.get(edge.to) || 0;
    if (a >= MAX_LINKS_PER_NODE || b >= MAX_LINKS_PER_NODE) continue;
    kept.set(edge.from, a + 1); kept.set(edge.to, b + 1);
    edges.push(edge);
  }
  return { mapped: nodes.some((node) => node.connections.length), nodes, edges };
}

/**
 * Fallback when no map is stored: the concept list grouped by Lecture
 * Companion unit (units carry objectiveIds), else by objective code prefix,
 * else one group.
 */
export function conceptGroups(concepts = [], units = []) {
  const usable = (units || []).filter((unit) => unit?.objectiveIds?.length);
  if (usable.length) {
    const placed = new Set();
    const groups = usable.map((unit) => {
      const items = concepts.filter((concept) => !placed.has(concept.id) && unit.objectiveIds.map(String).includes(String(concept.id)));
      items.forEach((concept) => placed.add(concept.id));
      return { title: unit.title || "Unit", concepts: items };
    }).filter((group) => group.concepts.length);
    const rest = concepts.filter((concept) => !placed.has(concept.id));
    return rest.length ? [...groups, { title: "Other objectives", concepts: rest }] : groups;
  }
  const prefix = (code) => {
    const text = String(code || "");
    const cut = text.lastIndexOf(".");
    return cut > 0 ? text.slice(0, cut) : "";
  };
  const prefixes = [...new Set(concepts.map((concept) => prefix(concept.code)))];
  if (prefixes.length > 1 && prefixes.every(Boolean)) {
    return prefixes.map((key) => ({ title: key, concepts: concepts.filter((concept) => prefix(concept.code) === key) }));
  }
  return concepts.length ? [{ title: "Main concepts", concepts }] : [];
}
