"use client";

import { Button } from "@ui-sdk/react/button";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { DownloadIcon, PlayIcon, TvMinimalPlayIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AccountChannels, ChannelImport, type Channel, type ChannelActions, type VideoPlatform } from "./account-channels";

type Action = "status" | "native" | "login" | "verify" | "disconnect";
type Account = { state: "off" | "pending" | "connected"; browser?: string; error?: string };
type DesktopAction = {
  (action: Action): Promise<Account>;
  (action: "channels" | "followings"): Promise<{ items?: Channel[]; error?: string }>;
};

function desktopAction() {
  return (window as Window & { arbokDesktop?: { youtubeAccount?: DesktopAction } }).arbokDesktop?.youtubeAccount;
}

function PlatformIcon({ youtube, small = false }: { youtube: boolean; small?: boolean }) {
  return (
    <span aria-hidden="true" className={`grid shrink-0 place-items-center text-white ${small ? "size-5 rounded-md" : "size-10 rounded-lg"} ${youtube ? "bg-[#ed1010]" : "bg-[#0089b6]"}`}>
      {youtube ? <PlayIcon className={small ? "size-3" : "size-5"} fill="currentColor" /> :
        <TvMinimalPlayIcon className={small ? "size-4" : "size-6"} />}
    </span>
  );
}

export function PlatformAccounts({ actions, initial, bili, children }: {
  actions: ChannelActions; initial: VideoPlatform;
  bili: { connected: boolean; qr?: { qrSvg: string; message: string } | null; login: () => Promise<void>; logout: () => void };
  children: ReactNode;
}) {
  const [platform, setPlatform] = useState(initial);
  const [account, setAccount] = useState<Account>({ state: "off" });
  const interacted = useRef(false);
  const [busy, setBusy] = useState(false);
  const [items, setItems] = useState<Channel[]>();
  const [error, setError] = useState("");
  const youtube = platform === "youtube";
  const pending = youtube && account.state === "pending";
  const connected = youtube ? account.state === "connected" : bili.connected;
  const browserOnly = youtube && connected && account.browser !== "Arbok";
  const label = youtube ? "YouTube" : "B 站";

  useEffect(() => {
    let active = true;
    const action = desktopAction();
    if (action) action("status").then(value => {
      if (active && !interacted.current) setAccount(value);
    }).catch(() => {});
    return () => { active = false; };
  }, []);

  async function run(command: Action | "import") {
    const action = desktopAction();
    if (!action) return setError("请在 Arbok 桌面版中使用账号功能。");
    interacted.current = true;
    setBusy(true);
    setError("");
    setItems(undefined);
    try {
      if (command === "import") {
        const result = await action(youtube ? "channels" : "followings");
        setItems(result.items);
        setError(result.error || "");
      } else {
        setAccount(await action(command));
      }
    } catch {
      setError("无法连接桌面服务，请重试。");
    } finally { setBusy(false); }
  }

  const hint = youtube
    ? pending ? `请在 ${account.browser} 的默认资料中登录后返回验证。验证时将读取该浏览器 Cookie 库并检查「稍后观看」。`
      : browserOnly ? `本次运行使用 ${account.browser} 的登录状态拉取字幕和转写音频。导入订阅请先断开并使用应用内登录。`
      : connected ? "可以导入订阅。手动拉取字幕或转写时会复用登录状态，断开后清除本机应用内会话。"
      : "登录后可导入订阅、拉取字幕和转写音频。登录状态保存在本机独立会话中。若 Google 限制应用内登录，可使用浏览器登录。"
    : connected ? "可导入关注的 UP 主，使用账号可访问的画质与官方 AI 字幕。"
      : bili.qr?.message || "使用哔哩哔哩 App 扫码，登录后可导入关注的 UP 主并拉取官方 AI 字幕。";

  return (
    <Tabs value={platform} onValueChange={value => {
      if (busy || (value !== "youtube" && value !== "bilibili")) return;
      setPlatform(value); setItems(undefined); setError("");
    }} className="flex flex-col gap-4">
      <TabsList aria-label="视频平台" className="flex flex-wrap gap-1 rounded-xl border border-[var(--ui-border)] bg-[var(--arbok-surface)] p-2">
        {(["youtube", "bilibili"] as const).map(key => (
          <TabsTab key={key} value={key} className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm data-selected:bg-[var(--arbok-canvas)] data-selected:font-semibold">
            <PlatformIcon youtube={key === "youtube"} small />
            {key === "youtube" ? "YouTube" : "B 站"}
            {(key === "youtube" ? account.state === "connected" : bili.connected) &&
              <span aria-hidden="true" className="size-2 rounded-full bg-emerald-500" />}
          </TabsTab>
        ))}
      </TabsList>
      {(["youtube", "bilibili"] as const).map(key => (
        <TabsPanel value={key} key={key}>
          {platform === key && <div className="flex flex-col gap-4">
            <section className="flex flex-wrap items-center gap-4 rounded-xl border border-[var(--ui-border)] bg-[var(--arbok-surface)] p-5">
              <PlatformIcon youtube={youtube} />
              <div className="min-w-52 flex-1">
                <div className="flex flex-wrap items-center gap-3">
                  <h3 className="text-base font-semibold">{label} 账号</h3>
                  <span aria-live="polite" className="inline-flex items-center gap-1.5 text-xs">
                    <span className={`size-2 rounded-full ${connected ? "bg-emerald-500" : "bg-zinc-400"}`} />
                    {connected ? "已连接" : pending || (!youtube && bili.qr) ? "待验证" : "未登录"}
                  </span>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-[var(--ui-muted-foreground)]">{hint}</p>
                {(error || (youtube && account.error)) && <p aria-live="polite" className="mt-2 text-xs text-[var(--status-warn-fg)]">{error || account.error}</p>}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {connected && !browserOnly && <Button disabled={busy} onClick={() => run("import")} pendingAnnouncement="正在读取订阅">
                  <DownloadIcon className="size-4" />{youtube ? "导入订阅" : "导入关注"}
                </Button>}
                {youtube && !connected && <>
                  <Button data-variant="solid" disabled={busy} onClick={() => run(pending ? "verify" : "native")}>
                    {pending ? "验证登录" : "登录 YouTube"}
                  </Button>
                  {!pending && <Button disabled={busy} onClick={() => run("login")}>使用浏览器登录</Button>}
                </>}
                {!youtube && !connected && <Button data-variant="solid" onClick={bili.login}>{bili.qr ? "刷新二维码" : "登录 B 站"}</Button>}
                {(connected || pending) && <Button disabled={busy} onClick={() => {
                  if (youtube) return run("disconnect");
                  setItems(undefined); setError(""); bili.logout();
                }}>{pending ? "取消登录" : `断开 ${label}`}</Button>}
              </div>
              {!youtube && !connected && bili.qr && (
                <div className="flex w-full justify-center">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img className="size-44 rounded-lg bg-white p-2" alt="B站登录二维码" src={`data:image/svg+xml;utf8,${encodeURIComponent(bili.qr.qrSvg)}`} />
                </div>
              )}
            </section>
            {!youtube && <details className="text-xs text-[var(--ui-muted-foreground)]">
              <summary className="mb-2 cursor-pointer">手动设置 B 站登录凭据</summary>{children}
            </details>}
            {items && connected && <ChannelImport actions={actions} items={items} close={() => setItems(undefined)} />}
            <AccountChannels platform={platform} actions={actions} />
          </div>}
        </TabsPanel>
      ))}
    </Tabs>
  );
}
