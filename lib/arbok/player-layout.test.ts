import { describe, expect, test } from "vitest";
import {
  computePlayerPanelMinPx,
  DEFAULT_PLAYER_STAGE_MIN_PX,
  DEFAULT_WORKBENCH_MIN_PX,
  shouldCancelWorkbenchDrag,
} from "./player-layout";

describe("player-layout constraints", () => {
  test("preserves exact measured single-row minimums when viewport has room", () => {
    const bounds = computePlayerPanelMinPx({
      containerWidth: 1380,
      leftRequiredPx: 790,
      rightRequiredPx: 410,
    });
    expect(bounds).toEqual({ leftMinPx: 790, rightMinPx: 410 });
  });

  test("falls back to safe defaults before DOM measurement", () => {
    const bounds = computePlayerPanelMinPx({
      containerWidth: 0,
      leftRequiredPx: 0,
      rightRequiredPx: 0,
    });
    expect(bounds).toEqual({
      leftMinPx: DEFAULT_PLAYER_STAGE_MIN_PX,
      rightMinPx: DEFAULT_WORKBENCH_MIN_PX,
    });
  });

  test("fits bounds inside narrow viewports without letting total exceed available width", () => {
    const bounds = computePlayerPanelMinPx({
      containerWidth: 1024,
      leftRequiredPx: 800,
      rightRequiredPx: 400,
    });
    expect(bounds.leftMinPx + bounds.rightMinPx).toBeLessThanOrEqual(1024 - 6);
    expect(bounds.rightMinPx).toBe(400);
    expect(bounds.leftMinPx).toBe(618);
  });

  test("blocks drag-to-collapse on right workbench while allowing imperative button collapse", () => {
    expect(shouldCancelWorkbenchDrag([100, 0], "drag", false)).toBe(true);
    expect(shouldCancelWorkbenchDrag([100, 0], "imperative", false)).toBe(false);
    expect(shouldCancelWorkbenchDrag([65, 35], "drag", false)).toBe(false);
    expect(shouldCancelWorkbenchDrag([100, 0], "drag", true)).toBe(false);
  });
});
