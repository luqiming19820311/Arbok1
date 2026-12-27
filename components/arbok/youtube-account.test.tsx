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
    expect(screen.getByRole("button", { name: "保存 B站 Cookie 到钥匙串" })).toBeTruthy();
    for (const [ref, action] of [["登录 YouTube", "login"], ["验证登录", "verify"], ["断开 YouTube", "disconnect"]]) {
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
