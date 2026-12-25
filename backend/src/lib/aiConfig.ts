/**
 * Centralized AI model configuration & structured-output retry helper.
 *
 * Models are configured via environment variables so switching providers or
 * replacing deprecated Groq models only requires updating `.env`:
 *   - AI_MODEL_MAIN  (default: "openai/gpt-oss-120b")
 *   - AI_MODEL_LIGHT (default: "openai/gpt-oss-20b")
 */

export const AI_MODEL_MAIN_RAW =
  process.env.AI_MODEL_MAIN?.trim() || "openai/gpt-oss-120b";

export const AI_MODEL_LIGHT_RAW =
  process.env.AI_MODEL_LIGHT?.trim() || "openai/gpt-oss-20b";

/**
 * Converts a raw provider model ID into a Genkit model identifier.
 * `genkitx-openai` registers custom models under `openai/<name>`.
 */
export function toGenkitModelId(rawModel: string): string {
  if (rawModel.startsWith("googleai/")) {
    return rawModel;
  }
  return `openai/${rawModel}`;
}

export const AI_MODELS = {
  mainRaw: AI_MODEL_MAIN_RAW,
  lightRaw: AI_MODEL_LIGHT_RAW,
  main: toGenkitModelId(AI_MODEL_MAIN_RAW),
  light: toGenkitModelId(AI_MODEL_LIGHT_RAW),
} as const;

/**
 * Returns unique custom model definitions to register with `genkitx-openai`.
 */
export function getGroqModelDefinitions(configSchema: any) {
  const uniqueRawModels = Array.from(
    new Set([AI_MODEL_MAIN_RAW, AI_MODEL_LIGHT_RAW]),
  ).filter((name) => !name.startsWith("googleai/"));

  return uniqueRawModels.map((name) => ({
    name,
    info: {
      label: name,
      supports: {
        multiturn: true,
        media: false,
        tools: false,
        systemRole: true,
      },
    },
    configSchema,
  }));
}

function isNonRetryableApiError(err: any): boolean {
  const status = err?.status ?? err?.statusCode;
  if (status === 401 || status === 403 || status === 404) {
    return true;
  }
  const msg = String(err?.message || "");
  return /^(401|403|404)\b/.test(msg);
}

/**
 * Calls `ai.generate(options)` with automatic retries when structured JSON /
 * Zod output validation fails or returns null.
 */
export async function generateWithRetry<T = any>(
  ai: { generate: (options: any) => Promise<any> },
  options: any,
  maxRetries = 2,
): Promise<{ output: T | null; [key: string]: any }> {
  let lastError: any;

  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    try {
      const response = await ai.generate(options);
      if (options?.output?.schema && !response?.output) {
        throw new Error("Structured output returned null");
      }
      return response;
    } catch (err: any) {
      lastError = err;
      if (isNonRetryableApiError(err) || attempt > maxRetries) {
        throw err;
      }
      console.warn(
        `[AI] Attempt ${attempt}/${maxRetries + 1} failed (${err?.message || err}). Retrying...`,
      );
    }
  }

  throw lastError;
}
