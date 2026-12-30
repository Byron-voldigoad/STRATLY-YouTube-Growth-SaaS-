import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchVideoMetricsBatch } from "../youtubeAnalytics.js";

afterEach(() => vi.unstubAllGlobals());

describe("fetchVideoMetricsBatch", () => {
  it("reads columns by name and preserves missing metrics", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        columnHeaders: ["video", "averageViewPercentage", "views", "engagedViews", "subscribersGained"]
          .map((name) => ({ name })),
        rows: [["abc", 62.3, 925, 500, 0]],
      }),
    }));
    const result = await fetchVideoMetricsBatch(["abc"], "test-token", "channel");
    expect(result.abc).toMatchObject({
      views: 925, engagedViews: 500, averageViewPercentage: 62.3,
      subscribersGained: 0, avgDuration: null, shares: null,
    });
    expect(result.abc.periodStart).toBeTruthy();
  });

  it("falls back to basic metrics when the extended report is rejected", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({}) })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          columnHeaders: ["video", "views", "averageViewDuration"].map((name) => ({ name })),
          rows: [["abc", 10, 12]],
        }),
      });
    vi.stubGlobal("fetch", fetchMock);
    const result = await fetchVideoMetricsBatch(["abc"], "test-token");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.abc).toMatchObject({ views: 10, avgDuration: 12, engagedViews: null });
  });
});
