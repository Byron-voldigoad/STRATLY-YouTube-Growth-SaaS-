import { describe, it, expect, vi } from "vitest";
import { z } from "genkit";
import {
  toGenkitModelId,
  generateWithRetry,
  AI_MODELS,
} from "../lib/aiConfig.js";

describe("aiConfig", () => {
  it("maps Groq and GoogleAI model IDs to Genkit model IDs", () => {
    expect(toGenkitModelId("openai/gpt-oss-120b")).toBe(
      "openai/openai/gpt-oss-120b",
    );
    expect(toGenkitModelId("openai/gpt-oss-20b")).toBe(
      "openai/openai/gpt-oss-20b",
    );
    expect(toGenkitModelId("googleai/gemini-flash-latest")).toBe(
      "googleai/gemini-flash-latest",
    );
    expect(AI_MODELS.mainRaw).toBe("openai/gpt-oss-120b");
    expect(AI_MODELS.lightRaw).toBe("openai/gpt-oss-20b");
  });

  it("retries when structured output is null and succeeds on retry", async () => {
    const schema = z.object({ ok: z.boolean() });
    const generate = vi
      .fn()
      .mockResolvedValueOnce({ output: null })
      .mockResolvedValueOnce({ output: { ok: true } });

    const res = await generateWithRetry(
      { generate },
      { model: AI_MODELS.main, prompt: "test", output: { format: "json", schema } },
      2,
    );

    expect(generate).toHaveBeenCalledTimes(2);
    expect(res.output).toEqual({ ok: true });
  });

  it("does not retry on 404 API errors", async () => {
    const err404 = Object.assign(new Error("404 model not found"), {
      status: 404,
    });
    const generate = vi.fn().mockRejectedValue(err404);

    await expect(
      generateWithRetry({ generate }, { model: AI_MODELS.main, prompt: "test" }, 2),
    ).rejects.toThrow("404 model not found");

    expect(generate).toHaveBeenCalledTimes(1);
  });
});
