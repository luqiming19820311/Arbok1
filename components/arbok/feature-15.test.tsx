import { afterEach, describe, expect, test, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  PINNED_BUCKET,
  UNCATEGORIZED_BUCKET,
  folderBucketKey,
  moveIdStep,
  normalizeExternalSourceUrl,
  orderSubscriptionsByManualKeys,
  updateManualOrderAfterMove,
} from "@/lib/arbok/sidebar-order";
import { ArbokApp, type ArbokInitialData } from "./arbok-app";
import { INITIAL_EPISODES, INITIAL_SUBSCRIPTIONS } from "./mock-data";
import type { Episode, Subscription } from "./types";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function createFixtureData(): ArbokInitialData {
  const subs: Subscription[] = INITIAL_SUBSCRIPTIONS.slice(0, 4).map((s, idx) =>
    idx === 0
      ? {
          ...s,
          sourceUrl: "https://www.youtube.com/@karpathy",
          folderId: null,
        }
      : idx === 1
        ? {
            ...s,
            sourceUrl: "https://space.bilibili.com/946974",
            folderId: "folder-ai",
          }
        : {
            ...s,
            folderId: null,
          }
  );
  const subIdSet = new Set(subs.map((s) => s.id));
  const eps: Episode[] = INITIAL_EPISODES.filter(
    (e) => e.subId && subIdSet.has(e.subId)
  ).map((e) => ({
    ...e,
    isRead: false,
    positionSec: 0,
  }));

  return {
    subscriptions: subs,
    episodes: eps,
    settings: {
      keepOriginalShowNames: true,
      subscriptionFolders: [
        { id: "folder-ai", name: "AI Biuder x" },
        { id: "folder-video", name: "AI Biuder 播客视频" },
      ],
    },
  };
}

async function openContextMenuOn(target: HTMLElement) {
  fireEvent.contextMenu(target, { clientX: 120, clientY: 160 });
  return await screen.findByRole("menu", { name: "侧边栏右键菜单" });
}

describe("sidebar-order pure helpers", () => {
  test("orderSubscriptionsByManualKeys preserves manual order and appends new entries", () => {
    const items = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
    expect(
      orderSubscriptionsByManualKeys(items, ["c", "a", "c"]).map((x) => x.id)
    ).toEqual(["c", "a", "b", "d"]);
    expect(orderSubscriptionsByManualKeys(items, undefined).map((x) => x.id)).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
  });

  test("moveIdStep swaps adjacent entries and respects boundaries without mutating", () => {
    const source = ["a", "b", "c"];
    expect(moveIdStep(source, "b", "up")).toEqual(["b", "a", "c"]);
    expect(moveIdStep(source, "b", "down")).toEqual(["a", "c", "b"]);
    expect(moveIdStep(source, "a", "up")).toEqual(["a", "b", "c"]);
    expect(moveIdStep(source, "c", "down")).toEqual(["a", "b", "c"]);
    expect(moveIdStep(source, "missing", "up")).toEqual(["a", "b", "c"]);
    expect(source).toEqual(["a", "b", "c"]);
  });

  test("updateManualOrderAfterMove strips moved ids and updates target bucket", () => {
    const initial = {
      [UNCATEGORIZED_BUCKET]: ["sub-1", "sub-2"],
      [folderBucketKey("f1")]: ["sub-3"],
      [PINNED_BUCKET]: ["sub-1"],
    };
    const next = updateManualOrderAfterMove(initial, {
      subIds: ["sub-1"],
      targetBucketKey: folderBucketKey("f1"),
    });
    expect(next[UNCATEGORIZED_BUCKET]).toEqual(["sub-2"]);
    expect(next[folderBucketKey("f1")]).toEqual(["sub-3", "sub-1"]);
    expect(next[PINNED_BUCKET]).toBeUndefined();
  });

  test("normalizeExternalSourceUrl accepts real http(s) URLs and rejects placeholders", () => {
    expect(normalizeExternalSourceUrl("  https://youtube.com/@abc  ")).toBe(
      "https://youtube.com/@abc"
    );
    expect(normalizeExternalSourceUrl("https://arbok.local/source/1")).toBeNull();
    expect(normalizeExternalSourceUrl("not-a-url")).toBeNull();
    expect(normalizeExternalSourceUrl(undefined)).toBeNull();
  });
});

describe("Feature 15: Sidebar subscription & folder right-click context menu", () => {
  test("moves channel to an existing folder, auto-expands collapsed folder, shows checkmark, and ungroups", async () => {
    const user = userEvent.setup();
    render(<ArbokApp initialData={createFixtureData()} />);

    // Collapse target folder first to verify moving a channel auto-expands it.
    await user.click(screen.getByRole("button", { name: "收起分类 AI Biuder x" }));
    expect(screen.getByRole("button", { name: "展开分类 AI Biuder x" })).toBeTruthy();

    const karpathyBtn = screen.getByRole("button", { name: "订阅：Andrej Karpathy" });
    let menu = await openContextMenuOn(karpathyBtn);

    expect(within(menu).queryByRole("menuitem", { name: "移出分组" })).toBeNull();
    const moveAiItem = within(menu).getByRole("menuitem", {
      name: "移至「AI Biuder x」",
    });
    expect(moveAiItem.getAttribute("data-checked")).toBeNull();

    await user.click(moveAiItem);

    // Folder expanded automatically and channel button remains accessible.
    expect(screen.getByRole("button", { name: "收起分类 AI Biuder x" })).toBeTruthy();
    const movedBtn = screen.getByRole("button", { name: "订阅：Andrej Karpathy" });

    menu = await openContextMenuOn(movedBtn);
    const checkedItem = within(menu).getByRole("menuitem", {
      name: "移至「AI Biuder x」",
    });
    expect(checkedItem.getAttribute("data-checked")).toBe("true");
    expect(within(checkedItem).getByTestId("menu-item-check")).toBeTruthy();

    const ungroupItem = within(menu).getByRole("menuitem", { name: "移出分组" });
    await user.click(ungroupItem);

    menu = await openContextMenuOn(
      screen.getByRole("button", { name: "订阅：Andrej Karpathy" })
    );
    expect(within(menu).queryByRole("menuitem", { name: "移出分组" })).toBeNull();
    expect(
      within(menu)
        .getByRole("menuitem", { name: "移至「AI Biuder x」" })
        .getAttribute("data-checked")
    ).toBeNull();
  });

  test("creates a new folder and moves channel via 新建分组并移入… with empty guard and cancel", async () => {
    const user = userEvent.setup();
    render(<ArbokApp initialData={createFixtureData()} />);

    let menu = await openContextMenuOn(
      screen.getByRole("button", { name: "订阅：Andrej Karpathy" })
    );
    await user.click(within(menu).getByRole("menuitem", { name: "新建分组并移入…" }));

    expect(screen.getByRole("heading", { name: "新建分组并移入" })).toBeTruthy();
    const confirmBtn = screen.getByRole("button", { name: "创建并移入" });
    expect((confirmBtn as HTMLButtonElement).disabled).toBe(true);

    const input = screen.getByLabelText("新分组名称");
    await user.type(input, "   ");
    expect((confirmBtn as HTMLButtonElement).disabled).toBe(true);

    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("button", { name: /分类 大模型追踪/ })).toBeNull();

    menu = await openContextMenuOn(
      screen.getByRole("button", { name: "订阅：Andrej Karpathy" })
    );
    await user.click(within(menu).getByRole("menuitem", { name: "新建分组并移入…" }));
    await user.type(screen.getByLabelText("新分组名称"), "大模型追踪");
    await user.click(screen.getByRole("button", { name: "创建并移入" }));

    expect(screen.getByRole("button", { name: "收起分类 大模型追踪" })).toBeTruthy();
    menu = await openContextMenuOn(
      screen.getByRole("button", { name: "订阅：Andrej Karpathy" })
    );
    expect(
      within(menu)
        .getByRole("menuitem", { name: "移至「大模型追踪」" })
        .getAttribute("data-checked")
    ).toBe("true");
  });

  test("pins to top without duplicate rows, unpins, and manually reorders siblings", async () => {
    const user = userEvent.setup();
    render(<ArbokApp initialData={createFixtureData()} />);

    const karpathyBtn = screen.getByRole("button", { name: "订阅：Andrej Karpathy" });
    let menu = await openContextMenuOn(karpathyBtn);
    await user.click(within(menu).getByRole("menuitem", { name: "星标置顶到顶部" }));

    const pinnedSection = screen.getByTestId("sidebar-pinned-section");
    expect(within(pinnedSection).getByTestId("sub-pinned-icon-sub-karpathy")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "订阅：Andrej Karpathy" })).toHaveLength(1);

    menu = await openContextMenuOn(
      screen.getByRole("button", { name: "订阅：Andrej Karpathy" })
    );
    await user.click(within(menu).getByRole("menuitem", { name: "取消星标置顶" }));
    expect(screen.queryByTestId("sidebar-pinned-section")).toBeNull();

    // Uncategorized order starts as: karpathy, lex, yc.
    menu = await openContextMenuOn(
      screen.getByRole("button", { name: "订阅：Andrej Karpathy" })
    );
    expect(within(menu).queryByRole("menuitem", { name: "上移" })).toBeNull();
    expect(within(menu).getByRole("menuitem", { name: "下移" })).toBeTruthy();
    fireEvent.keyDown(menu, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("menu", { name: "侧边栏右键菜单" })).toBeNull();
    });

    menu = await openContextMenuOn(
      screen.getByRole("button", { name: "订阅：Lex Fridman 播客" })
    );
    await user.click(within(menu).getByRole("menuitem", { name: "上移" }));

    const allSubLabels = screen
      .getAllByRole("button", { name: /^订阅：/ })
      .map((el) => el.getAttribute("aria-label"));
    const lexIdx = allSubLabels.indexOf("订阅：Lex Fridman 播客");
    const karpathyIdx = allSubLabels.indexOf("订阅：Andrej Karpathy");
    expect(lexIdx).toBeGreaterThan(-1);
    expect(lexIdx).toBeLessThan(karpathyIdx);
  });

  test("supports rename, mute toggle, mark all read, refresh, manage subs, external link, copy URL, and unsubscribe", async () => {
    const user = userEvent.setup();
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: writeTextMock },
      configurable: true,
    });
    const openMock = vi.fn();
    vi.stubGlobal("open", openMock);

    render(<ArbokApp initialData={createFixtureData()} />);

    // Local/placeholder channel without external sourceUrl hides link actions.
    let menu = await openContextMenuOn(
      screen.getByRole("button", { name: "订阅：Lex Fridman 播客" })
    );
    expect(within(menu).queryByRole("menuitem", { name: "在浏览器打开主页" })).toBeNull();
    expect(within(menu).queryByRole("menuitem", { name: "复制源链接" })).toBeNull();
    fireEvent.keyDown(menu, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("menu", { name: "侧边栏右键菜单" })).toBeNull();
    });

    // Real channel with sourceUrl supports external open + copy.
    menu = await openContextMenuOn(
      screen.getByRole("button", { name: "订阅：Andrej Karpathy" })
    );
    await user.click(within(menu).getByRole("menuitem", { name: "在浏览器打开主页" }));
    expect(openMock).toHaveBeenCalledWith(
      "https://www.youtube.com/@karpathy",
      "_blank",
      "noopener,noreferrer"
    );

    menu = await openContextMenuOn(
      screen.getByRole("button", { name: "订阅：Andrej Karpathy" })
    );
    await user.click(within(menu).getByRole("menuitem", { name: "复制源链接" }));
    expect(writeTextMock).toHaveBeenCalledWith("https://www.youtube.com/@karpathy");

    // Rename channel
    menu = await openContextMenuOn(
      screen.getByRole("button", { name: "订阅：Andrej Karpathy" })
    );
    await user.click(within(menu).getByRole("menuitem", { name: "重命名…" }));
    const renameInput = screen.getByLabelText("频道名称");
    await user.clear(renameInput);
    await user.type(renameInput, "Karpathy 精讲");
    await user.click(screen.getByRole("button", { name: "保存" }));
    const renamedBtn = screen.getByRole("button", { name: "订阅：Karpathy 精讲" });

    // Mute and unmute
    menu = await openContextMenuOn(renamedBtn);
    await user.click(within(menu).getByRole("menuitem", { name: "静默（不计未读）" }));
    expect(
      screen
        .getByRole("button", { name: "订阅：Karpathy 精讲" })
        .getAttribute("data-muted")
    ).toBe("true");
    expect(screen.getByTestId("sub-muted-icon-sub-karpathy")).toBeTruthy();

    menu = await openContextMenuOn(
      screen.getByRole("button", { name: "订阅：Karpathy 精讲" })
    );
    await user.click(within(menu).getByRole("menuitem", { name: "恢复未读计数" }));
    expect(screen.queryByTestId("sub-muted-icon-sub-karpathy")).toBeNull();

    // Mark all read on channel
    menu = await openContextMenuOn(
      screen.getByRole("button", { name: "订阅：Karpathy 精讲" })
    );
    await user.click(within(menu).getByRole("menuitem", { name: "全部标为已读" }));
    await user.click(screen.getByRole("button", { name: "订阅：Karpathy 精讲" }));
    await user.click(screen.getByRole("button", { name: "仅显示未读" }));
    expect(screen.getByText("没有匹配的内容")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "仅显示未读" }));

    // Refresh & Manage Subscriptions
    menu = await openContextMenuOn(
      screen.getByRole("button", { name: "订阅：Karpathy 精讲" })
    );
    await user.click(within(menu).getByRole("menuitem", { name: "立即刷新" }));
    await waitFor(() => {
      expect(screen.getByText(/已检查「Karpathy 精讲」最新单集/)).toBeTruthy();
    });

    menu = await openContextMenuOn(
      screen.getByRole("button", { name: "订阅：Karpathy 精讲" })
    );
    await user.click(within(menu).getByRole("menuitem", { name: "批量管理订阅…" }));
    expect(screen.getByRole("heading", { name: "管理订阅" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "关闭管理订阅" }));

    // Unsubscribe
    menu = await openContextMenuOn(
      screen.getByRole("button", { name: "订阅：Karpathy 精讲" })
    );
    await user.click(within(menu).getByRole("menuitem", { name: "取消订阅" }));
    expect(screen.queryByRole("button", { name: "订阅：Karpathy 精讲" })).toBeNull();
  });

  test("folder context menu supports collapse/expand, mark read, rename, reorder, delete, and manage", async () => {
    const user = userEvent.setup();
    render(<ArbokApp initialData={createFixtureData()} />);

    const firstFolderBtn = screen.getByRole("button", {
      name: "收起分类 AI Biuder x",
    });
    let menu = await openContextMenuOn(firstFolderBtn);
    expect(within(menu).queryByRole("menuitem", { name: "上移分组" })).toBeNull();
    expect(within(menu).getByRole("menuitem", { name: "下移分组" })).toBeTruthy();

    await user.click(within(menu).getByRole("menuitem", { name: "折叠分组" }));
    expect(
      screen.getByRole("button", { name: "展开分类 AI Biuder x" })
    ).toBeTruthy();

    menu = await openContextMenuOn(
      screen.getByRole("button", { name: "展开分类 AI Biuder x" })
    );
    await user.click(within(menu).getByRole("menuitem", { name: "展开分组" }));
    expect(
      screen.getByRole("button", { name: "收起分类 AI Biuder x" })
    ).toBeTruthy();

    menu = await openContextMenuOn(
      screen.getByRole("button", { name: "收起分类 AI Biuder x" })
    );
    await user.click(within(menu).getByRole("menuitem", { name: "折叠全部分组" }));
    expect(
      screen.getByRole("button", { name: "展开分类 AI Biuder x" })
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "展开分类 AI Biuder 播客视频" })
    ).toBeTruthy();

    menu = await openContextMenuOn(
      screen.getByRole("button", { name: "展开分类 AI Biuder x" })
    );
    await user.click(within(menu).getByRole("menuitem", { name: "展开全部分组" }));
    expect(
      screen.getByRole("button", { name: "收起分类 AI Biuder x" })
    ).toBeTruthy();

    // Move second folder up
    menu = await openContextMenuOn(
      screen.getByRole("button", { name: "收起分类 AI Biuder 播客视频" })
    );
    await user.click(within(menu).getByRole("menuitem", { name: "上移分组" }));
    const folderButtons = screen
      .getAllByRole("button", { name: /^(收起|展开)分类 / })
      .map((el) => el.getAttribute("aria-label"));
    expect(folderButtons).toEqual([
      "收起分类 AI Biuder 播客视频",
      "收起分类 AI Biuder x",
    ]);

    // Rename folder
    menu = await openContextMenuOn(
      screen.getByRole("button", { name: "收起分类 AI Biuder x" })
    );
    await user.click(within(menu).getByRole("menuitem", { name: "重命名分组…" }));
    const folderRenameInput = screen.getByLabelText("分组名称");
    await user.clear(folderRenameInput);
    await user.type(folderRenameInput, "AI 核心关注");
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(
      screen.getByRole("button", { name: "收起分类 AI 核心关注" })
    ).toBeTruthy();

    // Mark folder all read
    menu = await openContextMenuOn(
      screen.getByRole("button", { name: "收起分类 AI 核心关注" })
    );
    await user.click(within(menu).getByRole("menuitem", { name: "分组全部标为已读" }));
    await user.click(screen.getByRole("button", { name: "订阅：影视飓风" }));
    await user.click(screen.getByRole("button", { name: "仅显示未读" }));
    expect(screen.getByText("没有匹配的内容")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "仅显示未读" }));

    // Delete folder while keeping subscriptions
    menu = await openContextMenuOn(
      screen.getByRole("button", { name: "收起分类 AI 核心关注" })
    );
    await user.click(
      within(menu).getByRole("menuitem", { name: "删除分组（保留订阅）" })
    );
    expect(
      screen.queryByRole("button", { name: "收起分类 AI 核心关注" })
    ).toBeNull();
    expect(screen.getByRole("button", { name: "订阅：影视飓风" })).toBeTruthy();

    // Manage folders entry
    menu = await openContextMenuOn(
      screen.getByRole("button", { name: "收起分类 AI Biuder 播客视频" })
    );
    await user.click(within(menu).getByRole("menuitem", { name: "管理分组…" }));
    expect(screen.getByRole("heading", { name: "管理订阅" })).toBeTruthy();
  });
});
