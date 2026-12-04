const CJK_RE = /[\u4e00-\u9fff\u3400-\u4dbf]/g;
const LATIN_RE = /[A-Za-z]/g;
const PURE_TRANSLITERATION_RE = /^[\u4e00-\u9fff]{1,8}(?:·[\u4e00-\u9fff]{1,8})+$/;

export const CURATED_SHOW_ZH: Record<string, string> = {
  "lenny's podcast": "Lenny 的产品播客",
  "lex fridman podcast": "Lex Fridman 深度访谈",
  "lex fridman": "Lex Fridman 深度访谈",
  "dwarkesh podcast": "Dwarkesh 深度访谈",
  "no priors": "No Priors · AI 前沿播客",
  "no priors: artificial intelligence | technology | startups": "No Priors · AI 前沿播客",
  "the cognitive revolution": "认知革命 · AI 技术播客",
  "latent space": "潜在空间 · AI 工程播客",
  "latent space: the ai engineer podcast": "潜在空间 · AI 工程播客",
  "all-in podcast": "All-In 科技创投播客",
  "hard fork": "硬分叉 · 纽约时报科技播客",
  "y combinator": "Y Combinator 创业课",
  "a16z": "a16z 科技创投",
  "a16z podcast": "a16z 科技创投播客",
  "acquired": "商业史 · Acquired",
  "huberman lab": "胡伯曼神经科学实验室",
  "the diary of a ceo": "CEO 日记",
  "diary of a ceo": "CEO 日记",
  "20vc": "20VC 风险投资访谈",
  "bg2pod": "BG2 科技投资播客",
  "the vergecast": "Verge 科技播客",
  "waveform": "MKBHD 科技播客",
  "andrej karpathy": "Andrej Karpathy AI 公开课",
  "3blue1brown": "3Blue1Brown 数学可视化",
  "fireship": "Fireship 极速开发",
  "openai": "OpenAI 官方频道",
  "anthropic": "Anthropic 官方频道",
  "google deepmind": "Google DeepMind",
};

export function isMostlyChinese(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  const cjk = (trimmed.match(CJK_RE) ?? []).length;
  const latin = (trimmed.match(LATIN_RE) ?? []).length;
  if (cjk === 0) return false;
  const total = cjk + latin;
  if (total === 0) return true;
  return cjk / total >= 0.25;
}

export function needsChineseTranslation(text: string | undefined): boolean {
  if (!text) return false;
  const trimmed = text.trim();
  if (trimmed.length < 3) return false;
  const latin = (trimmed.match(LATIN_RE) ?? []).length;
  if (latin < 3) return false;
  return !isMostlyChinese(trimmed);
}

export function isPureTransliteration(zh: string): boolean {
  return PURE_TRANSLITERATION_RE.test(zh.trim());
}

export function resolveShowDisplayName(
  originalName: string,
  options: {
    keepOriginal: boolean;
    translatedMap?: Record<string, string>;
    userRenamed?: boolean;
  }
): string {
  const trimmed = originalName.trim();
  if (!trimmed) return originalName;
  if (options.userRenamed || options.keepOriginal || isMostlyChinese(trimmed)) {
    return trimmed;
  }
  const key = trimmed.toLowerCase();
  if (CURATED_SHOW_ZH[key]) {
    return CURATED_SHOW_ZH[key];
  }
  const translated = options.translatedMap?.[trimmed]?.trim();
  if (translated && translated !== trimmed && !isPureTransliteration(translated)) {
    return translated;
  }
  return trimmed;
}
