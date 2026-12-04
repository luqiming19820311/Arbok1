import type { TranscriptSegment } from "@/components/arbok/types";

export const MICRO_BATCH_LINES = 12;

export function computeBatchPlayheadCost(
  spanStartSec: number,
  spanEndSec: number,
  playheadSec: number
): number {
  if (playheadSec >= spanStartSec && playheadSec <= spanEndSec) {
    return 0;
  }
  if (spanStartSec > playheadSec) {
    return spanStartSec - playheadSec;
  }
  // Behind the playhead incurs a 2x penalty so upcoming lines always arrive first.
  return (playheadSec - spanEndSec) * 2;
}

export function buildPlayheadPriorityChunks(
  allSegments: TranscriptSegment[],
  pendingIndices: number[],
  batchSize: number,
  playheadSec?: number
): number[][] {
  if (pendingIndices.length === 0) return [];
  const rawChunks: number[][] = [];
  for (let i = 0; i < pendingIndices.length; i += batchSize) {
    rawChunks.push(pendingIndices.slice(i, i + batchSize));
  }

  if (typeof playheadSec !== "number" || !Number.isFinite(playheadSec) || playheadSec <= 0) {
    return rawChunks;
  }

  // Split the chunk overlapping or immediately after the playhead into a fast micro-batch.
  const expanded: number[][] = [];
  let microSplitDone = false;

  for (const chunk of rawChunks) {
    const startSec = allSegments[chunk[0]]?.start ?? 0;
    const endSec = allSegments[chunk[chunk.length - 1]]?.end ?? startSec;
    if (
      !microSplitDone &&
      chunk.length > MICRO_BATCH_LINES &&
      playheadSec >= startSec &&
      playheadSec <= endSec + 15
    ) {
      let pivot = chunk.findIndex(
        (segIdx) => (allSegments[segIdx]?.end ?? 0) >= playheadSec
      );
      if (pivot < 0) pivot = 0;
      const before = chunk.slice(0, pivot);
      const micro = chunk.slice(pivot, pivot + MICRO_BATCH_LINES);
      const after = chunk.slice(pivot + MICRO_BATCH_LINES);
      if (micro.length > 0) expanded.push(micro);
      if (after.length > 0) expanded.push(after);
      if (before.length > 0) expanded.push(before);
      microSplitDone = true;
    } else {
      expanded.push(chunk);
    }
  }

  return expanded.sort((a, b) => {
    const aStart = allSegments[a[0]]?.start ?? 0;
    const aEnd = allSegments[a[a.length - 1]]?.end ?? aStart;
    const bStart = allSegments[b[0]]?.start ?? 0;
    const bEnd = allSegments[b[b.length - 1]]?.end ?? bStart;
    return (
      computeBatchPlayheadCost(aStart, aEnd, playheadSec) -
      computeBatchPlayheadCost(bStart, bEnd, playheadSec)
    );
  });
}
