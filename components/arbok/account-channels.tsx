"use client";

import { Button } from "@ui-sdk/react/button";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Input } from "@ui-sdk/react/input";
import { CheckIcon, RefreshCwIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import type { Subscription } from "./types";

export type VideoPlatform = "youtube" | "bilibili";
export interface ChannelActions {
  subscriptions: Subscription[];
  add: (url: string) => Promise<{ ok: boolean; error?: string }>;
  refresh: (id: string) => Promise<void>;
  remove: (ids: string[]) => Promise<void>;
}
export type Channel = { id: string; name: string; url: string };

function channelUrl(platform: VideoPlatform, raw: string) {
  const input = raw.trim();
  if (platform === "youtube" && /^@[^/\s]+$/.test(input)) return "https://www.youtube.com/" + input;
  const url = URL.parse(/^https?:\/\//i.test(input) ? input : "https://" + input);
  const domains = platform === "youtube" ? ["youtube.com", "youtu.be"] : ["bilibili.com", "b23.tv"];
  if (!url || url.username || url.password || !domains.some(d => url.hostname === d || url.hostname.endsWith("." + d))) return;
  url.protocol = "https:";
  return url.href;
}

export function ChannelImport({ items, actions, close }: {
  items: Channel[]; actions: ChannelActions; close: () => void;
}) {
  const [chosen, setChosen] = useState<string[]>([]);
  const [progress, setProgress] = useState("");
  const [message, setMessage] = useState("");
  const available = items.filter(item => !actions.subscriptions.some(s => s.externalId === item.id ||
    s.sourceUrl === item.url || s.sourceUrl?.startsWith(item.url + "/")));
  const selection = available.filter(item => chosen.includes(item.id));

  async function save() {
    const failed: string[] = [];
    for (const [i, item] of selection.entries()) {
      setProgress(`正在添加 ${i + 1}/${selection.length}`);
      try {
        if (!(await actions.add(item.url)).ok) failed.push(item.id);
      } catch { failed.push(item.id); }
    }
    setProgress("");
    if (!failed.length) return close();
    setChosen(failed);
    setMessage(`${failed.length} 个频道未能添加，请检查网络后重试。`);
  }

  return (
    <section className="rounded-xl border border-[var(--ui-border)] bg-[var(--arbok-surface)] p-4">
      <div className="flex items-center gap-2">
        <h4 className="mr-auto text-sm font-semibold">选择要导入的频道</h4>
        <Button disabled={!!progress} onClick={close}>取消</Button>
        <Button disabled={!selection.length || !!progress} data-variant="solid" onClick={save}>
          {progress || `导入所选（${selection.length}）`}
        </Button>
      </div>
      <p aria-live="polite" className="my-2 text-xs text-[var(--ui-muted-foreground)]">
        {message || (available.length ? "仅显示本次读取到的未订阅频道，最多 200 个。导入只会更新 Arbok。" : "没有可导入的新频道。")}
      </p>
      <div className="max-h-64 overflow-y-auto">
        {available.map(item => (
          <label data-slot="label" key={item.id} className="flex items-center gap-2 py-2 text-sm">
            <Checkbox checked={chosen.includes(item.id)} disabled={!!progress}
              onCheckedChange={on => setChosen(prev => on ? [...prev, item.id] : prev.filter(id => id !== item.id))}>
              <CheckboxIndicator><CheckIcon aria-hidden="true" /></CheckboxIndicator>
            </Checkbox>
            {item.name}
          </label>
        ))}
      </div>
    </section>
  );
}

export function AccountChannels({ platform, actions }: { platform: VideoPlatform; actions: ChannelActions }) {
  const [link, setLink] = useState("");
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState("");
  const label = platform === "youtube" ? "YouTube" : "B 站";
  const all = actions.subscriptions.filter(s => s.platform === platform);
  const shown = all.filter(s => [s.name, s.sourceUrl].some(v => v?.toLowerCase().includes(query.trim().toLowerCase())));

  async function add() {
    const url = channelUrl(platform, link);
    if (!url) return setError(`请输入有效的 ${label} 频道或视频链接。`);
    setBusy(true);
    try {
      const result = await actions.add(url);
      if (result.ok) setLink("");
      setError(result.ok ? "" : result.error || "添加失败，请稍后重试。");
    } finally { setBusy(false); }
  }
  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-xl border border-[var(--ui-border)] bg-[var(--arbok-surface)] p-5">
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        已订阅的 {label} 频道
        <span className="rounded-full bg-[var(--ui-muted)] px-2 py-0.5 text-xs text-[var(--ui-muted-foreground)]">{all.length}</span>
      </h3>
      <form className="flex gap-2" onSubmit={event => { event.preventDefault(); if (!busy) void add(); }}>
        <Input className="min-w-0 flex-1" aria-label={label + " 频道或视频链接"} value={link} disabled={busy}
          onValueChange={value => { setLink(value); setError(""); }} placeholder={`粘贴 ${label} 频道或视频链接…`} />
        <Button type="submit" disabled={busy || !link.trim()}>{busy ? "添加中…" : "添加"}</Button>
      </form>
      {error && <p aria-live="polite" className="text-xs text-[var(--status-warn-fg)]">{error}</p>}
      {all.length > 0 && <Input aria-label="筛选已订阅频道" placeholder="筛选已订阅频道…" value={query} onValueChange={setQuery} />}
      {shown.length === 0 ? (
        <p className="py-3 text-center text-xs text-[var(--ui-muted-foreground)]">{all.length ? "没有匹配的频道" : "还没有订阅频道，粘贴链接即可添加。"}</p>
      ) : (
        <ul className="divide-y divide-[var(--ui-border)] rounded-xl border border-[var(--ui-border)]">
          {shown.map(s => (
            <li key={s.id} className="flex flex-wrap items-center gap-2 px-3 py-3">
              <span aria-hidden="true" className="grid size-9 place-items-center overflow-hidden rounded-full bg-[var(--ui-muted)] text-xs font-semibold text-white"
                style={{ background: s.gradient }}>
                {s.coverUrl ? (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img alt="" src={s.coverUrl} className="size-full object-cover" referrerPolicy="no-referrer" />
                ) : s.shortLabel?.slice(0, 2) || s.name.slice(0, 1)}
              </span>
              <div className="min-w-24 flex-1">
                <p className="truncate text-sm font-medium">{s.name}</p>
                <p className="truncate text-xs text-[var(--ui-muted-foreground)]" title={s.sourceUrl}>{s.sourceUrl?.startsWith("https://arbok.local/") ? "示例频道" : s.sourceUrl || label}</p>
              </div>
              {confirm === s.id ? <>
                <Button onClick={() => setConfirm("")}>取消</Button>
                <Button className="min-w-fit" onClick={async () => {
                  await actions.remove([s.id]); setConfirm("");
                }}>确认从 Arbok 退订</Button>
              </> : <>
                <Button className="min-w-fit gap-1.5" onClick={() => actions.refresh(s.id)}><RefreshCwIcon className="size-3.5" />更新<span className="sr-only"> {s.name}</span></Button>
                <Button className="min-w-fit gap-1.5" onClick={() => setConfirm(s.id)}><Trash2Icon className="size-3.5" />退订<span className="sr-only"> {s.name}</span></Button>
              </>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
