"use client";

import { Button } from "@ui-sdk/react/button";
import { PlayIcon } from "lucide-react";
import { useEffect, useState } from "react";

type Action = "status" | "login" | "verify" | "disconnect";
type Account = {
  state: "off" | "pending" | "connected";
  browser?: string;
  error?: string;
};

function desktopAction() {
  const desktop = (window as Window & {
    arbokDesktop?: { youtubeAccount?: (action: Action) => Promise<Account> };
  }).arbokDesktop;
  return desktop?.youtubeAccount;
}

export function YoutubeAccount() {
  const [account, setAccount] = useState<Account>({ state: "off" });
  const [busy, setBusy] = useState(false);
  const { state, browser, error } = account;
  const connected = state === "connected";
  const pending = state === "pending";

  useEffect(() => {
    let active = true;
    const action = desktopAction();
    if (action) {
      action("status").then(value => {
        if (active) setAccount(value);
      }).catch(() => {});
    }
    return () => { active = false; };
  }, []);

  async function run(command: Action) {
    const action = desktopAction();
    if (!action) {
      setAccount({ state: "off", error: "请在 Arbok 桌面版中登录 YouTube。" });
      return;
    }
    setBusy(true);
    try {
      setAccount(await action(command));
    } catch {
      setAccount({ ...account, error: "无法连接桌面服务，请重试。" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex flex-wrap items-center gap-4 rounded-lg border border-[var(--ui-border)] bg-[var(--arbok-surface)] p-4">
      <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-[#ef1010] text-white">
        <PlayIcon aria-hidden="true" className="size-5" fill="currentColor" />
      </div>
      <div className="min-w-48 flex-1">
        <div className="flex flex-wrap items-center gap-3">
          <h3 className="text-sm font-semibold">YouTube 账号</h3>
          <span aria-live="polite" className={connected ? "text-xs text-green-600" : "text-xs text-[var(--ui-muted-foreground)]"}>
            {connected ? `已连接 · ${browser}` : pending ? "待验证" : "未登录"}
          </span>
        </div>
        <p className="mt-1 text-xs leading-relaxed text-[var(--ui-muted-foreground)]">
          {connected
            ? "本次运行期间，手动拉取字幕和转写音频可使用该浏览器的登录状态。断开连接不会退出浏览器账号。"
            : pending
              ? `请在 ${browser} 的默认资料中登录 YouTube，再返回验证。yt-dlp 将在本机读取浏览器 Cookie 库，检查「稍后观看」是否可访问。`
              : "在浏览器中登录并授权后，可在 YouTube 要求验证时拉取官方字幕或下载转写音频。"}
        </p>
        {error && <p aria-live="polite" className="mt-1 text-xs text-[var(--status-warn-fg)]">{error}</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        {!connected && (
          <Button data-variant="solid" disabled={busy} onClick={() => run(pending ? "verify" : "login")}
            pendingAnnouncement={pending ? "正在验证 YouTube 登录" : "正在打开浏览器"}>
            {pending ? "验证登录" : "登录 YouTube"}
          </Button>
        )}
        {state !== "off" && (
          <Button disabled={busy} onClick={() => run("disconnect")}>
            {connected ? "断开 YouTube" : "取消登录"}
          </Button>
        )}
      </div>
    </section>
  );
}
