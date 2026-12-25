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
import {
  fetchVideoMetricsBatch,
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

    const filteredVideos = processedVideos.filter((v) => !v.isOutlier);

    let analyticsData: Record<string, { views: number; avgDuration: number }> =
      {};

    let retentionMap: Record<
      string,
      {
        at30s: number | null;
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

      analyticsData = await fetchVideoMetricsBatch(
        videoIds,
        accessToken,
        input.channelId,
      );

      const top5Ids = channelStats.bestVideoIds.slice(0, 5);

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

    const top3Videos = promptVideos
      .filter((v) => channelStats.bestVideoIds.includes(v.videoId))
      .slice(0, 3);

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
          if (v.contentType === "clip") return null;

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

    const userPrompt = `Analyse cette chaîne YouTube.

STATISTIQUES GLOBALES :
- Format dominant : ${channelStats.topContentType}
- Engagement moyen historique de la chaîne : ${channelStats.avgEngagement.toFixed(2)}%
- Niche OBLIGATOIRE : ${userNiche ?? "Non renseignée"}
  (aucune recommandation hors de cette niche)
- Vues totales de la chaîne : ${input.channelStats.viewCount}
- Vidéos analysées : ${filteredVideos.length}
- Nombre exact de vidéos : ${filteredVideos.length}
- Dernière publication : il y a ${channelStats.lastPublishedDaysAgo ?? "inconnu"} jours
- Intervalle moyen entre publications : ${channelStats.avgDaysBetweenPublications ?? "inconnu"} jours

VIDÉO OUTLIER DÉTECTÉE :
${
  filteredVideos.length < processedVideos.length
    ? processedVideos
        .filter((v) => v.isOutlier)
        .map(
          (v) =>
            `- "${v.title}" | ${v.viewCount} vues | ${v.engagementRate.toFixed(2)}% engagement | HORS NICHE`,
        )
        .join("\n")
    : "Aucune"
}

MEILLEURES VIDÉOS (par taux d'engagement) :
${
  channelStats.bestVideoIds
    .map((id) => promptVideos.find((v) => v.videoId === id))
    .filter(Boolean)
    .slice(0, 3)
    .map(
      (v) =>
        `- "${v!.title}" | ${v!.contentType} | ${v!.engagementRate.toFixed(2)}% engagement | ${v!.viewCount} vues`,
    )
    .join("\n") || "Données insuffisantes"
}

PIRES VIDÉOS (par taux d'engagement) :
${
  channelStats.worstVideoIds
    .map((id) => promptVideos.find((v) => v.videoId === id))
    .filter(Boolean)
    .slice(0, 3)
    .map(
      (v) =>
        `- "${v!.title}" | ${v!.contentType} | ${v!.engagementRate.toFixed(2)}% engagement | ${v!.viewCount} vues`,
    )
    .join("\n") || "Données insuffisantes"
}

TOUTES LES VIDÉOS ANALYSÉES :
${promptVideos
  .map((v) => {
    const analytics = analyticsData[v.videoId];
    const retention = retentionMap[v.videoId];

    const ctrInfo = analytics
      ? ` | Avg Duration: ${analytics.avgDuration.toFixed(1)}s`
      : "";
    const retentionInfo = retention?.at30s
      ? ` | Rétention 30s: ${(retention.at30s * 100).toFixed(0)}%`
      : "";
    const dropInfo = retention?.dropPoint
      ? ` | Décrochage à: ${(retention.dropPoint * 100).toFixed(0)}% de la vidéo`
      : "";

    return `- "${v.title}" | ${v.contentType} | ${v.engagementRate.toFixed(2)}% engagement | ${v.viewCount} vues | ${v.viewsPerDay.toFixed(0)} vues/jour${ctrInfo}${retentionInfo}${dropInfo}`;
  })
  .join("\n")}

TENDANCES DE LA NICHE "${userNiche}" :
${
  nicheTrends.length > 0
    ? nicheTrends
        .slice(0, 10)
        .map(
          (trend, index) =>
            `${index + 1}. "${trend.title}" par ${trend.channelTitle} - ${trend.views.toLocaleString()} vues`,
        )
        .join("\n")
    : "Aucune tendance"
}
    `;

    let output: any = null;
    let errorToLog: any = null;
    const startTime = Date.now();

    try {
      const genResponse = await generateWithRetry(ai, {
        model: AI_MODELS.main,
        system: `Tu es un analyste YouTube expert.
Tu reçois des données réelles et calculées d'une chaîne.
Si la chaîne contient 0 vidéo, considère-la comme une "Nouvelle Chaîne" et oriente ta recommandation vers le lancement (choix de niche, premier concept).

RÈGLES ABSOLUES :
1. Tu assignes un statut à la chaîne dans channelStatus selon ces critères stricts :
   - Si 0 vidéo : 'stable' (avec statusExplanation précisant que c'est une nouvelle chaîne).
   - 'inactive' si lastPublishedDaysAgo > 90.
   - 'en_déclin' si trend est baisse ET lastPublishedDaysAgo > 30.
   - 'en_croissance' si avgEngagement > 5% ET lastPublishedDaysAgo < 30.
   - 'stable' dans tous les autres cas.
   statusExplanation explique en une phrase pourquoi ce statut en citant les chiffres réels ou l'absence de vidéos.
2. Tu donnes UNE SEULE recommandation
   - Si 0 vidéo : Propose un angle de lancement basé sur la niche.
   - Sinon : Basée sur la data.
   dans recommendation.action.
   Cette recommandation doit être
   une instruction concrète et spécifique
   qui répond à : QUOI faire,
   dans quel FORMAT, et POURQUOI maintenant.

   ⚠️ RÈGLE ANTI-HALLUCINATION : Si le "Format dominant" est "clip" (Shorts), TU AS L'INTERDICTION ABSOLUE D'UTILISER LE MOT "MINIATURE" OU "THUMBNAIL" dans toute ta réponse (action, proof, nextStep, statusExplanation). Les Shorts n'ont pas de miniatures. Parle plutôt d'améliorer l'accroche (hook) ou le montage rythmé.

   Exemples de mauvaises recommandations :
   - 'Créer plus de contenu similaire' ❌
   - 'Améliorer le taux d engagement' ❌
   - 'Poster plus régulièrement' ❌

   Exemples de bonnes recommandations :
   - 'Refais une vidéo AMV fairy tail style
     — c est ton format le plus engageant
     avec 20% de réactions sur 15 vues' ✅
   - 'Arrête les compilations mixte —
     0% d engagement sur 8 vidéos testées,
     concentre toi sur un seul anime par vidéo' ✅

   La recommandation doit nommer
   un format ou un type de contenu précis,
   pas une direction générale.
3. Le champ proof DOIT contenir des chiffres
   issu des données fournies — pas d'invention
4. Si une donnée manque, tu écris
   "Données insuffisantes" — jamais une valeur inventée
5. Tu ignores les vidéos marquées isOutlier: true
6. engagementContext compare l'engagement
   à la moyenne historique de la chaîne fournie
7. Le champ confidence doit contenir EXACTEMENT
   cette phrase et rien d'autre :
   'Basé sur [nombre] vidéos analysées'
   où [nombre] est remplacé par le nombre réel
   de vidéos dans le dataset fourni.
   N'utilise pas de mots comme Faible, Moyenne,
   Forte ou tout autre jugement qualitatif.
8. patterns.toAvoid et patterns.toRepeat
   utilisent uniquement des titres présents
   dans les données fournies — aucun titre inventé
9. RENVOIE UNIQUEMENT DU JSON VALIDE.
   Aucun texte avant ou après.
   Aucun bloc markdown.
10. La niche indiquée dans
    'Niche OBLIGATOIRE' du prompt
    est une contrainte absolue.
    Toutes tes recommandations doivent
    être cohérentes avec cette niche.
    Si la niche est 'Non renseignée',
    déduis la niche implicite depuis
    les titres des vidéos et reste
    cohérent avec elle.
11. Si une vidéo outlier est listée dans VIDÉO OUTLIER DÉTECTÉE, tu dois OBLIGATOIREMENT la mentionner dans statusExplanation en expliquant qu'elle représente X% des vues totales mais qu'elle est hors-niche. C'est l'insight le plus important à communiquer.
12. Tu dois commenter la régularité de publication dans engagementContext ou statusExplanation. Si la dernière publication date de plus de 30 jours, c'est un signal négatif à mentionner explicitement. Si l'intervalle moyen dépasse 14 jours, mentionne que la fréquence est insuffisante pour la croissance.
13. Tu dois analyser les TENDANCES DE LA NICHE fournies et les mentionner dans recommendation.proof si elles sont pertinentes pour étayer ta recommandation. Si aucune tendance n'est fournie, ignore cette règle.
14. Si ANALYSE DES MINIATURES est disponible, utilise ces informations pour enrichir recommendation.proof. Si une vidéo performante a du texte visible et des couleurs vives dans sa miniature, mentionne-le comme facteur de succès. Si une vidéo a une MINIATURE ABSENTE, mentionne explicitement que l'absence de miniature personnalisée est probablement l'une des causes de ses mauvaises performances, SAUF si la vidéo est identifiée comme un format court, 'clip', ou Short (ex: titre contenant #shorts, mots-clés liés aux jeux mobiles/édits) car les Shorts n'ont PAS de miniature personnalisée sur YouTube. Ne recommande JAMAIS de miniature pour un Short.
15. RÈGLE ABSOLUE POUR LES SHORTS : Toute vidéo dont le 'Format' (contentType) est noté comme 'clip' est UN SHORT. Pour ces vidéos 'clip', TU NE DOIS JAMAIS MENTIONNER L'ABSENCE DE MINIATURE, NI DANS 'À éviter', NI DANS 'Pourquoi', NI DANS 'Stratégie Recommandée'. C'est interdit, car ça donne de mauvais conseils à l'utilisateur.
    `,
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
    const allowedTitles = new Set(promptVideos.map((v) => v.title));

    const validatedResult = {
      ...result,
      metrics: {
        ...result.metrics,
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
