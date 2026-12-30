console.log("--- SCRIPT STARTING ---");
import "dotenv/config";
import { genkit, z } from "genkit";
import { googleAI } from "@genkit-ai/google-genai";
import { openAI } from "genkitx-openai";
import { expressHandler } from "@genkit-ai/express";
import express from "express";
import cors from "cors";
import { supabase } from "./lib/supabase.js";
import { logAiInteraction } from "./lib/logger.js";
import {
  AI_MODELS,
  getGroqModelDefinitions,
  generateWithRetry,
} from "./lib/aiConfig.js";
import { authMiddleware } from "./middleware/auth.middleware.js";
import { processVideos } from "./videoProcessor.js";
import { getVideoAuditMetrics } from "./lib/videoAuditMetrics.js";
import { rankAuditEvidence, formatAuditEvidence } from "./lib/auditEvidence.js";
import {
  type VideoMetricsInfo,
  fetchRetentionCurve,
  getKeyRetentionPoints,
  fetchNicheTrends,
} from "./youtubeAnalytics.js";
import {
  getValidYouTubeAccessToken,
  getValidYouTubeClient,
  YouTubeDisconnectedError,
} from "./auth.service.js";
// Decision engine functions are now used via route modules
import { createDecisionRoutes } from "./routes/decisions.routes.js";
import { createAuthRoutes } from "./routes/auth.routes.js";
import { createAnalysisRoutes } from "./routes/analysis.routes.js";
console.log("--- BACKEND STARTING ---");

// Initialiser Genkit avec Groq (via plugin OpenAI)
const ai = genkit({
  plugins: [
    googleAI({ apiKey: process.env.GEMINI_API_KEY }),
    openAI({
      apiKey: process.env.GROQ_API_KEY,
      baseURL: "https://api.groq.com/openai/v1",
      models: getGroqModelDefinitions(z.any()),
    }),
  ],
  model: AI_MODELS.main,
});

// --- SCHÉMAS ---
const VideoSchema = z.object({
  id: z.string(),
  title: z.string(),
  views: z.number(),
  likes: z.number().optional(),
  comments: z.number().optional(),
  publishedAt: z.string(),
  thumbnailUrl: z.string().optional(),
});

const AnalysisResultSchema = z.object({
  channelStatus: z.enum(["inactive", "stable", "en_croissance", "en_déclin"]),
  statusExplanation: z.string(),
  metrics: z.object({
    engagement: z.number(),
    engagementContext: z.string(),
    views: z.number().default(0),
    trend: z.enum(["hausse", "stable", "baisse"]),
  }),
  recommendation: z.object({
    action: z.string(),
    proof: z.string(),
    confidence: z.string(),
    nextStep: z.string(),
  }),
  patterns: z.object({
    toAvoid: z
      .array(
        z.object({
          videoTitle: z.string(),
          reason: z.string(),
        }),
      )
      .max(2),
    toRepeat: z
      .array(
        z.object({
          videoTitle: z.string(),
          reason: z.string(),
        }),
      )
      .max(2),
  }),
});

// --- SCHÉMAS NICHE DETECTION ---
const DetectedNicheSchema = z.object({
  name: z.string(),
  videoCount: z.number(),
  videoIds: z.array(z.string()),
  avgViews: z.number(),
  keywords: z.array(z.string()),
});

const NicheDetectionResultSchema = z.object({
  niches: z.array(DetectedNicheSchema),
  outliers: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      views: z.number(),
      reason: z.string(),
    }),
  ),
});

// FLOW 1: Analyse de chaîne
export const analyzeChannelFlow = ai.defineFlow(
  {
    name: "analyzeChannel",
    inputSchema: z.object({
      userId: z.string(),
      channelId: z.string(),
      videos: z.array(VideoSchema),
      channelStats: z.any(),
      focusNiches: z.array(z.string()).optional(),
    }),
    outputSchema: AnalysisResultSchema,
  },
  async (input) => {
    const prompt = `
      Tu es un expert en DATA MINING YouTube.
      TA MISSION : Analyser les statistiques fournies et extraire des patterns stratégiques.

      DONNÉES CANAL :
      - Abonnés : ${input.channelStats.subscriberCount}
      - Vues totales : ${input.channelStats.viewCount}
      - Nombre de vidéos : ${input.channelStats.videoCount}

      DONNÉES VIDÉOS :
      ${input.videos.map((v) => `- ${v.title} (${v.views} vues)`).join("\n")}

      CONTRAINTES DE RÉPONSE :
      1. RÉPONDRE UNIQUEMENT EN JSON.
      2. PAS DE TEXTE AVANT OU APRÈS LE JSON.
      3. PAS DE BLOCS DE CODE MARKDOWN (pas de \`\`\`json).
      4. EVALUER LE globalScore (0-100) objectivement.
      5. CALCULER l'engagementRate (vues moyennes / abonnés).
      6. NE JAMAIS NOMMER LA NICHE (ex: AMV). Parle de "patterns".
      7. Pour les champs patterns.toAvoid et patterns.toRepeat, tu n'utilises QUE des vidéos ayant au minimum 10 vues. Une vidéo avec moins de 10 vues n'est jamais citée comme exemple — son engagement n'est pas statistiquement significatif.

      RETOURNE UN OBJET JSON CONFORME AU SCHÉMA AnalysisResultSchema.
    `;

    console.log(
      "--- GENKIT DEBUG: ANALYZING",
      input.videos.length,
      "VIDEOS ---",
    );

    // Construire le contexte des niches si disponible
    const nicheContext =
      input.focusNiches && input.focusNiches.length > 0
        ? `\nNICHES SÉLECTIONNÉES PAR L'UTILISATEUR: ${input.focusNiches.join(", ")}.\nIMPORTANT: Base tes suggestions et recommandations UNIQUEMENT sur les vidéos qui correspondent à ces niches. Les vidéos hors de ces niches doivent être ignorées dans tes recommandations stratégiques (mais peuvent apparaître dans les stats brutes).`
        : "";

    const userNiche =
      input.focusNiches && input.focusNiches.length > 0
        ? input.focusNiches.join(", ")
        : "Non renseignée";

    const rawVideos = input.videos.map((v) => ({
      videoId: v.id,
      title: v.title,
      viewCount: v.views,
      likeCount: v.likes || 0,
      commentCount: v.comments || 0,
      publishedAt: v.publishedAt || "",
    }));

    const { videos: processedVideos, channelStats } = processVideos(rawVideos);

    // Atypical videos can be useful evidence; do not discard them based on title heuristics.
    const filteredVideos = processedVideos;

    let analyticsData: Record<string, VideoMetricsInfo> =
      {};

    let retentionMap: Record<
      string,
      {
        at10Percent: number | null;
        atHalf: number | null;
        dropPoint: number | null;
      }
    > = {};

    let accessToken: string | null = null;
    try {
      accessToken = await getValidYouTubeAccessToken(input.userId);
    } catch (e) {
      if (e instanceof YouTubeDisconnectedError) {
        console.warn("[NERRA] YouTube disconnected — analytics skipped");
      } else {
        console.warn("Token refresh failed:", e);
      }
    }

    if (accessToken) {
      const videoIds = filteredVideos.map((v) => v.videoId);

      analyticsData = await getVideoAuditMetrics(
        input.userId, input.channelId, videoIds, accessToken,
      );

      const top5Ids = rankAuditEvidence(filteredVideos, analyticsData)
        .filter((e) => e.level !== "insufficient").slice(0, 5).map((e) => e.video.videoId);

      for (const videoId of top5Ids) {
        const curve = await fetchRetentionCurve(
          videoId,
          accessToken,
          input.channelId,
        );
        if (curve.length > 0) {
          retentionMap[videoId] = getKeyRetentionPoints(curve);
        }
      }
    }

    // Tendances de la niche sur YouTube
    let nicheTrends: Array<{
      title: string;
      views: number;
      channelTitle: string;
    }> = [];
    const youtubeApiKey = process.env.YOUTUBE_API_KEY;
    if (userNiche && userNiche !== "Non renseignée" && youtubeApiKey) {
      nicheTrends = await fetchNicheTrends(userNiche, youtubeApiKey);
    }

    const promptVideos = filteredVideos.filter((v) => v.viewCount >= 10);

    const thumbnailAnalyses: Record<
      string,
      {
        labels: string[];
        dominantColors: string[];
        text: string[];
        missing?: boolean;
      }
    > = {};

    const top3Videos = rankAuditEvidence(promptVideos, analyticsData)
      .filter((e) => e.level !== "insufficient").slice(0, 3).map((e) => e.video);

    for (const video of top3Videos) {
      const thumbnailUrl = input.videos.find(
        (v) => v.id === video.videoId,
      )?.thumbnailUrl;

      if (thumbnailUrl) {
        try {
          const contentType = thumbnailUrl.toLowerCase().endsWith(".webp")
            ? "image/webp"
            : thumbnailUrl.toLowerCase().endsWith(".png")
              ? "image/png"
              : "image/jpeg";
          const { output } = await ai.generate({
            model: "googleai/gemini-flash-latest",
            system:
              "Tu es un expert en analyse visuelle de miniatures YouTube.",
            prompt: [
              {
                text: "Analyse cette miniature YouTube. Extrais les éléments visuels principaux (labels), les couleurs dominantes (dominantColors au format rgb), et le texte visible (text). Renvoie uniquement un objet JSON valide.",
              },
              { media: { url: thumbnailUrl, contentType } },
            ],
            output: {
              format: "json",
              schema: z.object({
                labels: z.array(z.string()),
                dominantColors: z.array(z.string()),
                text: z.array(z.string()),
              }),
            },
            config: { temperature: 0.2 },
          });

          if (!output) throw new Error("Aucune réponse de Gemini");

          thumbnailAnalyses[video.videoId] = {
            labels: output.labels || [],
            dominantColors: output.dominantColors || [],
            text: output.text || [],
          };
        } catch (e: any) {
          console.warn(
            `THUMBNAIL analysis omitted for ${video.videoId}: ${e.message}`,
          );
          thumbnailAnalyses[video.videoId] = {
            labels: [],
            dominantColors: [],
            text: [],
            missing: true,
          };
        }
      } else {
        thumbnailAnalyses[video.videoId] = {
          labels: [],
          dominantColors: [],
          text: [],
          missing: true,
        };
      }
    }

    let thumbnailsPromptSection = "ANALYSE DES MINIATURES : non disponible";
    if (Object.keys(thumbnailAnalyses).length > 0) {
      const analysesLines = promptVideos
        .filter((v) => thumbnailAnalyses[v.videoId])
        .map((v) => {


          const t = thumbnailAnalyses[v.videoId];
          if (t.missing) {
            return `- "${v.title}" : MINIATURE ABSENTE — pas de miniature personnalisée`;
          }
          const hasText = t.text && t.text.length > 0;
          const hasLabels = t.labels && t.labels.length > 0;
          return `- "${v.title}" :
  ${hasLabels ? `Éléments visuels : ${t.labels.join(", ")}` : "Éléments visuels : non détectés"}
  ${hasText ? `Texte visible : ${t.text[0]}` : "Texte visible : aucun"}
  Couleurs dominantes : ${(t.dominantColors || []).join(", ") || "non détectées"}`;
        })
        .filter(Boolean);

      if (analysesLines.length > 0) {
        thumbnailsPromptSection = `ANALYSE DES MINIATURES (meilleures vidéos) :\n${analysesLines.join("\n")}`;
      } else {
        thumbnailsPromptSection = `ANALYSE DES MINIATURES : ignorée (format court)`;
      }
    }

    const evidence = rankAuditEvidence(promptVideos, analyticsData);
    const candidates = evidence.filter((e) => e.level !== "insufficient");
    const context = candidates.slice(0, 12).map((e) => {
      const r = retentionMap[e.video.videoId];
      return formatAuditEvidence(e) + (r ? ` | Courbe échantillonnée : ratio de visionnage à 10%=${r.at10Percent ?? "indisponible"}, point de baisse=${r.dropPoint ?? "indisponible"}` : "");
    }).join("\n") || "Aucune preuve exploitable";
    const other = evidence.filter((e) => !candidates.slice(0, 12).includes(e))
      .slice(0, 15).map(formatAuditEvidence).join("\n") || "Aucune";
    const userPrompt = `Analyse cette chaîne YouTube.
Niche sélectionnée : ${userNiche}
Vues totales de la chaîne : ${input.channelStats.viewCount}
Vidéos disponibles : ${filteredVideos.length}
Dernière publication : ${channelStats.lastPublishedDaysAgo ?? "inconnue"} jours
Engagement global historique pondéré (likes + commentaires / vues) : ${channelStats.avgEngagement.toFixed(2)} %

CANDIDATS PRIORITAIRES, classés par heuristique de volume et attention sur la période Analytics :
${context}

AUTRES OBSERVATIONS (échantillon limité) :
${other}

OBSERVATIONS VISUELLES (aucune causalité démontrée) :
${thumbnailsPromptSection}

TENDANCES EXTERNES, contexte uniquement :
${nicheTrends.slice(0, 10).map((t) => `${t.title} | ${t.channelTitle} | ${t.views} vues`).join("\n") || "Indisponibles"}

Les formats inconnus restent inconnus. Les catégories de titres ne prouvent pas le format.
Les vues cumulées et les métriques de période sont distinctes. Les champs indisponibles ne valent pas zéro.
Niveau promising indique un signal exploratoire, pas une preuve statistique établie.
Justifie action avec des titres et chiffres de la liste prioritaire lorsque possible.
Si les données sont insuffisantes, propose un test et indique la limite. Ne déduis pas la qualité du hook ou du montage des chiffres seuls.
Ne compare pas directement des formats différents ou inconnus comme s'ils étaient identiques.
Réponds uniquement avec le JSON conforme au schéma demandé.`;

    let output: any = null;
    let errorToLog: any = null;
    const startTime = Date.now();

    try {
      const genResponse = await generateWithRetry(ai, {
        model: AI_MODELS.main,
        system: `Tu es un analyste YouTube. Utilise uniquement les observations fournies.
Donne une action concrète et une preuve citant les titres et les métriques pertinentes.
Privilégie les candidats prioritaires et distingue observation, hypothèse et test.
Ne présente aucune corrélation comme une cause. N'invente ni format, ni métrique, ni évolution.
Ne recommande pas d'éviter une vidéo sur le seul taux de réactions.
Sans historique comparable, indique stable et une évolution indéterminée.
confidence doit être exactement "Basé sur ${filteredVideos.length} vidéos analysées".
toRepeat et toAvoid ne peuvent citer que des titres des candidats prioritaires. Ces listes peuvent être vides.
Réponds en JSON conforme au schéma.`,
        prompt: userPrompt,
        output: {
          format: "json",
          schema: AnalysisResultSchema,
        },
        config: {
          temperature: 0.1,
          // @ts-ignore
          response_format: { type: "json_object" },
        },
      });
      output = genResponse.output;
    } catch (err: any) {
      errorToLog = {
        message: err.message,
        status: err.status,
        stack: err.stack,
        details: err.details,
      };
      throw err; // On rethrow pour ne pas casser le flux utilisateur, mais on veut logger avant si possible
    } finally {
      const latencyMs = Date.now() - startTime;
      console.log(
        `[DEBUG] analyzeChannelFlow: Attempting log for userId=${input.userId}, channelId=${input.channelId}`,
      );
      logAiInteraction(
        input.userId,
        input.channelId,
        userNiche !== "Non renseignée" ? userNiche : null,
        "audit",
        userPrompt,
        output || errorToLog,
        AI_MODELS.main,
        latencyMs,
      );
    }

    if (!output) {
      console.error("GENKIT ERROR: No output from model");
      throw new Error("Le modèle IA n'a pas généré de réponse.");
    }

    const result = output;

    // Validation post-génération
    const allowedTitles = new Set(candidates.slice(0, 12).map((e) => e.video.title));

    const validatedResult = {
      ...result,
      // This flow receives a snapshot, not comparable historical periods.
      channelStatus: channelStats.lastPublishedDaysAgo !== null && channelStats.lastPublishedDaysAgo > 90
        ? "inactive" as const : "stable" as const,
      statusExplanation: `Dernière publication : ${channelStats.lastPublishedDaysAgo ?? "date inconnue"}${channelStats.lastPublishedDaysAgo === null ? "" : " jours"}. Évolution de la chaîne indéterminée sans historique comparable.`,
      metrics: {
        ...result.metrics,
        engagement: channelStats.avgEngagement,
        trend: "stable" as const,
        engagementContext: `Taux global pondéré par les vues des vidéos traitées : ${channelStats.avgEngagement.toFixed(2)} %. Évolution temporelle non mesurée.`,
        views: input.videos.reduce(
          (sum: number, v: any) => sum + (v.views || 0),
          0,
        ),
      },
      patterns: {
        toAvoid: (result.patterns?.toAvoid ?? []).filter((p: any) =>
          allowedTitles.has(p.videoTitle),
        ),
        toRepeat: (result.patterns?.toRepeat ?? []).filter((p: any) =>
          allowedTitles.has(p.videoTitle),
        ),
      },
    };

    // PERSISTANCE DANS SUPABASE

    const saveAnalysis = () => supabase.from("ai_analyses").upsert(
      {
        user_id: input.userId,
        channel_id: input.channelId,
        analysis_type: "channel",
        analysis_text: JSON.stringify(validatedResult),
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_id, channel_id, analysis_type" },
    );
    for (let attempt = 0; ; attempt++) {
      const { error: upsertError } = await saveAnalysis();
      if (!upsertError) break;
      const temporary = /fetch failed|timeout|ECONNRESET|network/i.test(
        String(upsertError.message) + ' ' + String(upsertError.details)
      );
      if (!temporary || attempt >= 2) {
        console.error("UPSERT ERROR in analyzeChannel:", upsertError);
        throw new Error('Failed to save analysis to DB: ' + upsertError.message);
      }
      await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
    }

    return validatedResult;
  },
);

// FLOW 2: Génération d'idées
export const generateIdeasFlow = ai.defineFlow(
  {
    name: "generateIdeas",
    inputSchema: z.object({
      userId: z.string(),
      channelId: z.string(),
      niche: z.string(),
      topVideos: z.array(z.object({ title: z.string(), views: z.number() })),
    }),
    outputSchema: z.array(z.string()),
  },
  async (input) => {
    const prompt = `Génère 5 idées de vidéos YouTube pour "${input.niche}". Top vidéos : ${input.topVideos.map((v) => v.title).join(", ")}. JSON array uniquement.`;

    const startTime = Date.now();
    const { output } = await generateWithRetry<string[]>(ai, {
      model: AI_MODELS.main,
      prompt,
      output: {
        schema: z.array(z.string()),
        format: "json",
      },
      config: {
        temperature: 0.8,
        // @ts-ignore
        response_format: { type: "json_object" },
      },
    });
    const latencyMs = Date.now() - startTime;
    logAiInteraction(
      input.userId,
      input.channelId,
      input.niche,
      "workshop_concept", // or ideas
      prompt,
      output,
      AI_MODELS.main,
      latencyMs,
    );

    const ideas = output || [];

    const { error: ideasError } = await supabase.from("ai_analyses").upsert(
      {
        user_id: input.userId,
        channel_id: input.channelId,
        analysis_type: "ideas",
        analysis_text: JSON.stringify(ideas),
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_id, channel_id, analysis_type" },
    );
    if (ideasError) console.error("UPSERT ERROR in generateIdeas:", ideasError);

    return ideas;
  },
);

// FLOW 3: Importation YouTube
type ChannelSnapshot = { subscribers: number; views: number; videos: number };
const channelCheckCache = new Map<string, { expires: number; result: { stale: boolean; reasons: string[]; checkedAt: string } }>();
const CHANNEL_CHECK_TTL = 60 * 60 * 1000;
export const importYouTubeFlow = ai.defineFlow(
  {
    name: "importYouTube",
    inputSchema: z.object({
      userId: z.string(),
      channelId: z.string().optional(),
    }),
    outputSchema: z.any(),
  },
  async (input) => {
    let youtube;
    try {
      youtube = await getValidYouTubeClient(input.userId);
    } catch (e) {
      if (e instanceof YouTubeDisconnectedError) {
        throw new Error("YOUTUBE_DISCONNECTED");
      }
      throw e;
    }

    // 1. Récupérer l'ID de la playlist "Uploads" de la chaîne et les détails de la chaîne
    let uploadsPlaylistId;
    let channelId = input.channelId;
    if (!channelId) {
      const { data: profile, error } = await supabase.from("profiles")
        .select("youtube_channel_id").eq("id", input.userId).single();
      if (error) throw error;
      channelId = profile?.youtube_channel_id;
    }
    if (!channelId) throw new Error("Aucune chaîne YouTube connectée.");
    const channelRes = await youtube.channels.list({
      id: [channelId],
      part: ["snippet", "statistics", "contentDetails"],
    });
    if (!channelRes.data.items || channelRes.data.items.length === 0) {
      throw new Error("Chaîne YouTube introuvable.");
    }
    const channel = channelRes.data.items[0];
    uploadsPlaylistId = channel.contentDetails?.relatedPlaylists?.uploads;

    if (!channel)
      throw new Error(
        "Chaîne introuvable après récupération des détails.",
      );

    // Update profile with the manual channel info so it becomes the default
    if (input.channelId) {
      await supabase
        .from("profiles")
        .update({
          youtube_channel_id: input.channelId,
          youtube_channel_title: channel.snippet?.title || "Chaîne Forcée",
          youtube_channel_thumbnail:
            channel.snippet?.thumbnails?.high?.url ||
            channel.snippet?.thumbnails?.default?.url ||
            "",
        })
        .eq("id", input.userId);
    }

    // 2. Récupérer les vidéos depuis cette playlist fiable (1 unité de quota)
    const videoRes = await youtube.playlistItems.list({
      playlistId: uploadsPlaylistId,
      part: ["snippet"],
      maxResults: 50,
    });

    // 3. Adapter le mappage des IDs de vidéos
    // IMPORTANT : Dans un playlistItem, l'ID de la vidéo n'est pas `item.id.videoId` mais `item.snippet.resourceId.videoId`
    const videoIds = videoRes.data.items
      ?.map((item) => item.snippet?.resourceId?.videoId)
      .filter((id) => id) as string[];

    let videoStats: any[] = [];
    if (videoIds.length > 0) {
      const statsRes = await youtube.videos.list({
        id: videoIds,
        part: ["statistics", "snippet"],
      });
      videoStats = statsRes.data.items || [];
    }

    const today = new Date().toISOString().split("T")[0];
    const { error: channelSaveError } = await supabase.from("channel_analytics").upsert(
      {
        user_id: input.userId,
        channel_id: channel.id,
        date: today,
        subscribers: parseInt(channel.statistics?.subscriberCount || "0"),
        total_views: parseInt(channel.statistics?.viewCount || "0"),
        total_videos: parseInt(channel.statistics?.videoCount || "0"),
      },
      { onConflict: "channel_id, date" },
    );

    if (channelSaveError) throw channelSaveError;

    const videoAnalyticData = videoStats.map((v) => ({
      user_id: input.userId,
      channel_id: channel.id,
      video_id: v.id,
      video_title: v.snippet.title,
      published_at: v.snippet.publishedAt,
      views: parseInt(v.statistics.viewCount || "0"),
      likes: parseInt(v.statistics.likeCount || "0"),
      comments: parseInt(v.statistics.commentCount || "0"),
      thumbnail_url: v.snippet.thumbnails?.high?.url,
    }));

    if (videoAnalyticData.length > 0) {
      const { error: videoSaveError } = await supabase
        .from("video_analytics")
        .upsert(videoAnalyticData, { onConflict: "video_id" });
      if (videoSaveError) throw videoSaveError;
    }

    channelCheckCache.delete(input.userId);
    return { success: true, count: videoAnalyticData.length };
  },
);

// FLOW 4: Détection de niches
export const detectNichesFlow = ai.defineFlow(
  {
    name: "detectNiches",
    inputSchema: z.object({
      userId: z.string(),
      channelId: z.string(),
      videos: z.array(VideoSchema),
    }),
    outputSchema: NicheDetectionResultSchema,
  },
  async (input) => {
    console.log(
      "--- GENKIT DEBUG: DETECTING NICHES FOR",
      input.videos.length,
      "VIDEOS ---",
    );

    const promptText = `
            Analyse les titres de ces vidéos YouTube et regroupe-les par thème/niche.

            RÈGLES:
            - Un thème doit avoir AU MINIMUM 3 vidéos pour être considéré comme une "niche"
            - Les vidéos qui n'appartiennent à aucune niche (moins de 3 vidéos sur un thème) sont des "outliers"
            - Donne un nom clair et concis à chaque niche (ex: "AMV Anime", "Tech Reviews", "Vlogs")
            - Pour chaque niche, identifie des mots-clés communs
            - Pour chaque outlier, explique brièvement pourquoi il est hors-niche

            Gabarit JSON :
            {
              "niches": [
                { "name": "...", "videoCount": N, "videoIds": ["id1", ...], "avgViews": N, "keywords": ["..."] }
              ],
              "outliers": [
                { "id": "...", "title": "...", "views": N, "reason": "..." }
              ]
            }

            VIDÉOS À CLASSIFIER:
            ${input.videos.map((v) => `- ID: ${v.id} | Titre: ${v.title} | Vues: ${v.views}`).join("\n")}
            `;

    const startTime = Date.now();
    const { output } = await generateWithRetry<
      z.infer<typeof NicheDetectionResultSchema>
    >(ai, {
      model: AI_MODELS.main,
      system: `Tu es un expert en classification thématique de contenus YouTube. NE RENVOIE QUE DU JSON VALIDE. Ton JSON DOIT contenir 'niches' et 'outliers'. Pas de markdown, pas de texte autour.`,
      prompt: promptText,
      output: {
        format: "json",
        schema: NicheDetectionResultSchema,
      },
      config: {
        temperature: 0.1,
        // @ts-ignore
        response_format: { type: "json_object" },
      },
    });
    const latencyMs = Date.now() - startTime;
    logAiInteraction(
      input.userId,
      input.channelId,
      null, // No niche provided
      "niche_detection",
      promptText,
      output,
      AI_MODELS.main,
      latencyMs,
    );

    if (!output) {
      throw new Error(
        "Le modèle IA n'a pas généré de réponse pour la détection de niches.",
      );
    }

    console.log(
      "--- GENKIT DEBUG: NICHES DETECTED:",
      output.niches.length,
      "---",
    );

    // Persistance dans Supabase

    const { error: nicheError } = await supabase.from("user_niches").upsert(
      {
        user_id: input.userId,
        channel_id: input.channelId,
        detected_niches: JSON.stringify(output.niches),
        selected_niches: JSON.stringify(output.niches.map((n) => n.name)),
        video_count_at_detection: input.videos.length,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_id, channel_id" },
    );
    if (nicheError) console.error("UPSERT ERROR in detectNiches:", nicheError);

    return output;
  },
);

// --- SERVER ---
const app = express();
app.use(
  cors({
    origin: process.env.CLIENT_URL || "http://localhost:4200",
    credentials: true,
  }),
);
app.use(express.json({ limit: "15mb" }));
app.use((req, res, next) => {
  console.log(`[${new Date().toISOString()}] INCOMING:`, req.method, req.path);
  next();
});

app.post("/analyzeChannel", authMiddleware, expressHandler(analyzeChannelFlow));
app.post("/generateIdeas", authMiddleware, expressHandler(generateIdeasFlow));
app.post("/importYouTube", authMiddleware, expressHandler(importYouTubeFlow));
app.get("/youtube/status", authMiddleware, async (req, res) => {
  const userId = req.userId;
  if (!userId) return res.status(400).json({ error: "Utilisateur manquant" });
  try {
    const cached = channelCheckCache.get(userId);
    if (cached && cached.expires > Date.now()) return res.json(cached.result);
    const { data: profile, error: profileError } = await supabase.from("profiles")
      .select("youtube_channel_id").eq("id", userId).single();
    if (profileError) throw profileError;
    const channelId = profile?.youtube_channel_id;
    if (!channelId) return res.json({ stale: false, reasons: [], checkedAt: new Date().toISOString() });
    const { data: latest, error } = await supabase.from("video_analytics")
      .select("video_id").eq("user_id", userId).eq("channel_id", channelId)
      .order("published_at", { ascending: false }).limit(1).maybeSingle();
    if (error) throw error;
    const feed = await fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`,
      { signal: AbortSignal.timeout(10000) });
    if (!feed.ok) throw new Error(`Flux YouTube indisponible : ${feed.status}`);
    const xml = await feed.text();
    if (!xml.includes("<feed")) throw new Error("Flux YouTube invalide");
    const newestId = xml.match(/<yt:videoId>([^<]+)<\/yt:videoId>/)?.[1];
    const reasons: string[] = [];
    if (newestId && newestId !== latest?.video_id) reasons.push("Nouvelle vidéo publique détectée");
    const result = { stale: reasons.length > 0, reasons, checkedAt: new Date().toISOString() };
    if (channelCheckCache.size >= 1000) {
      const oldest = channelCheckCache.keys().next().value;
      if (oldest !== undefined) channelCheckCache.delete(oldest);
    }
    channelCheckCache.set(userId, { expires: Date.now() + CHANNEL_CHECK_TTL, result });
    return res.json(result);
  } catch (error) {
    console.error("Channel feed check failed:", error);
    return res.status(503).json({ error: "Flux YouTube indisponible" });
  }
});
app.post("/detectNiches", authMiddleware, expressHandler(detectNichesFlow));

app.get("/health", (req, res) => res.json({ status: "ok" }));

// ─── Routers modulaires ────────────────────────────────
app.use("/decisions", createDecisionRoutes(ai));
app.use("/analyses", createAnalysisRoutes());
app.use("/auth", createAuthRoutes());

app.listen(3400, () => {
  console.log("🚀 Server started on http://localhost:3400");
});
