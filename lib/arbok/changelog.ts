export type ChangelogItemKind = "new" | "improve" | "fix";

export interface ChangelogItem {
  kind: ChangelogItemKind;
  text: string;
}

export interface ChangelogEntry {
  version: string;
  date: string;
  items: ChangelogItem[];
}

export const CHANGELOG: ChangelogEntry[] = [
  {
    version: "0.3.0-beta.12",
    date: "2026-12-09",
    items: [
      {
        kind: "new",
        text: "新增更新日志：应用更新后启动自动弹出更新摘要浮卡，在「偏好设置 → 关于」点击版本号随时查看完整版本历史",
      },
      {
        kind: "fix",
        text: "修复播放 YouTube 视频时隐藏音频元素未卸载导致双视频/双时间线互相跳帧、同时发声的问题",
      },
      {
        kind: "fix",
        text: "修复 YouTube 多语言自动配音视频可能误选非原声音轨的问题，优先匹配原声轨道",
      },
      {
        kind: "improve",
        text: "加固 YouTube IFrame 卸载清理流程，防止切换单集或视图时残留后台播放",
      },
    ],
  },
  {
    version: "0.3.0-beta.11",
    date: "2026-12-09",
    items: [
      {
        kind: "new",
        text: "AI 翻译升级为「各功能模型分配」，支持全局默认及问答、笔记、AI 导读、AI 章节、字幕翻译 5 项独立配置服务商与模型",
      },
      {
        kind: "new",
        text: "左侧订阅栏正在播放的频道新增橙红色动态三点指示器（. / .. / ... 三态循环）",
      },
      {
        kind: "improve",
        text: "统一设置页与视频右上角 AA 弹层的字幕字号百分比（70% – 200%），并支持 ⌘= / ⌘- 快捷键调节",
      },
      {
        kind: "improve",
        text: "视频画面字幕字号（cqh 容器自适应）与半透明底样式全面对齐 Subcast 观感",
      },
    ],
  },
  {
    version: "0.3.0-beta.10",
    date: "2026-12-08",
    items: [
      {
        kind: "improve",
        text: "YouTube 频道链接改用 InnerTube + UULF RSS 极速解析，首次解析由 13–35s 提速至 ~1–2s",
      },
      {
        kind: "improve",
        text: "优化 B站 / 播客并发抓取、订阅 5 路并发刷新与 SQLite 单集主键直查性能",
      },
      {
        kind: "improve",
        text: "替换「关于 → 请我喝杯咖啡」为带个人头像的高清居中二维码，并修复 CI 自动发布流程",
      },
    ],
  },
  {
    version: "0.3.0-beta.8",
    date: "2026-12-04",
    items: [
      {
        kind: "new",
        text: "新增视频画中画悬停控制、分段章节进度条、右侧面板快捷工具栏及侧边栏自由拖拽缩放",
      },
      {
        kind: "improve",
        text: "新增本地 Qwen3 强制对齐、边听边精修进度徽标与多端代理稳定性增强",
      },
    ],
  },
];

export function getRecentHighlights(version?: string): string[] {
  const matched =
    (version ? CHANGELOG.find((e) => e.version === version) : undefined) ??
    CHANGELOG[0];
  return (matched?.items ?? []).slice(0, 3).map((item) => item.text);
}

export function shouldShowWhatsNewOnStartup(params: {
  currentVersion: string;
  lastSeenVersion?: string;
  hasExistingUserData: boolean;
}): boolean {
  const { currentVersion, lastSeenVersion, hasExistingUserData } = params;
  if (!currentVersion) return false;
  if (lastSeenVersion === currentVersion) return false;
  if (lastSeenVersion && lastSeenVersion !== currentVersion) return true;
  return hasExistingUserData;
}
