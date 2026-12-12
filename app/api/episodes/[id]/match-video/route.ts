import { NextResponse } from "next/server";
import {
  clearPodcastVideoCaches,
  enrichPodcastEpisodesWithYouTubeVideos,
} from "@/lib/server/adapters/podcast-video";
import {
  getEpisodeById,
  listEpisodes,
  listSubscriptions,
  updateEpisodeFields,
} from "@/lib/server/db";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const body = (await request.json().catch(() => ({}))) as { force?: boolean };
    if (body?.force) {
      clearPodcastVideoCaches();
    }
    const ep = getEpisodeById(id);
    if (!ep) {
      return NextResponse.json({ error: "未找到该单集" }, { status: 404 });
    }
    if (ep.platform !== "podcast" && ep.platform !== "xiaoyuzhou") {
      return NextResponse.json({ matchedCount: 0, episode: ep, updatedEpisodes: [] });
    }
    if (ep.videoUrl) {
      return NextResponse.json({ matchedCount: 0, episode: ep, updatedEpisodes: [] });
    }

    const sub = ep.subId
      ? listSubscriptions().find((s) => s.id === ep.subId)
      : undefined;
    const siblings = ep.subId
      ? listEpisodes()
          .filter((item) => item.subId === ep.subId && !item.videoUrl)
          .slice(0, 40)
      : [ep];
    const batch = siblings.some((item) => item.id === ep.id)
      ? siblings
      : [ep, ...siblings];

    const matchedCount = await enrichPodcastEpisodesWithYouTubeVideos(
      sub?.name ?? ep.channel,
      batch,
      { sourceUrl: sub?.sourceUrl ?? ep.pageUrl }
    );

    const updatedEpisodes = [];
    for (const item of batch) {
      if (!item.videoUrl) continue;
      updateEpisodeFields(item.id, {
        videoUrl: item.videoUrl,
        mediaType: "video",
        coverUrl: item.coverUrl,
        durationSec: item.durationSec,
      });
      const fresh = getEpisodeById(item.id);
      if (fresh) updatedEpisodes.push(fresh);
    }

    const latest = getEpisodeById(ep.id) ?? ep;
    return NextResponse.json({
      matchedCount,
      episode: latest,
      updatedEpisodes,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "视频匹配失败" },
      { status: 500 }
    );
  }
}
