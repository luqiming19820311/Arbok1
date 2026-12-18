export const PINNED_BUCKET = "__pinned__";
export const UNCATEGORIZED_BUCKET = "uncategorized";

export function folderBucketKey(folderId: string): string {
  return `folder:${folderId}`;
}

export function orderSubscriptionsByManualKeys<T extends { id: string }>(
  items: T[],
  manualIds?: string[]
): T[] {
  if (!manualIds || manualIds.length === 0 || items.length <= 1) {
    return [...items];
  }
  const rankMap = new Map<string, number>();
  manualIds.forEach((id, index) => {
    if (!rankMap.has(id)) {
      rankMap.set(id, index);
    }
  });
  return items
    .map((item, origIdx) => ({
      item,
      origIdx,
      rank: rankMap.get(item.id),
    }))
    .sort((a, b) => {
      if (a.rank !== undefined && b.rank !== undefined) {
        return a.rank - b.rank;
      }
      if (a.rank !== undefined) return -1;
      if (b.rank !== undefined) return 1;
      return a.origIdx - b.origIdx;
    })
    .map((entry) => entry.item);
}

export function moveIdStep(
  ids: string[],
  targetId: string,
  direction: "up" | "down"
): string[] {
  const index = ids.indexOf(targetId);
  if (index === -1) return [...ids];
  const swapIndex = direction === "up" ? index - 1 : index + 1;
  if (swapIndex < 0 || swapIndex >= ids.length) return [...ids];
  const next = [...ids];
  [next[index], next[swapIndex]] = [next[swapIndex], next[index]];
  return next;
}

export function updateManualOrderAfterMove(
  orderMap: Record<string, string[]> | undefined,
  params: { subIds: string[]; targetBucketKey: string }
): Record<string, string[]> {
  const idSet = new Set(params.subIds);
  const next: Record<string, string[]> = {};
  if (orderMap) {
    for (const [key, list] of Object.entries(orderMap)) {
      if (!Array.isArray(list)) continue;
      const filtered = list.filter((id) => !idSet.has(id));
      if (filtered.length > 0 || key === params.targetBucketKey) {
        next[key] = filtered;
      }
    }
  }
  if (Array.isArray(next[params.targetBucketKey])) {
    const existing = next[params.targetBucketKey];
    const existingSet = new Set(existing);
    const additions = params.subIds.filter((id) => !existingSet.has(id));
    next[params.targetBucketKey] = [...existing, ...additions];
  }
  return next;
}

export function normalizeExternalSourceUrl(sourceUrl?: string): string | null {
  const trimmed = sourceUrl?.trim() ?? "";
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return null;
  if (/arbok\.local/i.test(trimmed)) return null;
  return trimmed;
}
