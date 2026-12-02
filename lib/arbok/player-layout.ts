export const DEFAULT_PLAYER_STAGE_MIN_PX = 760;
export const DEFAULT_WORKBENCH_MIN_PX = 388;
export const RESIZABLE_HANDLE_WIDTH_PX = 6;

export interface PlayerPanelMinPxInput {
  containerWidth: number;
  leftRequiredPx: number;
  rightRequiredPx: number;
  handleWidthPx?: number;
}

export interface PlayerPanelMinPxResult {
  leftMinPx: number;
  rightMinPx: number;
}

export function computePlayerPanelMinPx({
  containerWidth,
  leftRequiredPx,
  rightRequiredPx,
  handleWidthPx = RESIZABLE_HANDLE_WIDTH_PX,
}: PlayerPanelMinPxInput): PlayerPanelMinPxResult {
  const safeLeft = Math.max(
    320,
    Math.ceil(leftRequiredPx > 0 ? leftRequiredPx : DEFAULT_PLAYER_STAGE_MIN_PX)
  );
  const safeRight = Math.max(
    280,
    Math.ceil(rightRequiredPx > 0 ? rightRequiredPx : DEFAULT_WORKBENCH_MIN_PX)
  );

  if (!Number.isFinite(containerWidth) || containerWidth <= 0) {
    return { leftMinPx: safeLeft, rightMinPx: safeRight };
  }

  const available = Math.max(0, Math.floor(containerWidth - handleWidthPx));
  if (available <= 0) {
    return { leftMinPx: safeLeft, rightMinPx: safeRight };
  }

  if (safeLeft + safeRight <= available) {
    return { leftMinPx: safeLeft, rightMinPx: safeRight };
  }

  // When the viewport itself is narrower than the sum of both ideal single-row widths,
  // prioritize keeping the right header tabs horizontal without exceeding container bounds.
  const rightMinPx = Math.min(
    safeRight,
    Math.max(240, Math.floor(available * 0.48))
  );
  const leftMinPx = Math.max(240, available - rightMinPx);
  return { leftMinPx, rightMinPx };
}

export function shouldCancelWorkbenchDrag(
  layout: number[],
  reason: string | undefined,
  wasCollapsed: boolean
): boolean {
  if (reason !== "drag" || wasCollapsed) return false;
  const rightSize = layout[1];
  return typeof rightSize === "number" && rightSize <= 0.5;
}
