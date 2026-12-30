import { describe, expect, it } from "vitest";
import { rankAuditEvidence, formatAuditEvidence } from "../lib/auditEvidence.js";
import { processVideos } from "../videoProcessor.js";
import type { VideoMetricsInfo } from "../youtubeAnalytics.js";

const videos = processVideos([
  { videoId: "old", title: "Old edit #shorts", viewCount: 2000, likeCount: 100, commentCount: 0, publishedAt: "2022-01-01" },
  { videoId: "new", title: "New", viewCount: 1600, likeCount: 40, commentCount: 0, publishedAt: "2026-12-01" },
]).videos;
const metrics = (views: number, engagedViews: number, subscribersGained: number): VideoMetricsInfo => ({
  views, engagedViews, subscribersGained, averageViewPercentage: 67, avgDuration: null,
  likes: null, comments: null, shares: null, periodStart: "2026-10-01",
  periodEnd: "2026-12-30", fetchedAt: "2026-12-30",
});
describe("audit evidence", () => {
  it("prioritises period evidence over lifetime engagement and never infers format from a title", () => {
    const ranked = rankAuditEvidence(videos, { old: metrics(3, 1, 0), new: metrics(1600, 842, 7) });
    expect(ranked.map(e => e.video.videoId)).toEqual(["new", "old"]);
    expect(ranked[1].format).toBe("unknown");
    expect(ranked[1].level).toBe("insufficient");
    expect(formatAuditEvidence(ranked[0])).toContain('"abonnesGagnes":7');
  });
  it("keeps missing data distinct from zero", () => {
    const [e] = rankAuditEvidence([videos[0]], {});
    expect(e.level).toBe("insufficient");
    expect(formatAuditEvidence(e)).toContain('"vuesPeriode":"indisponible"');
  });
  it("only marks verified formats as strong", () => {
    const [e] = rankAuditEvidence([videos[1]], { new: metrics(1600, 842, 7) }, { new: "short" });
    expect(e.level).toBe("strong");
  });
});
