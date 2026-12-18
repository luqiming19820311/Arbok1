import type {
  AppSettings,
  CloudAsrProviderId,
  CloudTtsProviderId,
  GuideTemplateId,
  LlmProviderId,
  LocalAiCliConfig,
  LocalAiProviderId,
  LocalAsrModel,
  LocalCliModelItem,
  LocalTtsModel,
  TranslationPairId,
} from "@/components/arbok/types";

export interface LocalAiCliMetadata {
  id: LocalAiProviderId;
  name: string;
  vendor: string;
  defaultVersionLabel: string;
  subscriptionNote: string;
  followSettingLabel: string;
  sandboxNote: string;
  aboutLabel: string;
  aboutUrl: string;
  defaultModels: LocalCliModelItem[];
  defaultCheckedModels: string[];
}

export const LOCAL_AI_CLI_METADATA: Record<LocalAiProviderId, LocalAiCliMetadata> = {
  codex: {
    id: "codex",
    name: "Codex",
    vendor: "OpenAI",
    defaultVersionLabel: "codex-cli",
    subscriptionNote: "用你自己的 ChatGPT 订阅，不需要 API Key。用量计入你的订阅额度。",
    followSettingLabel: "跟随 Codex 的设置（推荐）",
    sandboxNote:
      "字幕和你的问题会交给本机的 Codex，由它连接 OpenAI 的服务。它在一个空文件夹里运行，不能读写你的文件，也不能执行命令。",
    aboutLabel: "关于 Codex",
    aboutUrl: "https://github.com/openai/codex",
    defaultModels: [
      { id: "gpt-6-astra", displayName: "GPT-6-Astra" },
      { id: "gpt-5.6-sol", displayName: "GPT-5.6-Sol" },
      { id: "gpt-5.6-terra", displayName: "GPT-5.6-Terra" },
      { id: "gpt-5.6-luna", displayName: "GPT-5.6-Luna" },
    ],
    defaultCheckedModels: ["gpt-5.6-sol"],
  },
  "claude-code": {
    id: "claude-code",
    name: "Claude Code",
    vendor: "Anthropic",
    defaultVersionLabel: "claude-code",
    subscriptionNote: "用你自己的 Claude 订阅，不需要 API Key。用量计入你的订阅额度。",
    followSettingLabel: "跟随 Claude Code 的设置（推荐）",
    sandboxNote:
      "字幕和你的问题会交给本机的 Claude Code，由它连接 Anthropic 的服务。它在一个空文件夹里运行，不能读写你的文件，也不能执行命令。",
    aboutLabel: "关于 Claude Code",
    aboutUrl: "https://docs.anthropic.com/en/docs/claude-code/overview",
    defaultModels: [
      { id: "claude-sonnet-4-5", displayName: "Claude Sonnet 4.5" },
      { id: "claude-opus-4-1", displayName: "Claude Opus 4.1" },
      { id: "claude-haiku-3-5", displayName: "Claude Haiku 3.5" },
    ],
    defaultCheckedModels: ["claude-sonnet-4-5"],
  },
  antigravity: {
    id: "antigravity",
    name: "Antigravity",
    vendor: "Google",
    defaultVersionLabel: "antigravity-cli",
    subscriptionNote:
      "用你自己的 Google Antigravity 订阅，不需要 API Key。用量计入你的订阅额度。",
    followSettingLabel: "跟随 Antigravity 的设置（推荐）",
    sandboxNote:
      "字幕和你的问题会交给本机的 Antigravity，由它连接 Google 的服务。它在一个空文件夹里运行，不能读写你的文件，也不能执行命令。",
    aboutLabel: "关于 Antigravity",
    aboutUrl: "https://antigravity.google/",
    defaultModels: [
      { id: "gemini-2.5-pro", displayName: "Gemini 2.5 Pro" },
      { id: "gemini-2.5-flash", displayName: "Gemini 2.5 Flash" },
      { id: "claude-sonnet-4-5", displayName: "Claude Sonnet 4.5" },
    ],
    defaultCheckedModels: ["gemini-2.5-pro"],
  },
};

export function isLocalAiProviderId(id: LlmProviderId): id is LocalAiProviderId {
  return id === "claude-code" || id === "codex" || id === "antigravity";
}

export function getDefaultLocalAiCliConfig(id: LocalAiProviderId): LocalAiCliConfig {
  const meta = LOCAL_AI_CLI_METADATA[id];
  return {
    modelMode: "auto",
    chatModels: [...meta.defaultCheckedModels],
    customModels: [],
  };
}

export interface LlmProviderPreset {
  id: LlmProviderId;
  label: string;
  shortName: string;
  badge: string;
  category: "local" | "featured" | "aggregator" | "vendor" | "legacy";
  protocol: "openai" | "gemini" | "claude" | "cli";
  baseUrl: string;
  defaultModel: string;
  models?: string[];
  requiresKey: boolean;
  applyUrl?: string;
}

export const LLM_PROVIDER_PRESETS: LlmProviderPreset[] = [
  {
    id: "claude-code",
    label: "Claude Code (本机订阅)",
    shortName: "Claude Code",
    badge: "CC",
    category: "local",
    protocol: "cli",
    baseUrl: "cli://claude",
    defaultModel: "claude-sonnet-4-5",
    requiresKey: false,
  },
  {
    id: "codex",
    label: "Codex (本机订阅)",
    shortName: "Codex",
    badge: "CX",
    category: "local",
    protocol: "cli",
    baseUrl: "cli://codex",
    defaultModel: "gpt-5-codex",
    requiresKey: false,
  },
  {
    id: "antigravity",
    label: "Antigravity (本机订阅)",
    shortName: "Antigravity",
    badge: "AG",
    category: "local",
    protocol: "cli",
    baseUrl: "cli://agy",
    defaultModel: "gemini-2.5-pro",
    requiresKey: false,
  },
  {
    id: "ollama",
    label: "本地 Ollama (无需 Key)",
    shortName: "Ollama",
    badge: "OL",
    category: "legacy",
    protocol: "openai",
    baseUrl: "http://127.0.0.1:11434/v1",
    defaultModel: "qwen2.5:7b",
    requiresKey: false,
  },
  {
    id: "lmstudio",
    label: "本地 LM Studio (无需 Key)",
    shortName: "LM Studio",
    badge: "LM",
    category: "legacy",
    protocol: "openai",
    baseUrl: "http://127.0.0.1:1234/v1",
    defaultModel: "local-model",
    requiresKey: false,
  },
  {
    id: "xiaomi-mimo",
    label: "小米 MiMo (mimo-v2.6-flash)",
    shortName: "小米 MiMo",
    badge: "Mi",
    category: "featured",
    protocol: "openai",
    baseUrl: "https://token-plan-cn.xiaomimimo.com/v1",
    defaultModel: "mimo-v2.6-flash",
    models: ["mimo-v2.6-flash", "mimo-v2-flash", "mimo-v2-pro"],
    requiresKey: true,
    applyUrl: "https://platform.xiaomimimo.com/",
  },
  {
    id: "deepseek",
    label: "DeepSeek (deepseek-chat / V3)",
    shortName: "DeepSeek",
    badge: "DS",
    category: "featured",
    protocol: "openai",
    baseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
    models: ["deepseek-chat", "deepseek-reasoner"],
    requiresKey: true,
    applyUrl: "https://platform.deepseek.com/api_keys",
  },
  {
    id: "siliconflow",
    label: "硅基流动 (SiliconFlow)",
    shortName: "硅基流动",
    badge: "SF",
    category: "featured",
    protocol: "openai",
    baseUrl: "https://api.siliconflow.cn/v1",
    defaultModel: "deepseek-ai/DeepSeek-V3",
    models: [
      "deepseek-ai/DeepSeek-V3",
      "deepseek-ai/DeepSeek-R1",
      "Qwen/Qwen2.5-72B-Instruct",
      "Qwen/Qwen3-32B",
    ],
    requiresKey: true,
    applyUrl: "https://cloud.siliconflow.cn/account/ak",
  },
  {
    id: "custom",
    label: "其他 (OpenAI 兼容)",
    shortName: "其他 (OpenAI 兼容)",
    badge: "AI",
    category: "featured",
    protocol: "openai",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini",
    models: ["gpt-4o-mini", "gpt-4o", "gpt-4.1-mini", "gpt-4.1"],
    requiresKey: true,
  },
  {
    id: "tokendance",
    label: "TokenDance 聚合路由",
    shortName: "TokenDance",
    badge: "TD",
    category: "aggregator",
    protocol: "openai",
    baseUrl: "https://api.tokendance.ai/v1",
    defaultModel: "deepseek-chat",
    requiresKey: true,
    applyUrl: "https://tokendance.ai/",
  },
  {
    id: "openrouter",
    label: "OpenRouter 聚合路由",
    shortName: "OpenRouter",
    badge: "OR",
    category: "aggregator",
    protocol: "openai",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "deepseek/deepseek-chat",
    requiresKey: true,
    applyUrl: "https://openrouter.ai/keys",
  },
  {
    id: "opencode-go",
    label: "OpenCode Go 聚合路由",
    shortName: "OpenCode Go",
    badge: "OC",
    category: "aggregator",
    protocol: "openai",
    baseUrl: "https://api.opencode.ai/v1",
    defaultModel: "gpt-4o-mini",
    requiresKey: true,
  },
  {
    id: "claude",
    label: "Claude (Anthropic)",
    shortName: "Claude (Anthropic)",
    badge: "CL",
    category: "vendor",
    protocol: "claude",
    baseUrl: "https://api.anthropic.com/v1",
    defaultModel: "claude-sonnet-4-20250514",
    models: [
      "claude-sonnet-4-20250514",
      "claude-opus-4-20250514",
      "claude-3-5-haiku-20241022",
    ],
    requiresKey: true,
    applyUrl: "https://console.anthropic.com/settings/keys",
  },
  {
    id: "openai",
    label: "OpenAI (gpt-4o-mini)",
    shortName: "OpenAI",
    badge: "OA",
    category: "vendor",
    protocol: "openai",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini",
    models: ["gpt-4o-mini", "gpt-4o", "gpt-4.1-mini", "gpt-4.1"],
    requiresKey: true,
    applyUrl: "https://platform.openai.com/api-keys",
  },
  {
    id: "gemini",
    label: "Google Gemini (gemini-2.5-flash)",
    shortName: "Google Gemini",
    badge: "GM",
    category: "vendor",
    protocol: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    defaultModel: "gemini-2.5-flash",
    models: ["gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.5-flash-lite"],
    requiresKey: true,
    applyUrl: "https://aistudio.google.com/apikey",
  },
  {
    id: "kimi",
    label: "Kimi 月之暗面 (moonshot-v1)",
    shortName: "Kimi 月之暗面",
    badge: "KM",
    category: "vendor",
    protocol: "openai",
    baseUrl: "https://api.moonshot.cn/v1",
    defaultModel: "moonshot-v1-32k",
    models: ["moonshot-v1-32k", "moonshot-v1-8k", "kimi-k2-0711-preview"],
    requiresKey: true,
    applyUrl: "https://platform.moonshot.cn/console/api-keys",
  },
  {
    id: "qwen",
    label: "通义千问 Qwen (DashScope)",
    shortName: "通义千问 Qwen",
    badge: "QW",
    category: "vendor",
    protocol: "openai",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultModel: "qwen-plus",
    models: ["qwen-plus", "qwen-turbo", "qwen-max", "qwen3-32b"],
    requiresKey: true,
    applyUrl: "https://bailian.console.aliyun.com/",
  },
  {
    id: "zhipu",
    label: "智谱清言 (GLM-4)",
    shortName: "智谱清言",
    badge: "ZP",
    category: "vendor",
    protocol: "openai",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    defaultModel: "glm-4-flash",
    models: ["glm-4-flash", "glm-4-plus", "glm-4-air"],
    requiresKey: true,
    applyUrl: "https://open.bigmodel.cn/usercenter/apikeys",
  },
];

export interface CloudAsrPreset {
  id: CloudAsrProviderId;
  label: string;
  pillLabel: string;
  endpoint: string;
  defaultModel: string;
  models?: string[];
  description: string;
  requiresKey?: boolean;
  applyUrl?: string;
}

export const CLOUD_ASR_PRESETS: CloudAsrPreset[] = [
  {
    id: "doubao",
    label: "豆包语音（极速版）",
    pillLabel: "豆包语音（极速版）",
    endpoint: "https://openspeech.bytedance.com/api/v3",
    defaultModel: "volc.bigasr.auc_turbo",
    models: ["volc.bigasr.auc_turbo", "volc.seedasr.auc", "volc.bigasr.auc"],
    description:
      "中文极准，5 分钟一段，支持极速版 (volc.bigasr.auc_turbo) 与 2.0/1.0 标准版 (volc.seedasr.auc / volc.bigasr.auc)，权限不匹配时自动切换回退。请使用豆包语音控制台 API Key（勿用方舟密钥）或「AppID:AccessToken」。",
    requiresKey: true,
    applyUrl: "https://console.volcengine.com/speech/app",
  },
  {
    id: "deepseek-asr",
    label: "DeepSeek 语音转写",
    pillLabel: "DeepSeek",
    endpoint: "https://api.deepseek.com",
    defaultModel: "asr",
    description: "和问答共用同一个 DeepSeek Key。识别时音频会发送到 DeepSeek。",
    requiresKey: true,
    applyUrl: "https://platform.deepseek.com/api_keys",
  },
  {
    id: "siliconflow",
    label: "硅基流动 Qwen3-ASR / SenseVoice",
    pillLabel: "硅基流动",
    endpoint: "https://api.siliconflow.cn/v1",
    defaultModel: "Qwen/Qwen3-ASR-1.7B",
    models: [
      "Qwen/Qwen3-ASR-1.7B",
      "FunAudioLLM/SenseVoiceSmall",
      "XingChenAGI/XingChenASR-V3.2",
    ],
    description: "Qwen3-ASR、SenseVoice 等，便宜。识别时音频会发送到 硅基流动。",
    requiresKey: true,
    applyUrl: "https://cloud.siliconflow.cn/account/ak",
  },
  {
    id: "groq",
    label: "Groq Whisper Large v3 Turbo",
    pillLabel: "Groq",
    endpoint: "https://api.groq.com/openai/v1",
    defaultModel: "whisper-large-v3-turbo",
    models: ["whisper-large-v3-turbo", "whisper-large-v3"],
    description: "Whisper large-v3，极快。识别时音频会发送到 Groq。",
    requiresKey: true,
    applyUrl: "https://console.groq.com/keys",
  },
  {
    id: "openai",
    label: "OpenAI Whisper / gpt-4o-transcribe",
    pillLabel: "OpenAI",
    endpoint: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini-transcribe",
    models: ["whisper-1", "gpt-4o-mini-transcribe", "gpt-4o-transcribe"],
    description: "Whisper / gpt-4o-transcribe。识别时音频会发送到 OpenAI。",
    requiresKey: true,
    applyUrl: "https://platform.openai.com/api-keys",
  },
  {
    id: "zhipu-asr",
    label: "智谱 GLM-ASR",
    pillLabel: "智谱 GLM-ASR",
    endpoint: "https://open.bigmodel.cn/api/paas/v4",
    defaultModel: "glm-asr-2512",
    description: "中文识别。识别时音频会发送到 智谱 GLM-ASR。",
    requiresKey: true,
    applyUrl: "https://open.bigmodel.cn/usercenter/apikeys",
  },
  {
    id: "stepfun-asr",
    label: "阶跃星辰 Step-ASR",
    pillLabel: "阶跃星辰",
    endpoint: "https://api.stepfun.com/v1",
    defaultModel: "stepaudio-2.5-asr",
    models: ["stepaudio-2.5-asr", "step-asr"],
    description: "Step ASR。识别时音频会发送到 阶跃星辰。",
    requiresKey: true,
    applyUrl: "https://platform.stepfun.com/interface-key",
  },
  {
    id: "local-asr-service",
    label: "本机识别服务 (OpenAI 兼容)",
    pillLabel: "本机识别服务",
    endpoint: "http://127.0.0.1:8765/v1",
    defaultModel: "Qwen/Qwen3-ASR-0.6B",
    models: ["Qwen/Qwen3-ASR-0.6B", "whisper-1"],
    description: "OpenAI 兼容的本地服务。识别时音频会发送到 本机识别服务。",
    requiresKey: false,
  },
];

const LEGACY_CLOUD_ASR_DEFAULTS: Partial<
  Record<CloudAsrProviderId, { endpoint: string; model: string }>
> = {
  "deepseek-asr": {
    endpoint: "https://api.deepseek.com/v1/audio/transcriptions",
    model: "whisper-1",
  },
  siliconflow: {
    endpoint: "https://api.siliconflow.cn/v1/audio/transcriptions",
    model: "FunAudioLLM/SenseVoiceSmall",
  },
  groq: {
    endpoint: "https://api.groq.com/openai/v1/audio/transcriptions",
    model: "whisper-large-v3-turbo",
  },
  openai: {
    endpoint: "https://api.openai.com/v1/audio/transcriptions",
    model: "whisper-1",
  },
  "zhipu-asr": {
    endpoint: "https://open.bigmodel.cn/api/paas/v4/audio/transcriptions",
    model: "glm-asr",
  },
  "stepfun-asr": {
    endpoint: "https://api.stepfun.com/v1/audio/transcriptions",
    model: "step-asr",
  },
  "local-asr-service": {
    endpoint: "http://127.0.0.1:8000/v1/audio/transcriptions",
    model: "whisper-1",
  },
};

export function migrateLegacyCloudAsrSettings<
  T extends Pick<AppSettings, "cloudAsrProvider" | "cloudAsrBaseUrl" | "cloudAsrModel">
>(settings: T): T {
  const legacy = LEGACY_CLOUD_ASR_DEFAULTS[settings.cloudAsrProvider];
  if (!legacy) return settings;
  const preset = getCloudAsrPreset(settings.cloudAsrProvider);
  let nextBaseUrl = settings.cloudAsrBaseUrl;
  let nextModel = settings.cloudAsrModel;
  if (!nextBaseUrl || nextBaseUrl === legacy.endpoint) {
    nextBaseUrl = preset.endpoint;
  }
  if (!nextModel || nextModel === legacy.model) {
    nextModel = preset.defaultModel;
  }
  if (
    nextBaseUrl === settings.cloudAsrBaseUrl &&
    nextModel === settings.cloudAsrModel
  ) {
    return settings;
  }
  return {
    ...settings,
    cloudAsrBaseUrl: nextBaseUrl,
    cloudAsrModel: nextModel,
  };
}

export const LOCAL_ASR_MODEL_CATALOG: Omit<
  LocalAsrModel,
  "installed" | "localPath"
>[] = [
  {
    id: "qwen3-asr-0.6b",
    name: "Qwen3-ASR 0.6B（推荐）",
    engine: "qwen3-asr",
    sizeLabel: "767 MB",
    filename: "Qwen3-ASR-0.6B-Q8_0.gguf",
    downloadUrl:
      "https://huggingface.co/ggml-org/Qwen3-ASR-0.6B-GGUF/resolve/main/Qwen3-ASR-0.6B-Q8_0.gguf",
    companionFilename: "mmproj-Qwen3-ASR-0.6B-Q8_0.gguf",
    companionDownloadUrl:
      "https://huggingface.co/ggml-org/Qwen3-ASR-0.6B-GGUF/resolve/main/mmproj-Qwen3-ASR-0.6B-Q8_0.gguf",
  },
  {
    id: "whisper-large-v3-turbo",
    name: "Whisper large-v3-turbo",
    engine: "whisper.cpp",
    sizeLabel: "547 MB",
    filename: "ggml-large-v3-turbo-q5_0.bin",
    downloadUrl:
      "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin",
  },
  {
    id: "whisper-small",
    name: "Whisper small",
    engine: "whisper.cpp",
    sizeLabel: "466 MB",
    filename: "ggml-small.bin",
    downloadUrl:
      "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin",
  },
  {
    id: "whisper-base",
    name: "Whisper base",
    engine: "whisper.cpp",
    sizeLabel: "142 MB",
    filename: "ggml-base.bin",
    downloadUrl:
      "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin",
  },
  {
    id: "whisper-tiny",
    name: "Whisper tiny",
    engine: "whisper.cpp",
    sizeLabel: "75 MB",
    filename: "ggml-tiny.bin",
    downloadUrl:
      "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin",
  },
];

export const LOCAL_ASR_MODEL_DESCRIPTIONS: Record<string, string> = {
  "qwen3-asr-0.6b": "中英文精准，自带标点，专有名词识别好 · 767 MB",
  "whisper-large-v3-turbo": "支持语言最多，Apple 芯片上 1 小时音频约 3–5 分钟 · 547 MB",
  "whisper-small": "体积适中、中英均衡，适合日常播客与视频 · 466 MB",
  "whisper-base": "轻量快速，适合快速试听与浏览 · 142 MB",
  "whisper-tiny": "最快，适合快速测试验证 · 75 MB",
};

export interface GuideTemplatePreset {
  id: GuideTemplateId;
  label: string;
  instruction: string;
}

export const GUIDE_TEMPLATE_PRESETS: GuideTemplatePreset[] = [
  {
    id: "deep",
    label: "深度导读（默认）",
    instruction:
      "提炼高信息密度的一句话总结、按话题推进划分的带时间戳章节时间线、3-5 条核心洞见，以及最值得先听的 2-3 个精彩片段。",
  },
  {
    id: "brief",
    label: "极速速览（3 分钟读完）",
    instruction:
      "用最精炼的商业与产品语言，快速给出结论、不超过 4 个主章节，以及 3 条直接可执行的要点。",
  },
  {
    id: "technical",
    label: "技术与论文拆解",
    instruction:
      "重点提取架构设计、算法原理、基准数据、权衡取舍与工程避坑清单，时间戳精确对应技术细节出现的位置。",
  },
  {
    id: "custom",
    label: "自定义提示词",
    instruction: "",
  },
];

export interface TranslationPairPreset {
  id: TranslationPairId;
  label: string;
  sourceLabel: string;
  targetLabel: string;
  targetIsChinese: boolean;
}

export const TRANSLATION_PAIR_PRESETS: TranslationPairPreset[] = [
  {
    id: "auto-zh",
    label: "自动识别 → 中文",
    sourceLabel: "自动识别原语言（如英文、德文、日文等）",
    targetLabel: "自然流畅的简体中文",
    targetIsChinese: true,
  },
  {
    id: "en-zh",
    label: "英文 → 中文",
    sourceLabel: "英文",
    targetLabel: "自然流畅的简体中文",
    targetIsChinese: true,
  },
  {
    id: "de-zh",
    label: "德文 → 中文",
    sourceLabel: "德文",
    targetLabel: "自然流畅的简体中文",
    targetIsChinese: true,
  },
  {
    id: "ja-zh",
    label: "日文 → 中文",
    sourceLabel: "日文",
    targetLabel: "自然流畅的简体中文",
    targetIsChinese: true,
  },
  {
    id: "fr-zh",
    label: "法文 → 中文",
    sourceLabel: "法文",
    targetLabel: "自然流畅的简体中文",
    targetIsChinese: true,
  },
  {
    id: "ko-zh",
    label: "韩文 → 中文",
    sourceLabel: "韩文",
    targetLabel: "自然流畅的简体中文",
    targetIsChinese: true,
  },
  {
    id: "es-zh",
    label: "西班牙文 → 中文",
    sourceLabel: "西班牙文",
    targetLabel: "自然流畅的简体中文",
    targetIsChinese: true,
  },
  {
    id: "zh-en",
    label: "中文 → 英文",
    sourceLabel: "中文",
    targetLabel: "natural, idiomatic English",
    targetIsChinese: false,
  },
  {
    id: "off",
    label: "关闭",
    sourceLabel: "",
    targetLabel: "",
    targetIsChinese: false,
  },
];

export function getTranslationPairPreset(
  id?: TranslationPairId
): TranslationPairPreset {
  return (
    TRANSLATION_PAIR_PRESETS.find((p) => p.id === id) ??
    TRANSLATION_PAIR_PRESETS[0]
  );
}

export const SYSTEM_TTS_VOICES: Array<{ value: string; label: string }> = [
  { value: "Tingting", label: "婷婷（普通话女声）" },
  { value: "Meijia", label: "美佳（台湾女声）" },
  { value: "Sinji", label: "善怡（粤语女声）" },
  { value: "Flo (中文（中国大陆）)", label: "清禾（柔和女声）" },
  { value: "Sandy (中文（中国大陆）)", label: "晴岚（清亮女声）" },
  { value: "Shelley (中文（中国大陆）)", label: "疏影（知性女声）" },
  { value: "Grandma (中文（中国大陆）)", label: "温润（叙事女声）" },
  { value: "Eddy (中文（中国大陆）)", label: "言川（沉稳男声）" },
  { value: "Reed (中文（中国大陆）)", label: "远山（醇厚男声）" },
  { value: "Rocko (中文（中国大陆）)", label: "明朗（青年男声）" },
  { value: "Grandpa (中文（中国大陆）)", label: "松柏（浑厚男声）" },
  { value: "Shelley (中文（台湾）)", label: "知行（台湾女声）" },
  { value: "Eddy (中文（台湾）)", label: "志明（台湾男声）" },
  { value: "Samantha", label: "Samantha（美式英语）" },
  { value: "Daniel", label: "Daniel（英式英语）" },
  { value: "Kyoko", label: "Kyoko（日语女声）" },
];

export interface CloudTtsPreset {
  id: CloudTtsProviderId;
  label: string;
  pillLabel: string;
  protocol:
    | "xiaomi-mimo"
    | "openai-speech"
    | "doubao"
    | "deepseek"
    | "qwen-dashscope"
    | "minimax"
    | "elevenlabs"
    | "fish-audio";
  baseUrl: string;
  defaultModel: string;
  models: string[];
  voices: Array<{ value: string; label: string }>;
  description: string;
  requiresKey?: boolean;
  hideModelField?: boolean;
  applyUrl?: string;
}

export const CLOUD_TTS_PRESETS: CloudTtsPreset[] = [
  {
    id: "doubao-tts",
    label: "豆包语音 TTS (火山引擎 V3)",
    pillLabel: "豆包语音",
    protocol: "doubao",
    baseUrl: "https://openspeech.bytedance.com/api/v3/tts/unidirectional",
    defaultModel: "seed-tts-2.0",
    models: ["seed-tts-2.0", "volc.service_type.10029", "seed-tts-1.1"],
    voices: [
      { value: "zh_female_vv_uranus_bigtts", label: "Vivi 2.0" },
      { value: "zh_male_liufei_uranus_bigtts", label: "刘飞 2.0" },
      { value: "zh_female_xiaohe_uranus_bigtts", label: "小何 2.0" },
      { value: "zh_male_yunzhou_uranus_bigtts", label: "云舟 2.0" },
      { value: "zh_male_xiaotian_uranus_bigtts", label: "小天 2.0" },
      { value: "zh_male_shenyeboke_uranus_bigtts", label: "深夜播客 2.0" },
      { value: "zh_male_youyoujunzi_uranus_bigtts", label: "悠悠君子 2.0" },
      { value: "zh_female_sisi_uranus_bigtts", label: "爽快思思 2.0" },
      { value: "zh_female_cancan_uranus_bigtts", label: "知性灿灿 2.0" },
      { value: "en_male_tim_uranus_bigtts", label: "Tim" },
      { value: "en_female_dacey_uranus_bigtts", label: "Dacey" },
    ],
    description:
      "中文自然度高，支持复刻音色和原生变速。支持直接填火山 API Key 或「AppID:AccessToken」格式；填过豆包 ASR 可留空复用。",
    requiresKey: true,
    applyUrl: "https://console.volcengine.com/speech/app",
  },
  {
    id: "qwen-tts",
    label: "通义千问 Qwen-TTS (DashScope)",
    pillLabel: "通义 Qwen-TTS",
    protocol: "qwen-dashscope",
    baseUrl:
      "https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation",
    defaultModel: "qwen3-tts-flash",
    models: ["qwen3-tts-flash", "qwen-tts"],
    voices: [
      { value: "Cherry", label: "芊悦 Cherry" },
      { value: "Ethan", label: "晨熙 Ethan" },
      { value: "Chelsie", label: "千雪 Chelsie" },
      { value: "Serena", label: "苏瑶 Serena" },
      { value: "Dylan", label: "晓东 Dylan" },
      { value: "Jada", label: "阿珍 Jada" },
      { value: "Sunny", label: "晴儿 Sunny" },
    ],
    description:
      "阿里云百炼，音质清晰，与通义千问共用 Key。朗读时文字会发送到 通义 Qwen-TTS。",
    requiresKey: true,
    applyUrl: "https://bailian.console.aliyun.com/",
  },
  {
    id: "minimax-tts",
    label: "MiniMax 语音 (speech-02 / 2.6)",
    pillLabel: "MiniMax",
    protocol: "minimax",
    baseUrl: "https://api.minimaxi.com/v1",
    defaultModel: "speech-02-hd",
    models: ["speech-02-hd", "speech-02-turbo", "speech-2.6-hd"],
    voices: [
      { value: "male-qn-qingse", label: "青涩青年" },
      { value: "female-shaonv", label: "少女音色" },
      { value: "male-qn-jingying", label: "精英青年" },
      { value: "female-yujie", label: "御姐音色" },
      { value: "presenter_male", label: "男性主持人" },
      { value: "presenter_female", label: "女性主持人" },
      { value: "audiobook_male_1", label: "有声书男声" },
      { value: "audiobook_female_1", label: "有声书女声" },
    ],
    description:
      "Speech 02 / 2.6，韵律自然，长文本播客朗读表现力极强，支持中英日多语种。",
    requiresKey: true,
    applyUrl: "https://platform.minimaxi.com/",
  },
  {
    id: "siliconflow-tts",
    label: "硅基流动 CosyVoice2 / MOSS",
    pillLabel: "硅基流动",
    protocol: "openai-speech",
    baseUrl: "https://api.siliconflow.cn/v1",
    defaultModel: "FunAudioLLM/CosyVoice2-0.5B",
    models: ["FunAudioLLM/CosyVoice2-0.5B", "fnlp/MOSS-TTSD-v0.5"],
    voices: [
      { value: "FunAudioLLM/CosyVoice2-0.5B:anna", label: "Anna（沉稳女声）" },
      { value: "FunAudioLLM/CosyVoice2-0.5B:alex", label: "Alex（沉稳男声）" },
      { value: "FunAudioLLM/CosyVoice2-0.5B:bella", label: "Bella（激情女声）" },
      { value: "FunAudioLLM/CosyVoice2-0.5B:benjamin", label: "Benjamin（低沉男声）" },
      { value: "FunAudioLLM/CosyVoice2-0.5B:claire", label: "Claire（温柔女声）" },
      { value: "FunAudioLLM/CosyVoice2-0.5B:charles", label: "Charles（磁性男声）" },
      { value: "FunAudioLLM/CosyVoice2-0.5B:diana", label: "Diana（欢快女声）" },
      { value: "FunAudioLLM/CosyVoice2-0.5B:david", label: "David（欢快男声）" },
    ],
    description:
      "CosyVoice2 / MOSS，价格低，与硅基流动共用 Key。朗读时文字会发送到 硅基流动。",
    requiresKey: true,
    applyUrl: "https://cloud.siliconflow.cn/account/ak",
  },
  {
    id: "stepfun-tts",
    label: "阶跃星辰 Step-TTS",
    pillLabel: "阶跃星辰",
    protocol: "openai-speech",
    baseUrl: "https://api.stepfun.com/v1",
    defaultModel: "step-tts-mini",
    models: ["step-tts-mini", "step-tts-vivid"],
    voices: [
      { value: "cixingnansheng", label: "磁性男声" },
      { value: "wenrounvsheng", label: "温柔女声" },
      { value: "ganliannvsheng", label: "干练女声" },
      { value: "qingchunshaonv", label: "青春少女" },
    ],
    description: "阶跃星辰语音合成接口，兼容标准 OpenAI Speech 协议，中文口语自然流畅。",
    requiresKey: true,
    applyUrl: "https://platform.stepfun.com/interface-key",
  },
  {
    id: "openai-tts",
    label: "OpenAI 兼容 TTS (gpt-4o-mini-tts / tts-1)",
    pillLabel: "OpenAI",
    protocol: "openai-speech",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini-tts",
    models: ["gpt-4o-mini-tts", "tts-1", "tts-1-hd"],
    voices: [
      { value: "alloy", label: "Alloy" },
      { value: "ash", label: "Ash" },
      { value: "coral", label: "Coral" },
      { value: "echo", label: "Echo" },
      { value: "nova", label: "Nova" },
      { value: "onyx", label: "Onyx" },
      { value: "sage", label: "Sage" },
      { value: "shimmer", label: "Shimmer" },
    ],
    description: "官方语音接口，与 OpenAI 模型共用 Key。朗读时文字会发送到 OpenAI。",
    requiresKey: true,
    applyUrl: "https://platform.openai.com/api-keys",
  },
  {
    id: "elevenlabs-tts",
    label: "ElevenLabs (Multilingual v2)",
    pillLabel: "ElevenLabs",
    protocol: "elevenlabs",
    baseUrl: "https://api.elevenlabs.io/v1",
    defaultModel: "eleven_multilingual_v2",
    models: ["eleven_multilingual_v2", "eleven_flash_v2_5", "eleven_turbo_v2_5"],
    voices: [
      { value: "JBFqnCBsd6RMkjVDRZzb", label: "George" },
      { value: "21m00Tcm4TlvDq8ikWAM", label: "Rachel" },
      { value: "EXAVITQu4vr4xnSDxMaL", label: "Sarah" },
      { value: "pNInz6obpgDQGcFmaJgB", label: "Adam" },
      { value: "Xb7hH8MSUJpSbSDYk0k2", label: "Alice" },
    ],
    description: "多语种拟真语音，英文表现突出。朗读时文字会发送到 ElevenLabs。",
    requiresKey: true,
    applyUrl: "https://elevenlabs.io/app/settings/api-keys",
  },
  {
    id: "fish-audio-tts",
    label: "Fish Audio 云端语音",
    pillLabel: "Fish Audio",
    protocol: "fish-audio",
    baseUrl: "https://api.fish.audio/v1",
    defaultModel: "speech-1.6",
    models: ["speech-1.6", "speech-1.5", "s1"],
    voices: [
      { value: "7f92f8afb8ec43bf81429cc1c9199cb1", label: "知性中文女声" },
      { value: "54a5170264694bfc8e9ad98df7bd89c3", label: "沉稳中文男声" },
      { value: "802e3bc2b27e49c2995d23ef70e6ac89", label: "清晰播报男声" },
    ],
    description: "Fish Audio 云端 TTS 接口，支持社区海量音色 ID（可在「自定义音色」粘贴模型 ID）。",
    requiresKey: true,
    applyUrl: "https://fish.audio/go-api/",
  },
  {
    id: "xiaomi-mimo",
    label: "小米 MiMo 大模型 (mimo-v2.5-tts)",
    pillLabel: "小米 MiMo",
    protocol: "xiaomi-mimo",
    baseUrl: "https://token-plan-cn.xiaomimimo.com/v1",
    defaultModel: "mimo-v2.5-tts",
    models: [
      "mimo-v2.5-tts",
      "mimo-v2.5-tts-voicedesign",
      "mimo-v2.5-tts-voiceclone",
    ],
    voices: [
      { value: "mimo_default", label: "默认" },
      { value: "冰糖", label: "冰糖" },
      { value: "茉莉", label: "茉莉" },
      { value: "苏打", label: "苏打" },
      { value: "白桦", label: "白桦" },
      { value: "Mia", label: "Mia" },
      { value: "Chloe", label: "Chloe" },
      { value: "Milo", label: "Milo" },
      { value: "Dean", label: "Dean" },
    ],
    description: "自然播客语调，与 AI 模型共用 Key。朗读时文字会发送到 小米 MiMo。",
    requiresKey: true,
    applyUrl: "https://platform.xiaomimimo.com/",
  },
  {
    id: "deepseek-tts",
    label: "DeepSeek 语音合成",
    pillLabel: "DeepSeek",
    protocol: "deepseek",
    baseUrl: "https://api.deepseek.com",
    defaultModel: "",
    models: [],
    voices: [
      { value: "stella", label: "Stella (女声)" },
      { value: "tide", label: "Tide (男声)" },
    ],
    description:
      "两种音色，中英文都能读，与 AI 模型共用 Key。朗读时文字会发送到 DeepSeek。",
    requiresKey: true,
    hideModelField: true,
    applyUrl: "https://platform.deepseek.com/api_keys",
  },
  {
    id: "edge-tts",
    label: "Edge 在线语音（免 Key）",
    pillLabel: "Edge 在线语音",
    protocol: "openai-speech",
    baseUrl: "https://speech.platform.bing.com",
    defaultModel: "edge-neural",
    models: ["edge-neural"],
    voices: [
      { value: "zh-CN-YunxiNeural", label: "云希（男声）" },
      { value: "zh-CN-XiaoxiaoNeural", label: "晓晓（女声）" },
      { value: "zh-CN-YunjianNeural", label: "云健（播音）" },
      { value: "zh-CN-XiaoyiNeural", label: "晓伊（温和）" },
      { value: "zh-CN-YunyangNeural", label: "云扬（新闻）" },
      { value: "zh-TW-HsiaoChenNeural", label: "晓臻（台湾）" },
      { value: "zh-HK-HiuMaanNeural", label: "晓曼（粤语）" },
      { value: "en-US-AndrewMultilingualNeural", label: "Andrew" },
      { value: "en-US-EmmaMultilingualNeural", label: "Emma" },
    ],
    description: "无需 API Key，内置直连微软 Edge 神经网络语音，高峰期可能限流。朗读时文字会发送到 Edge 在线语音。",
    requiresKey: false,
    hideModelField: true,
  },
];

export function migrateLegacyCloudTtsSettings<
  T extends Pick<
    AppSettings,
    "cloudTtsProvider" | "cloudTtsBaseUrl" | "cloudTtsModel" | "cloudTtsVoice"
  >
>(settings: T): T {
  let nextBaseUrl = settings.cloudTtsBaseUrl;
  let nextModel = settings.cloudTtsModel;
  let nextVoice = settings.cloudTtsVoice;

  if (settings.cloudTtsProvider === "deepseek-tts") {
    if (
      !nextBaseUrl ||
      nextBaseUrl === "https://api.siliconflow.cn/v1"
    ) {
      nextBaseUrl = "https://api.deepseek.com";
    }
    if (nextModel === "FunAudioLLM/CosyVoice2-0.5B") {
      nextModel = "";
    }
    if (
      !nextVoice ||
      nextVoice.startsWith("FunAudioLLM/") ||
      ["alloy", "nova", "echo"].includes(nextVoice)
    ) {
      nextVoice = "stella";
    }
  } else if (settings.cloudTtsProvider === "minimax-tts") {
    if (nextBaseUrl === "https://api.minimax.chat/v1/t2a_v2") {
      nextBaseUrl = "https://api.minimaxi.com/v1";
    }
  } else if (settings.cloudTtsProvider === "xiaomi-mimo") {
    if (nextBaseUrl === "https://api.xiaomimimo.com/v1") {
      nextBaseUrl = "https://token-plan-cn.xiaomimimo.com/v1";
    }
  }

  if (
    nextBaseUrl === settings.cloudTtsBaseUrl &&
    nextModel === settings.cloudTtsModel &&
    nextVoice === settings.cloudTtsVoice
  ) {
    return settings;
  }
  return {
    ...settings,
    cloudTtsBaseUrl: nextBaseUrl,
    cloudTtsModel: nextModel,
    cloudTtsVoice: nextVoice,
  };
}

export const LOCAL_TTS_MODEL_CATALOG: Omit<
  LocalTtsModel,
  "installed" | "localPath"
>[] = [
  {
    id: "kokoro-82m",
    name: "Kokoro-82M（超轻量高拟真 · 推荐）",
    engine: "kokoro",
    repoId: "hexgrad/Kokoro-82M",
    sizeLabel: "330 MB",
    description: "仅 82M 参数的高自然度开源 TTS，支持中英日多音色与本地 OpenAI 兼容服务（如 Kokoro-FastAPI）",
    defaultBaseUrl: "http://127.0.0.1:8880/v1",
    voices: [
      { value: "zf_xiaobei", label: "小北（女声）" },
      { value: "zf_xiaoni", label: "小妮（女声）" },
      { value: "zf_xiaoxiao", label: "晓晓（女声）" },
      { value: "zm_yunjian", label: "云健（男声）" },
      { value: "zm_yunxi", label: "云希（男声）" },
      { value: "af_heart", label: "Heart（英文女声）" },
    ],
  },
  {
    id: "cosyvoice2-0.5b",
    name: "CosyVoice2-0.5B（阿里开源中英双语）",
    engine: "cosyvoice",
    repoId: "FunAudioLLM/CosyVoice2-0.5B",
    sizeLabel: "1.2 GB",
    description: "阿里通义实验室开源低延迟流式语音模型，中英混合自然度极高",
    defaultBaseUrl: "http://127.0.0.1:8000/v1",
    voices: [
      { value: "中文女", label: "中文女声" },
      { value: "中文男", label: "中文男声" },
      { value: "英文女", label: "英文女声" },
      { value: "粤语女", label: "粤语女声" },
    ],
  },
  {
    id: "chattts-local",
    name: "ChatTTS（对话播客自然停顿）",
    engine: "chattts",
    repoId: "2Noise/ChatTTS",
    sizeLabel: "1.1 GB",
    description: "专为对话与播客场景优化，支持自然口语节奏、停顿与语气词",
    defaultBaseUrl: "http://127.0.0.1:8000/v1",
    voices: [
      { value: "seed_2", label: "知性女声 (Seed 2)" },
      { value: "seed_11", label: "温润男声 (Seed 11)" },
      { value: "seed_2222", label: "自然播报 (Seed 2222)" },
    ],
  },
  {
    id: "fish-speech-1.5",
    name: "Fish Speech 1.5（多语种高表现力）",
    engine: "fish-speech",
    repoId: "fishaudio/fish-speech-1.5",
    sizeLabel: "1.5 GB",
    description: "新一代开源多语种语音合成，支持零样本声音克隆与中英日韩切换",
    defaultBaseUrl: "http://127.0.0.1:8080/v1",
    voices: [
      { value: "default", label: "默认音色" },
      { value: "female", label: "标准女声" },
      { value: "male", label: "标准男声" },
    ],
  },
  {
    id: "sherpa-onnx-vits-zh",
    name: "Sherpa-ONNX VITS 中文（纯 CPU 极速）",
    engine: "sherpa-onnx",
    repoId: "csukuangfj/vits-melo-tts-zh_en",
    sizeLabel: "180 MB",
    description: "超轻量纯 CPU 实时离线推理，支持中英混读，无 GPU 也能毫秒级出声",
    defaultBaseUrl: "http://127.0.0.1:8000/v1",
    voices: [
      { value: "0", label: "标准女声 (ID 0)" },
      { value: "1", label: "温和女声 (ID 1)" },
    ],
  },
  {
    id: "mimo-audio-7b-instruct",
    name: "小米 MiMo-Audio-7B-Instruct（开源大模型）",
    engine: "mimo-audio",
    repoId: "XiaomiMiMo/MiMo-Audio-7B-Instruct",
    sizeLabel: "14.2 GB",
    description: "支持 Instruct-TTS 情感/语气指令、中英双语与多方言本地离线合成",
    defaultBaseUrl: "http://127.0.0.1:8000/v1",
    voices: [
      { value: "冰糖", label: "冰糖（女声）" },
      { value: "茉莉", label: "茉莉（播报）" },
      { value: "Mia", label: "Mia（双语）" },
    ],
  },
  {
    id: "mimo-audio-tokenizer",
    name: "小米 MiMo-Audio-Tokenizer（音频分词器）",
    engine: "mimo-audio",
    repoId: "XiaomiMiMo/MiMo-Audio-Tokenizer",
    sizeLabel: "2.4 GB",
    description: "25Hz 8 层 RVQ 语音重建分词器，本地运行 MiMo-Audio 必装组件",
  },
];

export function getCloudTtsPreset(id: CloudTtsProviderId | string): CloudTtsPreset {
  const normalized = id === "xiaomi-mimo-cn" ? "xiaomi-mimo" : id;
  return (
    CLOUD_TTS_PRESETS.find((p) => p.id === normalized) ??
    CLOUD_TTS_PRESETS.find((p) => p.id === "doubao-tts") ??
    CLOUD_TTS_PRESETS[0]
  );
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  theme: "light",
  autoPlayNext: true,
  cacheLimitMb: 5120,
  proxyMode: "system",
  proxyUrl: "http://127.0.0.1:7890",
  biliLoggedIn: false,
  llmProvider: "deepseek",
  llmModel: "deepseek-chat",
  llmBaseUrl: "https://api.deepseek.com/v1",
  llmChatProvider: "default",
  llmChatModel: "",
  llmNotesProvider: "default",
  llmNotesModel: "",
  llmGuideProvider: "default",
  llmGuideModel: "",
  llmChaptersProvider: "default",
  llmChaptersModel: "",
  llmTranslateProvider: "default",
  llmTranslateModel: "",
  translationStyle: "fast",
  refineConcurrency: 0,
  refineThinking: "auto",
  localAiConfigs: {
    codex: getDefaultLocalAiCliConfig("codex"),
    "claude-code": getDefaultLocalAiCliConfig("claude-code"),
    antigravity: getDefaultLocalAiCliConfig("antigravity"),
  },
  asrEngine: "local",
  cloudAsrProvider: "doubao",
  cloudAsrBaseUrl: "https://openspeech.bytedance.com/api/v3",
  cloudAsrModel: "volc.bigasr.auc_turbo",
  localAsrModelId: "qwen3-asr-0.6b",
  asrAlign: true,
  dismissedExternalModels: [],
  guideTemplate: "deep",
  customGuidePrompt: "",
  translationPair: "auto-zh",
  subtitleDisplayMode: "bilingual",
  subtitleZhFontSize: 100,
  subtitleOrigFontSize: 100,
  subtitleFontFamily: "system",
  videoSubtitleStyle: "translucent",
  subtitleShowNextAudioLine: false,
  subtitleOverlayX: 50,
  subtitleOverlayY: 84,
  subscriptionFolders: [],
  sidebarPinnedIds: [],
  sidebarMutedIds: [],
  sidebarManualOrder: {},
  uiLanguage: "system",
  showYoutubeSubscribeButton: false,
  showRecommendations: true,
  keepOriginalShowNames: false,
  autoDownloadUpdates: true,
  updateChannel: "stable",
  otaRepo: "luqiming19820311/Arbok1",
  ttsEngine: "local",
  cloudTtsProvider: "doubao-tts",
  cloudTtsModel: "seed-tts-2.0",
  cloudTtsBaseUrl: "https://openspeech.bytedance.com/api/v3/tts/unidirectional",
  cloudTtsVoice: "zh_female_vv_uranus_bigtts",
  localTtsBaseUrl: "http://127.0.0.1:8000/v1",
  localTtsModelId: "system-enhanced",
  localTtsVoice: "Tingting",
  localTtsVoiceStyle: "用自然、沉稳的播客主持人口吻朗读",
  ttsSpeed: 1,
};

export function getLlmPreset(id: LlmProviderId): LlmProviderPreset {
  return (
    LLM_PROVIDER_PRESETS.find((p) => p.id === id) ?? LLM_PROVIDER_PRESETS[0]
  );
}

export function getCloudAsrPreset(id: CloudAsrProviderId): CloudAsrPreset {
  return (
    CLOUD_ASR_PRESETS.find((p) => p.id === id) ?? CLOUD_ASR_PRESETS[0]
  );
}
