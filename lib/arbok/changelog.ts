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
    version: "0.3.3-beta.5",
    date: "2026-12-27",
    items: [
      { kind: "new", text: "YouTube 登录弹窗新增底部操作栏（刷新、取消、我已登录立即检测）与实时检测状态提示。" },
      { kind: "fix", text: "YouTube 高清内嵌播放器在网络层自动注入已登录会话 Cookie，并新增 1080P/4K HLS 本地代理兜底（hls.js），彻底解决回退本地流代理后只有 360P 的问题。" },
      { kind: "improve", text: "参考 SubCast 与 Sip 优化 yt-dlp web_safari/tv/web 多客户端回退、JS 运行时、原声音轨过滤、Cookie Jar 格式与并发请求去重。" },
    ],
  },
  {
    version: "0.3.3-beta.4",
    date: "2026-12-27",
    items: [
      { kind: "fix", text: "修复 YouTube 应用内登录成功后因 Electron 会话校验异常导致弹窗未自动关闭、主界面仍显示未登录的问题。" },
      { kind: "improve", text: "优化 YouTube 订阅频道解析逻辑，兼容更多页面结构并在登录完成后自动聚焦主窗口。" },
    ],
  },
  {
    version: "0.3.3-beta.3",
    date: "2026-12-27",
    items: [
      { kind: "new", text: "「账号鉴权」新增 YouTube、B 站平台切换和连接状态。YouTube 支持应用内登录，保留外部浏览器登录。B 站支持扫码登录。" },
      { kind: "new", text: "支持从 YouTube 应用内登录账号和 B 站账号选择导入频道，可直接添加、筛选、更新和退订 Arbok 中的频道。" },
      { kind: "fix", text: "从播放器打开账号设置时自动选中对应平台，导入频道不会打断当前播放。" },
    ],
  },
  {
    version: "0.3.3-beta.2",
    date: "2026-12-27",
    items: [
      {
        kind: "new",
        text: "在「偏好设置 → 账号鉴权」管理 B 站和 YouTube。可通过浏览器登录 YouTube，验证后供本次运行期间手动拉取字幕和转写音频使用。",
      },
      {
        kind: "fix",
        text: "YouTube 受限时，支持从 Latent Space 官方播客或已订阅的同名播客获取同一期字幕和音频。匹配时同时核对视频 ID 和标题。",
      },
      {
        kind: "fix",
        text: "修复转写重试丢失分片断点的问题。Qwen3 遇到 Metal 计算错误时会用 CPU 重试当前分片。音频下载沿用代理设置，拉取字幕成功后清除上次转写失败提示。",
      },
    ],
  },
  {
    version: "0.3.3-beta.1",
    date: "2026-12-26",
    items: [
      {
        kind: "fix",
        text: "YouTube 官方字幕现在可独立拉取。播放地址解析失败时仍会尝试字幕轨道，遇到登录限制会明确提示原因。",
      },
      {
        kind: "improve",
        text: "需要验证时，可从顶部 YouTube 菜单启用单次授权，再点击「拉取官方字幕」并选择已登录的浏览器。后台同步不会发起授权。",
      },
    ],
  },
  {
    version: "0.3.2",
    date: "2026-12-19",
    items: [
      {
        kind: "improve",
        text: "macOS 打包后对应用及内置 Mach-O 引擎/动态库（ffmpeg、yt-dlp、whisper-cli、llama-mtmd-cli 等）自动执行 ad-hoc 重签与签名校验，修复未公证安装包因资源注入导致签名失效的问题",
      },
      {
        kind: "improve",
        text: "README 与 GitHub Release 发布说明自动附带 macOS 首次安装提示（xattr 解除隔离命令）",
      },
    ],
  },
  {
    version: "0.3.1",
    date: "2026-12-19",
    items: [
      {
        kind: "fix",
        text: "正式版 OTA 检查更新优先读取不消耗 API 配额的 GitHub Releases 静态清单（latest.json / latest-mac.yml），彻底避免代理共享 IP 触发 GitHub 403 限流导致升级失败",
      },
      {
        kind: "improve",
        text: "遇到 GitHub 403 限流时自动回退直连或其他代理候选，优化限流重置时间提示并去除重复的「检查更新失败：」错误前缀",
      },
    ],
  },
  {
    version: "0.3.0",
    date: "2026-12-19",
    items: [
      {
        kind: "new",
        text: "侧边栏订阅频道与分组文件夹新增鼠标右键菜单，支持一键移入/移出分组、新建分组、星标置顶、同组排序、重命名、立即刷新、全部标为已读、静默与管理分组",
      },
      {
        kind: "new",
        text: "新增播客视频自动关联与「音频 / 视频」双态切换（含纯音频播客「匹配视频」手动重试），支持小宇宙 / RSS 播客无缝匹配对应 YouTube 16:9 视频版",
      },
      {
        kind: "new",
        text: "播放页「更多操作」新增「导出字幕」，支持完整双语时间戳字幕预览、复制及导出为 .txt / .srt / .md 文件",
      },
      {
        kind: "new",
        text: "AI 模型升级为「各功能模型分配」（全局默认及问答、笔记、AI 导读、AI 章节、字幕翻译 5 项独立配置），并新增更新日志与升级自动弹窗",
      },
      {
        kind: "new",
        text: "新增分段章节进度条、视频画中画悬停控制、左侧订阅栏播放动态三点指示器、右侧面板快捷工具栏及侧边栏自由拖拽缩放",
      },
      {
        kind: "improve",
        text: "YouTube 频道改用 InnerTube + UULF RSS 极速解析（首次解析提速至 ~1–2s），优化 B站 / 播客并发刷新、SQLite 查询性能、本地 Qwen3 强制对齐与统一字幕字号（70%–200%，支持 ⌘= / ⌘-）",
      },
      {
        kind: "fix",
        text: "修复本地离线 ASR（Qwen3-ASR）在 macOS 15 上的 SIGABRT 崩溃、YouTube 新版 lockupViewModel 播放列表漏解析、双视频并发发声及自动配音误选非原声音轨等问题",
      },
    ],
  },
  {
    version: "0.3.0-beta.17",
    date: "2026-12-18",
    items: [
      {
        kind: "new",
        text: "侧边栏订阅频道新增鼠标右键菜单，支持一键移至已有分组（带当前分组勾选标记）、移出分组、新建分组并移入、星标置顶到顶部、同组内上移/下移排序、重命名、立即刷新、全部标为已读、静默（不计未读）、打开主页、复制源链接及取消订阅",
      },
      {
        kind: "new",
        text: "侧边栏分组文件夹新增鼠标右键菜单，支持折叠/展开分组与全部分组、分组全部标为已读、重命名分组、上移/下移分组顺序、删除分组（保留订阅）及直达管理分组",
      },
    ],
  },
  {
    version: "0.3.0-beta.16",
    date: "2026-12-15",
    items: [
      {
        kind: "improve",
        text: "优化「导出字幕」弹窗：新增「原字幕文本 (.md)」格式预览标签，并在底部操作栏新增「保存 .md 文件」快捷下载按钮，支持一键保存为 Markdown 字幕文件",
      },
    ],
  },
  {
    version: "0.3.0-beta.15",
    date: "2026-12-15",
    items: [
      {
        kind: "new",
        text: "播放页「更多操作」菜单新增「导出字幕」，支持将识别出的完整原文与中文双语字幕按原字幕格式带时间戳逐条导出（含 .txt 原格式文本与 .srt 字幕文件），并支持预览、下载或一键复制",
      },
    ],
  },
  {
    version: "0.3.0-beta.14",
    date: "2026-12-12",
    items: [
      {
        kind: "fix",
        text: "修复 YouTube 播放列表新版 lockupViewModel 节点漏解析问题，恢复 All-In、罗永浩的十字路口、乱翻书等小宇宙/RSS 播客的 16:9 配套视频匹配",
      },
      {
        kind: "improve",
        text: "优先拉取 YouTube 长视频专属列表（UULF）并按节目语言自动携带 hl=zh-CN/en，避免代理地区自动翻译标题导致中文播客匹配失效",
      },
      {
        kind: "new",
        text: "纯音频播客控制栏倍速右侧新增「匹配视频」手动重试按钮，老订阅单集匹配成功后立即解锁视频播放器与「音频 / 视频」双态切换",
      },
    ],
  },
  {
    version: "0.3.0-beta.13",
    date: "2026-12-11",
    items: [
      {
        kind: "fix",
        text: "修复本地离线 ASR（Qwen3-ASR）在 macOS 15 上因内置引擎二进制版本过高导致 SIGABRT 崩溃的问题，固定 macOS 15 构建目标并新增启动探活与宿主机引擎自动回退",
      },
      {
        kind: "new",
        text: "新增播客视频自动关联（支持小宇宙 / RSS 播客自动匹配对应 YouTube 16:9 视频版，覆盖十字路口Crossing、42章经、张小珺、All-In 等双栖节目及任意播客自动发现）",
      },
      {
        kind: "new",
        text: "播放控制栏倍速选择器右侧新增「音频 / 视频」双态切换控件，支持有视频源的播客与视频单集无缝切换观看视频或纯音频收听",
      },
      {
        kind: "improve",
        text: "已订阅的播客单集打开时支持按需静默匹配配套视频与官方字幕，并补充 ASR 异常中断时的具体错误诊断摘要",
      },
    ],
  },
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
