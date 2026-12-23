import { useCallback } from "react";
import * as store from "../../stores/lectures.js";
import { isRemoved } from "../../lectureProvenance.js";
import { useStoreResource } from "./useStoreResource.js";

/**
 * Lectures marked "not taught this term" are left out unless `includeRemoved`:
 * they must not reach plans, quizzes or readiness, but their row is kept.
 */
export function useLectures(blockId, userId, { includeRemoved = false } = {}) {
  const select = useCallback(
    (lectures) => {
      const rows = lectures || [];
      const inBlock = blockId ? rows.filter((lecture) => lecture?.blockId === blockId) : rows;
      return !includeRemoved && inBlock.some(isRemoved) ? inBlock.filter((lecture) => !isRemoved(lecture)) : inBlock;
    },
    [blockId, includeRemoved]
  );
  const prepareWrite = useCallback((next, current) => {
    const incoming = Array.isArray(next) ? next : [];
    // A caller that never saw the removed rows must not write them away.
    const unseen = (lecture) => (blockId && lecture?.blockId !== blockId) || (!includeRemoved && isRemoved(lecture));
    const kept = (current || []).filter(unseen);
    return kept.length || blockId ? [...kept, ...incoming] : next;
  }, [blockId, includeRemoved]);
  return useStoreResource(store, userId, select, prepareWrite);
}
