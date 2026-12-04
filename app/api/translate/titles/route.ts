import crypto from "node:crypto";
import { getTrCache, setTrCache, updateEpisodeTitleZh } from "@/lib/server/db";
import { proxyFetch } from "@/lib/server/proxy";

interface TitleItem {
  text: string;
  episodeId?: string;
}

function makeCacheKey(targetLang: string, text: string): string {
  return crypto
    .createHash("sha256")
    .update(`${targetLang}|${text.trim()}`)
    .digest("hex")
    .slice(0, 24);
}

async function googleTranslateSingle(
  text: string,
  targetLang: string
): Promise<string> {
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(
    targetLang
  )}&dt=t&q=${encodeURIComponent(text)}`;
  const res = await proxyFetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`Google translate HTTP ${res.status}`);
  }
  const data = (await res.json()) as [Array<[string, ...unknown[]]>];
  const sentences = Array.isArray(data?.[0]) ? data[0] : [];
  return sentences
    .map((s) => (typeof s?.[0] === "string" ? s[0] : ""))
    .join("")
    .trim();
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      items?: Array<string | TitleItem>;
      targetLang?: string;
    };
    const targetLang = body.targetLang?.trim() || "zh-CN";
    const rawItems = Array.isArray(body.items) ? body.items.slice(0, 60) : [];
    if (rawItems.length === 0) {
      return Response.json({ translations: {} });
    }

    const normalized: TitleItem[] = rawItems
      .map((item) =>
        typeof item === "string"
          ? { text: item.trim() }
          : { text: (item.text ?? "").trim(), episodeId: item.episodeId }
      )
      .filter((item) => item.text.length > 0);

    const translations: Record<string, string> = {};
    const misses: TitleItem[] = [];

    for (const item of normalized) {
      const cacheKey = makeCacheKey(targetLang, item.text);
      const cached = getTrCache(cacheKey);
      if (cached) {
        translations[item.text] = cached;
        if (item.episodeId) {
          updateEpisodeTitleZh(item.episodeId, cached);
        }
      } else if (!misses.some((m) => m.text === item.text)) {
        misses.push(item);
      }
    }

    if (misses.length > 0) {
      // Batch translate with numbered anchors to minimize network round-trips
      const batchInput = misses.map((m, i) => `[${i}] ${m.text}`).join("\n");
      let parsedBatch = false;
      try {
        const joinedOut = await googleTranslateSingle(batchInput, targetLang);
        const lines = joinedOut.split(/\r?\n/);
        const byIdx = new Map<number, string>();
        for (const line of lines) {
          const match = line.trim().match(/^\[(\d+)\]\s*(.+)$/);
          if (match) {
            byIdx.set(Number.parseInt(match[1], 10), match[2].trim());
          }
        }
        if (byIdx.size === misses.length) {
          parsedBatch = true;
          misses.forEach((item, idx) => {
            const zh = byIdx.get(idx);
            if (zh) {
              translations[item.text] = zh;
              setTrCache(makeCacheKey(targetLang, item.text), zh);
              if (item.episodeId) updateEpisodeTitleZh(item.episodeId, zh);
            }
          });
        }
      } catch {
        // Fallback to single requests below
      }

      if (!parsedBatch) {
        for (const item of misses.slice(0, 12)) {
          try {
            const zh = await googleTranslateSingle(item.text, targetLang);
            if (zh) {
              translations[item.text] = zh;
              setTrCache(makeCacheKey(targetLang, item.text), zh);
              if (item.episodeId) updateEpisodeTitleZh(item.episodeId, zh);
            }
          } catch {
            // Skip failed item gracefully
          }
        }
      }
    }

    return Response.json({ translations });
  } catch (err) {
    return Response.json(
      {
        error: err instanceof Error ? err.message : "标题翻译失败",
        translations: {},
      },
      { status: 500 }
    );
  }
}
