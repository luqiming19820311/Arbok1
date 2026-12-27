import { render, screen, waitFor } from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { expect, test, vi } from "vitest";
import { ArbokApp } from "./arbok-app";

const agent = createAgent();

test("account settings group YouTube with Bilibili and reflect verification and disconnect", async () => {
  const account = vi.fn(async (action: string) => ({
    state: action === "login" ? "pending" : action === "verify" ? "connected" : "off",
    browser: "Chrome",
  }));
  const desktop = window as Window & { arbokDesktop?: unknown };
  const previous = desktop.arbokDesktop;
  desktop.arbokDesktop = { isDesktop: true, youtubeAccount: account };
  try {
    render(<ArbokApp />);
    const open = await agent.act({steps: [
      { ref: "偏好设置", action: "press" },
      { ref: "设置分类", action: "select", args: ["账号鉴权"] },
    ]});
    expect(open.ok, open.error?.message).toBe(true);
    expect(await screen.findByRole("tab", { name: "YouTube" })).toBeTruthy();
    expect((await agent.act({ steps: [{ ref: "视频平台", action: "select", args: ["B 站"] }] })).ok).toBe(true);
    expect(await screen.findByRole("button", { name: "登录 B 站" })).toBeTruthy();
    expect((await agent.act({ steps: [{ ref: "视频平台", action: "select", args: ["YouTube"] }] })).ok).toBe(true);
    for (const [ref, action] of [["使用浏览器登录", "login"], ["验证登录", "verify"], ["断开 YouTube", "disconnect"]]) {
      await screen.findByRole("button", { name: ref });
      const result = await agent.act({ steps: [{ ref, action: "press" }] });
      expect(result.ok, result.error?.message).toBe(true);
      await waitFor(() => expect(account).toHaveBeenCalledWith(action));
    }
    expect(await screen.findByRole("button", { name: "登录 YouTube" })).toBeTruthy();
  } finally {
    desktop.arbokDesktop = previous;
  }
});

test("in-app login previews subscriptions and disconnect clears the preview", async () => {
  const account = vi.fn(async (command: string) => {
    if (command === "channels") return { items: [{ id: "UC1", name: "Test show", url: "https://www.youtube.com/channel/UC1" }] };
    if (command === "native") return { state: "connected", browser: "Arbok" };
    return { state: "off" };
  });
  const desktop = window as Window & { arbokDesktop?: unknown };
  const previous = desktop.arbokDesktop;
  desktop.arbokDesktop = { isDesktop: true, youtubeAccount: account };
  try {
    render(<ArbokApp />);
    await agent.act({ steps: [
      { ref: "偏好设置", action: "press" },
      { ref: "设置分类", action: "select", args: ["账号鉴权"] },
    ] });
    for (const ref of ["登录 YouTube", "导入订阅"]) {
      await screen.findByRole("button", { name: ref });
      expect((await agent.act({ steps: [{ ref, action: "press" }] })).ok).toBe(true);
    }
    expect(await screen.findByRole("checkbox", { name: "Test show" })).toBeTruthy();
    expect((await agent.act({ steps: [{ ref: "断开 YouTube", action: "press" }] })).ok).toBe(true);
    await waitFor(() => expect(screen.queryByText("Test show")).toBeNull());
  } finally { desktop.arbokDesktop = previous; }
});
