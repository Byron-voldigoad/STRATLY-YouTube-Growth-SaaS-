import type { ProcessedVideo } from "../videoProcessor.js";
import type { VideoMetricsInfo } from "../youtubeAnalytics.js";

export type AuditFormat = "short" | "long" | "unknown";
export type EvidenceLevel = "strong" | "promising" | "insufficient";

export interface AuditEvidence {
  video: ProcessedVideo;
  format: AuditFormat;
  level: EvidenceLevel;
  analytics: VideoMetricsInfo | undefined;
  score: number;
}

/** Heuristic prioritisation, not a statistical significance test. */
export function rankAuditEvidence(
  videos: ProcessedVideo[],
  metrics: Record<string, VideoMetricsInfo>,
  formats: Record<string, AuditFormat> = {},
): AuditEvidence[] {
  return videos.map((video): AuditEvidence => {
    const analytics = metrics[video.videoId];
    const views = analytics?.views ?? null;
    const engaged = analytics?.engagedViews ?? null;
    const retention = analytics?.averageViewPercentage ?? null;
    const subscribers = analytics?.subscribersGained ?? null;
    const format = formats[video.videoId] ?? "unknown";
    const hasAttention = retention !== null || engaged !== null;
    const level: EvidenceLevel = views !== null && views >= 500 && hasAttention && format !== "unknown"
      ? "strong"
      : (views !== null && views >= 50 && hasAttention ? "promising" : "insufficient");
    // Period metrics only. Lifetime averages cannot establish recent momentum.
    const score = views === null ? 0 :
      Math.log1p(Math.max(0, views)) +
      Math.log1p(Math.max(0, engaged ?? 0)) * 0.35 +
      Math.min(150, Math.max(0, retention ?? 0)) / 100 +
      Math.log1p(Math.max(0, subscribers ?? 0)) * 0.5;
    return { video, format, level, analytics, score };
  }).sort((a, b) =>
    ({ strong: 2, promising: 1, insufficient: 0 }[b.level] -
      { strong: 2, promising: 1, insufficient: 0 }[a.level]) ||
    b.score - a.score || a.video.videoId.localeCompare(b.video.videoId));
}

export function formatAuditEvidence(e: AuditEvidence): string {
  const a = e.analytics;
  const metric = (v: number | null | undefined) => v == null ? "indisponible" : v;
  return JSON.stringify({
    titre: e.video.title, format: e.format, niveau: e.level,
    joursDepuisPublication: e.video.daysSincePublished,
    vuesCumulees: e.video.viewCount,
    periode: a ? [a.periodStart, a.periodEnd] : null,
    vuesPeriode: metric(a?.views), vuesEngagees: metric(a?.engagedViews),
    pourcentageMoyenRegarde: metric(a?.averageViewPercentage),
    dureeMoyenneSecondes: metric(a?.avgDuration),
    abonnesGagnes: metric(a?.subscribersGained),
    likes: metric(a?.likes), commentaires: metric(a?.comments), partages: metric(a?.shares),
  });
}

