import { supabase } from "./supabase.js";
import {
  fetchVideoMetricsBatch,
  getDateRange90Days,
  type VideoMetricsInfo,
} from "../youtubeAnalytics.js";

const CACHE_MS = 24 * 60 * 60 * 1000;
const BATCH_SIZE = 50;

function isFresh(value: unknown, start: string, end: string): value is VideoMetricsInfo {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<VideoMetricsInfo>;
  const age = Date.now() - Date.parse(v.fetchedAt ?? "");
  const fields = ["views", "avgDuration", "averageViewPercentage", "engagedViews",
    "subscribersGained", "likes", "comments", "shares"] as const;
  return v.periodStart === start && v.periodEnd === end &&
    Number.isFinite(age) && age >= 0 && age < CACHE_MS &&
    fields.every((key) => v[key] === null || (typeof v[key] === "number" && Number.isFinite(v[key])));
}

/** Reuse the last 90-day report for the same user, channel and date window. */
export async function getVideoAuditMetrics(
  userId: string, channelId: string, videoIds: string[], accessToken: string,
): Promise<Record<string, VideoMetricsInfo>> {
  const ids = [...new Set(videoIds)];
  const { startDate, endDate } = getDateRange90Days();
  const result: Record<string, VideoMetricsInfo> = {};
  for (let offset = 0; offset < ids.length; offset += BATCH_SIZE) {
    const batch = ids.slice(offset, offset + BATCH_SIZE);
    let cacheAvailable = true;
    try {
      const { data, error } = await supabase.from("video_analytics")
        .select("video_id,audit_metrics").eq("user_id", userId)
        .eq("channel_id", channelId).in("video_id", batch);
      cacheAvailable = !error;
      if (!error) {
        for (const row of data ?? []) {
          if (isFresh(row.audit_metrics, startDate, endDate)) result[row.video_id] = row.audit_metrics;
        }
      }
    } catch {
      cacheAvailable = false;
    }
    const missing = batch.filter((id) => !result[id]);
    if (!missing.length) continue;
    const fresh = await fetchVideoMetricsBatch(missing, accessToken, channelId);
    Object.assign(result, fresh);
    if (!cacheAvailable) continue; // Migration may not yet be applied.
    // Only update existing synchronized video rows.
    for (let i = 0; i < missing.length; i += 10) {
      await Promise.all(missing.slice(i, i + 10).map(async (id) => {
        if (!fresh[id]) return;
        try {
          const { error: writeError } = await supabase.from("video_analytics")
            .update({ audit_metrics: fresh[id] }).eq("user_id", userId)
            .eq("channel_id", channelId).eq("video_id", id);
          if (writeError) console.warn("[NERRA] Cache des métriques d'audit indisponible.");
        } catch {
          console.warn("[NERRA] Cache des métriques d'audit indisponible.");
        }
      }));
    }
  }
  return result;
}
