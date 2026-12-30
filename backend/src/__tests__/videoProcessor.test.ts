import { describe, expect, it } from "vitest";
import { processVideos, RawVideo } from "../videoProcessor.js";

const video = (videoId: string, viewCount: number, likeCount: number): RawVideo => ({
  videoId, title: videoId, viewCount, likeCount, commentCount: 0,
  publishedAt: "2025-01-01T00:00:00Z",
});

describe("processVideos", () => {
  it("weights engagement by views and excludes tiny samples from rankings", () => {
    const { channelStats } = processVideos([
      video("tiny", 10, 2), video("large", 1000, 40), video("medium", 500, 15),
    ]);
    expect(channelStats.avgEngagement).toBeCloseTo(57 / 1510 * 100);
    expect(channelStats.bestVideoIds).not.toContain("tiny");
    expect(channelStats.worstVideoIds).not.toContain("tiny");
    expect(channelStats.bestVideoIds[0]).toBe("large");
  });

  it("does not invent rankings when all samples are small", () => {
    const { channelStats } = processVideos([video("tiny", 10, 2)]);
    expect(channelStats.bestVideoIds).toEqual([]);
    expect(channelStats.worstVideoIds).toEqual([]);
  });

  it("handles zero views and empty channels", () => {
    expect(processVideos([video("zero", 0, 0)]).channelStats.avgEngagement).toBe(0);
    expect(processVideos([]).channelStats.avgEngagement).toBe(0);
  });
});
