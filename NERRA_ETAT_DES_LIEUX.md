# NERRA — État des lieux complet (Audit en lecture seule)

*Date de l'audit : 2 décembre 2026 — Périmètre : lecture et analyse statique du dépôt `monthly-youtube-growth` (aucune modification de code, aucune exécution de migration ni installation).*

---

## Résumé exécutif

Nerra est une application **monorepo** composée d'un frontend **Angular 19** (qui inclut aussi la landing page) déployé sur Vercel (`getnerra.vercel.app`) et d'un backend **Node.js / Express 5 / TypeScript / Genkit** prévu pour Render (`nerra-backend-nx0i.onrender.com`), adossé à **Supabase**. Le cœur métier (traitement vidéo, moteur de décision, audit IA, workshop et historique) est déjà largement implémenté mais souffre d'une forte dette technique (fichier `decisionEngine.ts` de 2 129 lignes, scripts de debug à la racine). L'essentiel de l'IA tourne sur **Groq (`llama-3.3-70b-versatile`)** plutôt que sur Gemini Flash, ce dernier n'étant utilisé que pour l'analyse de miniatures. **Le projet n'est pas prêt pour la production** : le flux OAuth YouTube présente un désalignement critique de `redirect_uri` entre frontend et backend, le callback ne déclenche pas l'import vidéo, le serveur backend écoute en dur sur le port `3400` (bloquant sur Render), et la table `youtube_search_cache` utilisée par le code est absente des migrations SQL.

---

## 1. Cartographie du projet

### 1.1 Arborescence commentée

```text
monthly-youtube-growth/
├── backend/                          # API Express + Genkit (Node.js / TypeScript)
│   ├── src/
│   │   ├── index.ts                  # Point d'entrée Express + 4 flows Genkit (914 lignes)
│   │   ├── auth.service.ts           # Gestion et refresh des tokens OAuth YouTube
│   │   ├── videoProcessor.ts         # Calcul d'engagement, détection de format, outliers
│   │   ├── youtubeAnalytics.ts       # API YouTube Analytics, rétention, tendances, cache 24h, SEO
│   │   ├── decisionEngine.ts         # Moteur de décision stratégique + Workshop complet (2 129 lignes)
│   │   ├── lib/
│   │   │   ├── supabase.ts           # Client Supabase Admin (SERVICE_ROLE_KEY)
│   │   │   └── logger.ts             # Insertion fire-and-forget dans la table ai_logs
│   │   ├── middleware/
│   │   │   └── auth.middleware.ts    # Vérification JWT Supabase + protection anti-IDOR
│   │   ├── routes/
│   │   │   ├── auth.routes.ts        # POST /auth/youtube/callback (échange code OAuth)
│   │   │   ├── analysis.routes.ts    # GET /analyses/latest
│   │   │   └── decisions.routes.ts   # Endpoints /decisions/* (workflow décision + workshop)
│   │   └── __tests__/
│   │       └── decisionEngine.test.ts# Unique fichier de tests unitaires (Vitest, tout mocké)
│   ├── render.yaml                   # Config de déploiement Render
│   ├── package.json / tsconfig.json
│   └── check-*.js, *.log, *.txt      # Scripts ad-hoc de debug et logs suivis dans Git
├── frontend/                         # SPA Angular 19 + Tailwind + Spartan UI (Vercel)
│   ├── src/
│   │   ├── environments/             # environment.ts (dev) & environment.prod.ts (prod)
│   │   └── app/
│   │       ├── app.routes.ts         # Routing SPA (landing, auth, onboarding, dashboard)
│   │       ├── core/
│   │       │   ├── guards/           # authGuard, guestGuard, onboardingGuard
│   │       │   ├── interceptors/     # authInterceptor (injecte Bearer Supabase JWT)
│   │       │   ├── models/           # decision.model.ts
│   │       │   └── services/         # supabase.service.ts, youtube.service.ts, genkit.service.ts, decision.service.ts
│   │       ├── features/
│   │       │   ├── landing/          # Landing page intégrée à l'app Angular
│   │       │   ├── auth/             # login, signup, auth/callback (Supabase OAuth)
│   │       │   ├── onboarding/       # Tunnel 1ère connexion YouTube + 1er audit
│   │       │   └── dashboard/        # overview, connect (+ connect/callback), ai-insights, decision, memory, ai-logs
│   │       └── shared/               # Composants UI Spartan, ner-loader, niche-detector
│   └── vercel.json                   # Rewrite SPA (/* -> /index.html)
├── DB/                               # Scripts SQL Supabase (01 à 09 + 99_clear_db.sql)
│   └── seeds/                        # Scripts de seed utilisateurs & données de test
├── backlog_plans/                    # Notes de conception (01_genesis.md)
└── .env.local / backend/.env         # Variables d'environnement locales (ignorées par Git)
```

### 1.2 Dépendances principales (`package.json`)

**Backend (`backend/package.json`, `"type": "module"`) :**
- **Serveur & API** : `express` (`^5.2.1`), `cors` (`^2.8.6`), `dotenv` (`^17.3.1`), `googleapis` (`^171.4.0`).
- **IA / Orchestration** : `genkit` (`^1.29.0`), `@genkit-ai/express` (`^1.29.0`), `@genkit-ai/google-genai` (`^1.29.0`), `genkitx-openai` (`^0.30.0`, utilisé pour pointer vers l'API Groq compatible OpenAI).
- **Base de données** : `@supabase/supabase-js` (`^2.98.0`).
- **Dev / Tests** : `typescript` (`^5.9.3`), `tsx` (`^4.21.0`), `vitest` (`^4.1.5`), `@types/node` (`^25.3.5`), `@types/express` (`^5.0.6`).
- **Paquets obsolètes / vulnérables / inutilisés** :
  - *À vérifier* en exécutant `npm outdated` et `npm audit` dans `backend/` et `frontend/` (non exécuté pour respecter l'audit en lecture seule).
  - `@genkit-ai/google-genai` et `genkitx-openai` : versions pré-`2.x` rapides à évoluer ; `express` v5 est récent (attention aux breaking changes sur les signatures d'erreurs).
  - *Inutilisés potentiels* : `backend/.env` mentionne `GOOGLE_VISION_API_KEY`, mais aucune dépendance Google Vision SDK n'est utilisée (`analyzeThumbnail` dans `youtubeAnalytics.ts` appelle l'API REST en `fetch` et n'est plus importée côté `index.ts`, où Gemini Flash a pris le relais — elle reste importée dans `decisionEngine.ts:1881`).

**Frontend (`frontend/package.json`) :**
- **Framework** : `@angular/core` & suite `@angular/*` (`^19.0.0`), `rxjs` (`~7.8.0`), `zone.js` (`~0.15.0`).
- **UI & Charts** : `@spartan-ng/brain` (`^0.0.1-alpha.646`), `@spartan-ng/ui-core` (`^0.0.1-alpha.380`), `tailwindcss` (`^3.4.19`), `@ng-icons/lucide` (`^33.1.0`), `@swimlane/ngx-charts` (`^23.1.0`), `ngx-markdown` (`^21.1.0`), `marked` (`^17.0.4`).
- **BaaS** : `@supabase/supabase-js` (`^2.98.0`).
- **Remarque** : Les paquets `@spartan-ng/*` sont en `alpha`, ce qui peut provoquer des incompatibilités lors de futures montées de version Angular.

### 1.3 Scripts disponibles et comportement réel

| Dossier | Script | Commande réelle | Ce qu'il fait vraiment |
| :--- | :--- | :--- | :--- |
| `backend` | `dev` | `tsx watch src/index.ts` | Lance le serveur Express en hot-reload sur le port **3400** en dur. |
| `backend` | `build` | `tsc` | Compile `src/**/*` vers `dist/` (`NodeNext`, `strict: true`). |
| `backend` | `start` | `node dist/index.js` | Exécute le build compilé (utilisé par Render). |
| `backend` | `test` | `vitest run` | Lance les tests unitaires mockés dans `src/__tests__/decisionEngine.test.ts`. |
| `backend` | `genkit:ui` | `genkit start -- tsx --watch src/index.ts` | Lance l'UI développeur Genkit avec le backend. |
| `backend` | `seed:users` | `tsx ../DB/seeds/01_create_auth_users.ts` | Crée des utilisateurs de test dans Supabase Auth. |
| `frontend` | `start` | `ng serve` | Démarre le serveur de dev Angular sur `http://localhost:4200`. |
| `frontend` | `build` | `ng build` | Compile l'app Angular (incluant la landing page) pour la prod. |
| `frontend` | `test` | `ng test` | Lance Karma/Jasmine (couverture frontend non vérifiée / probablement squelette Angular par défaut — *à vérifier*). |

### 1.4 Variables d'environnement requises (noms uniquement)

**Lues dans `backend/src/` :**
- `SUPABASE_URL` (`backend/src/lib/supabase.ts`)
- `SUPABASE_SERVICE_ROLE_KEY` (`backend/src/lib/supabase.ts`)
- `GEMINI_API_KEY` (`backend/src/index.ts`)
- `GROQ_API_KEY` (`backend/src/index.ts`)
- `YOUTUBE_API_KEY` (`backend/src/index.ts`, `backend/src/decisionEngine.ts`)
- `GOOGLE_CLIENT_ID` (`backend/src/auth.service.ts`, `backend/src/routes/auth.routes.ts`)
- `GOOGLE_CLIENT_SECRET` (`backend/src/auth.service.ts`, `backend/src/routes/auth.routes.ts`)
- `GOOGLE_CALLBACK_URL` (`backend/src/auth.service.ts`, `backend/src/routes/auth.routes.ts`)
- `CLIENT_URL` (`backend/src/index.ts:890` pour CORS — absent de `backend/.env` et de `render.yaml` !)

**Présentes dans `backend/.env` mais non lues par `backend/src/` :**
- `PORT` (ignorée car `index.ts:912` code `3400` en dur), `OPENAI_API_KEY`, `GOOGLE_VISION_API_KEY`, `thumbnailUrl`.

**Présentes dans `.env.local` (racine, héritage probable d'un ancien prototype Next.js) :**
- `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_YOUTUBE_API_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `NEXT_PUBLIC_GOOGLE_CLIENT_ID`, `NEXTAUTH_URL`, `NEXTAUTH_SECRET`, `GEMINI_API_KEY`, `OPENAI_API_KEY`. *(Non lues par Angular ni par `backend/`).*

**Côté Frontend (`frontend/src/environments/environment*.ts`) :**
- `supabaseUrl`, `supabaseAnonKey`, `genkitApiUrl`, `googleClientId`, `appUrl`.

---

## 2. Flux de données de bout en bout

```mermaid
flowchart TD
    U["Utilisateur (Angular SPA)"] -->|"1. Login Email/Google"| SBAuth["Supabase Auth"]
    SBAuth -->|"JWT Session"| Guard["authGuard + authInterceptor"]
    Guard -->|"2. Clic Connecter YouTube"| OAuthURL["YouTubeService.getOAuthUrl()"]
    OAuthURL -->|"Redirection Google"| Google["Google OAuth Consent"]
    Google -->|"3. ?code=... vers /dashboard/connect/callback"| CB["connect/callback.component.ts"]
    CB -->|"POST /auth/youtube/callback"| AuthRoute["auth.routes.ts"]
    AuthRoute -->|"getToken(code) + channels.list"| DBProfiles["Supabase: profiles"]
    CB -->|"Redirige vers /dashboard/decision (sans importData)"| GuardOnb["onboardingGuard"]
    GuardOnb -->|"Redirige si pas d'audit"| AIInsights["ai-insights / onboarding"]
    AIInsights -->|"4. POST /importYouTube"| ImportFlow["index.ts: importYouTubeFlow"]
    ImportFlow -->|"playlistItems + videos.list"| DBAnalytics["Supabase: channel_analytics & video_analytics"]
    AIInsights -->|"5. POST /analyzeChannel"| AnalyzeFlow["index.ts: analyzeChannelFlow"]
    AnalyzeFlow -->|"Calculs stats & outliers"| VP["videoProcessor.ts: processVideos"]
    AnalyzeFlow -->|"Metrics batch, rétention, tendances"| YA["youtubeAnalytics.ts"]
    AnalyzeFlow -->|"Miniatures (Top 3)"| Gemini["Gemini Flash"]
    AnalyzeFlow -->|"Audit JSON (AnalysisResultSchema)"| Groq["Groq Llama 3.3 70B"]
    Groq -->|"Validation Zod + allowedTitles"| DBAnalyses["Supabase: ai_analyses"]
    AIInsights -->|"6. POST /decisions/next"| DecRoute["decisions.routes.ts -> decisionEngine.ts"]
    DecRoute -->|"fetchMarketContext (cache 24h) + Groq + Zod"| DBDecisions["Supabase: decisions"]
    DBDecisions -->|"Retour JSON au frontend"| UI["DecisionComponent (Workshop)"]
```

| Étape | Fichier & Fonction | Ce qui peut échouer |
| :--- | :--- | :--- |
| **1. Connexion Nerra** | `supabase.service.ts` (`signInWithEmail` / `signInWithGoogle`) | `signInWithGoogle` redirige vers `/auth/callback` sans sauvegarder le token YouTube dans `profiles`. |
| **2. OAuth YouTube** | `youtube.service.ts` (`getOAuthUrl`) → `auth.routes.ts` (`POST /youtube/callback`) | `redirect_uri_mismatch` si `GOOGLE_CALLBACK_URL` != `window.location.origin + '/dashboard/connect/callback'`. `401` si session Supabase non hydratée. |
| **3. Import vidéos** | `index.ts` (`importYouTubeFlow`) | Non appelé par le callback OAuth. Erreurs d'upsert Supabase (`channel_analytics`, `video_analytics`) ignorées silencieusement (`index.ts:752-780`). |
| **4. Traitement stats** | `videoProcessor.ts` (`processVideos`) | Chaîne à 0 vidéo ; faux positifs dans `detectContentType` (ex : titre avec un nombre classé `"liste"`). |
| **5. Métriques & Tendances** | `youtubeAnalytics.ts` (`fetchVideoMetricsBatch`, `fetchRetentionCurve`, `fetchNicheTrends`) | Pas de retry sur 429/401 ; batch non découpé si >50 IDs ; erreur API YouTube masquée en `'DEAD'`. |
| **6. Audit IA + Zod** | `index.ts` (`analyzeChannelFlow`) | Groq renvoie un JSON invalide ou non conforme à `AnalysisResultSchema` → crash sans fallback. |
| **7. Décision & Retour UI** | `decisionEngine.ts` (`generateNextDecision`) → `decisions.routes.ts` | Absence de table `youtube_search_cache` (cache ignoré silencieusement) ; timeout Render si Cold Start + appels séquentiels. |

---

## 3. Diagnostic du blocage OAuth / import vidéos

### 3.1 Localisation du code OAuth
- **Génération de l'URL** : `frontend/src/app/core/services/youtube.service.ts:28-43` (`YouTubeService.getOAuthUrl`), appelée depuis `connect.component.ts:282` et `onboarding.component.ts:233`.
- **Callback frontend** : `frontend/src/app/features/dashboard/connect/callback/callback.component.ts:65-96` (`CallbackComponent.processCallback`), route déclarée dans `app.routes.ts:30-33`.
- **Échange de code & stockage** : `backend/src/routes/auth.routes.ts:10-92` (`POST /auth/youtube/callback`), protégé par `authMiddleware` (`backend/src/middleware/auth.middleware.ts:13-53`).
- **Rafraîchissement des tokens** : `backend/src/auth.service.ts:32-123` (`refreshAccessToken`, `getValidYouTubeAccessToken`, `getValidYouTubeClient`, `clearYouTubeTokens`).

### 3.2 Hypothèses classées de la plus probable à la moins probable

1. **Désalignement de `redirect_uri` entre le frontend et le backend (Très probable)**
   - *Code* : `youtube.service.ts:34` envoie `redirect_uri: ${window.location.origin}/dashboard/connect/callback`, alors que `auth.routes.ts:21-25` instancie `google.auth.OAuth2` avec `process.env.GOOGLE_CALLBACK_URL`. Si `GOOGLE_CALLBACK_URL` diffère de l'URL d'origine (ex. local vs `https://getnerra.vercel.app`, ou ancienne URL `/auth/callback`), Google refuse l'échange (`redirect_uri_mismatch`).
   - *Test pour confirmer/écarter* : Inspecter la requête `POST /auth/youtube/callback` dans l'onglet Network du navigateur et les logs backend ; comparer `GOOGLE_CALLBACK_URL` (`.env` et Render) avec `window.location.origin + '/dashboard/connect/callback'` et les URI autorisées dans Google Cloud Console.

2. **Échec de `authMiddleware` (401) sur le callback sans `authGuard` (Probable)**
   - *Code* : La route `/dashboard/connect/callback` (`app.routes.ts:30-33`) n'a pas d'`authGuard`. Au retour de Google, `CallbackComponent` appelle immédiatement `handleCallback(code)` → `supabase.getUser()` et `authInterceptor` (`supabase.getSession()`). Si la session Supabase n'est pas encore restaurée (ou si l'utilisateur a changé de domaine/onglet), aucun token `Bearer` n'est envoyé et le backend répond `401 Unauthorized`.
   - *Test* : Vérifier le code HTTP de `POST /auth/youtube/callback` dans DevTools (401 vs 500).

3. **Le callback OAuth ne déclenche pas l'import des vidéos (Certain sur le flux nominal)**
   - *Code* : `connect/callback/callback.component.ts:88-90` redirige vers `/dashboard/decision` juste après `/auth/youtube/callback`, sans jamais appeler `youtubeService.importData()`. L'utilisateur est ensuite redirigé par `onboardingGuard` vers `/dashboard/ai-insights` (ou `/onboarding`), où `importData()` est entouré d'un `try/catch` qui avale l'erreur (`ai-insights.component.ts:430-433`, `onboarding.component.ts:273-277`). Si l'import échoue silencieusement, `video_analytics` reste vide.
   - *Test* : Vérifier si `POST /importYouTube` est appelé après le callback, son statut HTTP, et le contenu des tables `profiles` et `video_analytics` dans Supabase.

4. **Expiration du `refresh_token` (app Google en mode Test = 7 jours) ou `refresh_token` non renvoyé (Probable après 4 mois de pause)**
   - *Code* : `auth.service.ts:56-61` : sur `invalid_grant`, `clearYouTubeTokens` efface les tokens en base et lève `YouTubeDisconnectedError`. De plus, si l'app Google Cloud est en mode *Testing*, tout `refresh_token` expire au bout de 7 jours.
   - *Test* : Vérifier dans les logs backend la présence de `[AUTH] Token refresh failed: { error: 'invalid_grant' }` ou de `⚠️ No refresh_token received from Google`.

5. **Blocage CORS ou Backend Render inaccessible / mauvais port (Probable en prod)**
   - *Code* : `index.ts:890` (`CLIENT_URL || "http://localhost:4200"`) et `index.ts:912` (`app.listen(3400)`). Si `CLIENT_URL` n'est pas configuré sur Render, les appels depuis `https://getnerra.vercel.app` sont bloqués par CORS.
   - *Test* : Appeler `GET https://nerra-backend-nx0i.onrender.com/health` et vérifier les en-têtes CORS dans DevTools.

### 3.3 Piste de correction
Aligner dynamiquement le `redirect_uri` lors de l'échange de code (en le validant côté backend contre une liste blanche d'origines autorisées `localhost:4200` et `https://getnerra.vercel.app`), attendre l'initialisation de la session Supabase avant d'appeler `/auth/youtube/callback`, puis enchaîner explicitement `importData()` avec gestion d'erreur visible avant de rediriger vers le dashboard.

---

## 4. Audit du backend

### 4.1 `videoProcessor.ts`
- `computeEngagementRate(likes, comments, views)` (`L50-57`) : `((likes + comments) / views) * 100` (retourne `0` si `views === 0`).
- `computeDaysSincePublished(publishedAt)` (`L59-66`) : minimum `1` jour si date valide, `0` si vide/invalide.
- `detectContentType(title)` (`L68-97`) : classement par regex (`liste`, `versus`, `tutoriel`, `vlog`, `clip`, `general`).
  - *Cas limites qui cassent* : `\b\d+\s` classe en `"liste"` tout titre contenant un nombre suivi d'un espace (ex : `"2026 bilan"`, `"Episode 4 test"`). De plus, la détection `"clip"` (Shorts) repose uniquement sur des mots-clés dans le titre ou `>= 3` hashtags, sans utiliser la durée réelle (`duration_seconds` n'est pas importé).
- `processVideos(videos)` (`L118-229`) : calcule `avgEngagement`, `topContentType`, `bestVideoIds` / `worstVideoIds` (top/bottom 3 parmi les vidéos `>= 10` vues si au moins 3 existent), `isOutlier` (`contentType !== topContentType && viewCount >= top20%`), `lastPublishedDaysAgo` et `avgDaysBetweenPublications`.
  - *Cas limites* : si la chaîne a moins de 5 vidéos, `top20Index = Math.ceil(length * 0.2) = 1` → seule la vidéo n°1 en vues peut être outlier. Si `publishedAt` est identique sur plusieurs vidéos, `avgDaysBetweenPublications` vaut `0`.

### 4.2 `youtubeAnalytics.ts`
- `fetchVideoMetricsBatch(videoIds, accessToken, channelId)` (`L79-149`) : interroge `youtubeanalytics.googleapis.com/v2/reports` sur 90 jours (`views, estimatedMinutesWatched, averageViewDuration`). *Failles* : aucun découpage par lots (si 50+ IDs, risque de dépasser la limite de filtre/URL), aucun retry sur 401/429, et les erreurs HTTP retournent silencieusement `{}`.
- `fetchRetentionCurve` & `getKeyRetentionPoints` (`L151-262`) : récupère `audienceWatchRatio` pour `ORGANIC` et extrait `at30s` (proche de `0.1`), `atHalf` (`0.5`), et `dropPoint` (plus forte chute entre deux points consécutifs).
- `fetchNicheTrends(niche, apiKey)` (`L264-322`) : appelle YouTube Data API `search.list` (`100` unités de quota par appel !) + `videos.list`, filtre `#shorts`/`tiktok`, trie par `hasMaxRes` puis vues. Coûteux en quota (10 000 unités/jour par défaut sur YouTube Data API).
- `extractKeywordsWithAI` (`L401-433`) : contrairement à l'attendu ("Gemini Flash"), utilise **`openai/llama-3.3-70b-versatile`** (Groq), avec fallback sur `extractKeywords` (`L29-46`, liste de stop-words français uniquement).
- `fetchMarketContext` (`L441-577`) : lit/écrit dans `youtube_search_cache` (TTL 24h), appelle `youtubeClient.search.list` (100 unités de quota) + `videos.list`, sinon fallback sur Google Suggest (`fetchAutocompleteSuggestion`, `suggestqueries.google.com`). *Faille* : toute erreur (y compris quota YouTube dépassé `403`) tombe dans le `catch` et renvoie `marketStatus: 'DEAD'`, faussant le diagnostic marché.
- `analyzeThumbnail` (`L324-399`) : appel REST à Google Cloud Vision API ; importée dans `decisionEngine.ts:1881` pour `evaluateThumbnailBase64` (qui utilise ensuite Gemini Flash) — *à vérifier* si elle est encore appelée dans `decisionEngine.ts:1887-1980`.

### 4.3 `decisionEngine.ts`
Fichier monolithique de **2 129 lignes** regroupant le moteur de décision, le calcul de tension stratégique, le mode `ASSISTED`/`PILOT`, le protocole `REBOOT`, et tout le Workshop (concepts, brainstorm, titres, miniatures).
- **Valeurs codées en dur & règles rigides** :
  - Seuils fixes : `15` décisions vérifiées minimum pour quitter `ASSISTED`, `3` `VALIDATED` consécutives pour passer en `PILOT`, `2` `FAILED` pour redescendre (`L207-251`), `+5%` d'amélioration pour valider une décision (`evaluateDecision`, testé dans `decisionEngine.test.ts:76-100`).
  - `engine_version: "v1.0-llama3.3"` codé en dur (`L902`).
  - `getSupabase()` (`L134`) ré-instancie un client Supabase au lieu de réutiliser `backend/src/lib/supabase.ts`.
- **Appels externes fragiles** : `brainstormConcept` (`L1442-1502`) fait des boucles séquentielles de `search.list` (coûtant potentiellement 500+ unités de quota YouTube par brainstorm) avec `YOUTUBE_API_KEY`.

### 4.4 Orchestration et filtrage d'hallucinations
- Dans `index.ts` (`analyzeChannelFlow`, `L138-613`), le prompt impose `AnalysisResultSchema` (Zod) avec `temperature: 0.1` et `response_format: { type: "json_object" }`.
- **Fiabilité réelle du filtrage** :
  1. Le filtre post-génération (`L573-592`) ne vérifie que `patterns.toAvoid[].videoTitle` et `patterns.toRepeat[].videoTitle` contre `allowedTitles`. Il **ne filtre pas** les titres ou chiffres cités dans `statusExplanation`, `engagementContext` ou `recommendation.proof`.
  2. Dans `decisionEngine.ts` (`generateNextDecision`, `L791-806`), le schéma demande `cited_videos`, mais **aucune vérification post-génération** ne contrôle que ces vidéos existent réellement dans le dataset.
  3. **JSON invalide ou incohérent** : il n'y a **aucun retry ni parsing de secours** si Groq/Genkit rejette la validation Zod — l'exception remonte directement en `500` (le fichier `backend/raw_llama_output.json` présent dans le repo témoigne d'ailleurs de ces sorties brutes problématiques).

---

## 5. Base de données et déploiement

### 5.1 Schéma Supabase et incohérences
Migrations `DB/01_base_schema.sql` à `DB/09_add_score_to_logs.sql` :
- **Tables présentes** : `profiles`, `ai_analyses`, `channel_analytics`, `content_suggestions`, `growth_plans`, `user_niches`, `video_analytics`, `decisions`, `ai_logs`, vue `channel_tension`, plus `auth_users_proxy` (table vide de conception).
- **Incohérences critiques** :
  1. **`youtube_search_cache` absente des migrations SQL** : `youtubeAnalytics.ts:455-564` lit et écrit `youtube_search_cache (query, result_data, updated_at)`, mais aucune migration `DB/*.sql` ne crée cette table. *À vérifier* dans le SQL Editor de Supabase si elle a été créée manuellement.
  2. **Contraintes `UNIQUE` sans `user_id`** : `channel_analytics` (`unique_channel_date (channel_id, date)`) et `video_analytics` (`unique_video_id (video_id)`) ne incluent pas `user_id` — deux utilisateurs connectant la même chaîne s'écrasent mutuellement.
  3. **Tables inutilisées** : `content_suggestions` et `growth_plans` sont définies dans `01_base_schema.sql` mais non utilisées dans `backend/src/` ni `frontend/src/`.

### 5.2 Politiques de sécurité (RLS)
- RLS activé sur les tables principales dans `DB/02_rls_and_triggers.sql` (`auth.uid() = user_id` / `id`), et vue `channel_tension` passée en `security_invoker = true` (`08_channel_tension_security_invoker.sql`).
- **Failles / Alertes** :
  1. `DB/06_ai_logs.sql:25-27` : `CREATE POLICY "Service role can insert logs" ON ai_logs FOR INSERT WITH CHECK (true);` — sans clause `TO service_role`, n'importe quel utilisateur authentifié (ou anonyme) peut insérer des lignes dans `ai_logs`.
  2. `profiles` contient `youtube_access_token` et `youtube_refresh_token` en clair, et `SupabaseService.getProfile()` (`supabase.service.ts:101-108`) fait `select('*')`, exposant ces tokens au navigateur.

### 5.3 Configuration Render & Landing page
- **Render (`backend/render.yaml`)** : `buildCommand: npm install && npm run build`, `startCommand: npm start`, `NODE_ENV=production`.
  - **Problème bloquant** : `backend/src/index.ts:912` écoute sur `3400` en dur au lieu de `process.env.PORT || 3400`. Sur Render (qui injecte `PORT`, souvent `10000`), le service risque de ne pas répondre au proxy Render.
  - **CORS** : `CLIENT_URL` doit impérativement être défini sur Render à `https://getnerra.vercel.app`.
  - **Plan gratuit Render** : mise en veille après 15 min d'inactivité (cold start ~30-50s) pouvant provoquer des timeouts lors des appels IA chaînés. Endpoint `/health` disponible (`index.ts:905`).
- **Landing page & environnements** :
  - La landing page est intégrée dans la SPA Angular (`LandingComponent`, route `/`) et pointe vers `/login` et `/signup` (`Confidentialité` et `CGU` sont des liens `href="#"`).
  - **Attention** : `frontend/src/environments/environment.ts` (dev) et `environment.prod.ts` (prod) pointent vers **deux projets Supabase différents** (`xjpahvdpzbnybkehhyeu` vs `logfwxffbzpqrcgzrkwl`).

---

## 6. Qualité et dette technique

- **Tests existants** : Un seul fichier backend (`backend/src/__tests__/decisionEngine.test.ts`, 262 lignes) couvrant 5 fonctions de `decisionEngine.ts` avec mocks complets (Supabase, `googleapis`, `youtubeAnalytics`, IA). Aucun test réel pour `index.ts`, `auth.routes.ts`, `videoProcessor.ts`, `youtubeAnalytics.ts`, ni tests E2E.
- **Gestion des erreurs & logs** : `logAiInteraction` (`logger.ts`) est en fire-and-forget ; `importYouTubeFlow` ignore les erreurs Supabase ; `fetchMarketContext` transforme toute erreur API en `'DEAD'` ; plusieurs `catch` frontend avalent les erreurs (`ai-insights.component.ts:432`, `onboarding.component.ts:276`).
- **Secrets & Git** : Aucune clé secrète serveur (`SERVICE_ROLE_KEY`, `GEMINI_API_KEY`, `GROQ_API_KEY`, `GOOGLE_CLIENT_SECRET`) trouvée en dur dans `src/` ni suivie dans Git (`.env` et `.env.local` sont dans `.gitignore`). En revanche, plusieurs fichiers de debug/logs (`backend/*.log`, `backend/*.txt`, `frontend/ts-resolve.log`) sont suivis dans Git. *(Historique complet des anciens commits non audité — à vérifier via `git log -p` par prudence).*
- **Code mort / Doublons / Taille** : Scripts JS ad-hoc à la racine de `backend/` (`check-*.js`, `test_genkit.js`, `fetch_ai_logs_full.js`), `decisionEngine.ts` (2 129 lignes), `index.ts` (914 lignes), `getSupabase()` dupliqué dans `decisionEngine.ts`.
- **Sécurité** : `authMiddleware` protège correctement contre l'IDOR en écrasant `userId` avec `user.id`, mais : pas de validation Zod sur les bodies de `decisions.routes.ts` et `auth.routes.ts`, pas de rate limiting sur les routes IA coûteuses, et `ai_logs` INSERT ouvert via RLS.

---

## 7. Ce qui marche, ce qui ne marche pas

| Fonctionnalité | État | Preuve (fichier / comportement observé) | Bloquant principal |
| :--- | :--- | :--- | :--- |
| **Landing page** | Fonctionnel (hors liens légaux) | `landing.component.ts` / `.html`, `vercel.json` | Liens CGU / Confidentialité en `href="#"` |
| **Auth Supabase (Email / Google)** | Partiel | `supabase.service.ts`, `auth/callback` | `signInWithGoogle` ne stocke pas les tokens YouTube |
| **OAuth YouTube & Callback** | **Cassé** | `youtube.service.ts:34` vs `auth.routes.ts:24`, `app.routes.ts:31` | `redirect_uri_mismatch` + absence d'`authGuard` / session |
| **Import vidéos YouTube** | **Cassé / Non déclenché** | `connect/callback` ne l'appelle pas ; `index.ts:752-780` | Non chaîné au callback + erreurs upsert ignorées |
| **Traitement vidéo (`videoProcessor`)** | Fonctionnel (cas simples) | `videoProcessor.ts` | Heuristiques regex fragiles sur titres |
| **Audit IA chaîne (`analyzeChannel`)** | Partiel | `index.ts:138-613`, `ai-insights.component.ts` | Dépend de l'import ; pas de retry JSON invalide |
| **Détection de niches** | Partiel | `index.ts:787-884`, `niche-detector.component.ts` | Dépend de l'import et de la table `user_niches` |
| **Moteur de décision & Workshop** | Partiel (testé unitairement) | `decisionEngine.ts`, `decisionEngine.test.ts` | Table `youtube_search_cache` manquante en SQL ; quotas YouTube |
| **Déploiement Backend Render** | **Cassé / Risqué** | `index.ts:912`, `index.ts:890`, `render.yaml` | Port `3400` codé en dur + `CLIENT_URL` CORS manquante |

---

## Top 5 des priorités pour un premier parcours E2E fonctionnel

1. **Débloquer le serveur Render (Port & CORS)** — *Effort : Petit*
   - Utiliser `process.env.PORT || 3400` dans `backend/src/index.ts:912` et vérifier `CLIENT_URL` sur Render (autoriser `http://localhost:4200` et `https://getnerra.vercel.app`).
2. **Corriger le flux OAuth YouTube + chaînage de l'import** — *Effort : Moyen*
   - Aligner `redirect_uri` entre `youtube.service.ts` et `auth.routes.ts`, sécuriser l'attente de session Supabase dans `connect/callback`, vérifier les erreurs d'upsert dans `importYouTubeFlow`, et lancer `importData()` automatiquement après connexion réussie.
3. **Resynchroniser les migrations SQL et les deux projets Supabase** — *Effort : Petit*
   - Ajouter la migration de `youtube_search_cache`, restreindre la policy INSERT de `ai_logs` à `TO service_role`, et vérifier si dev (`environment.ts`) et prod (`environment.prod.ts`) ont bien les mêmes tables/colonnes.
4. **Fiabiliser les appels IA & erreurs silencieuses** — *Effort : Moyen*
   - Ajouter un mécanisme de retry / fallback si Groq renvoie un JSON invalide dans `analyzeChannelFlow` / `generateNextDecision`, et distinguer les erreurs de quota YouTube (`403`/`429`) d'un sujet `'DEAD'` dans `fetchMarketContext`.
5. **Ajouter des tests d'intégration sur le parcours critique** — *Effort : Moyen*
   - Couvrir `videoProcessor.ts`, `auth.routes.ts` (mock Google) et `importYouTubeFlow` avec Vitest avant de reprendre de nouvelles features.

---

## Top 5 des fichiers / fonctions critiques à comprendre en priorité

1. **[backend/src/index.ts](file:///g:/mes-stack/monthly-youtube-growth/backend/src/index.ts)** (`analyzeChannelFlow`, `importYouTubeFlow`, config Express) : C'est la colonne vertébrale du serveur ; il orchestre les 4 flows Genkit, le port d'écoute, le CORS et la sauvegarde des données importées et analysées.
2. **[backend/src/routes/auth.routes.ts](file:///g:/mes-stack/monthly-youtube-growth/backend/src/routes/auth.routes.ts)** & **[backend/src/auth.service.ts](file:///g:/mes-stack/monthly-youtube-growth/backend/src/auth.service.ts)** : Tout le cycle de vie des tokens Google/YouTube (échange du code, stockage dans `profiles`, rafraîchissement automatique) s'y trouve.
3. **[frontend/src/app/core/services/youtube.service.ts](file:///g:/mes-stack/monthly-youtube-growth/frontend/src/app/core/services/youtube.service.ts)** & **[connect/callback/callback.component.ts](file:///g:/mes-stack/monthly-youtube-growth/frontend/src/app/features/dashboard/connect/callback/callback.component.ts)** : Point d'entrée côté client pour lancer l'OAuth Google, récupérer le `code` et déclencher l'import.
4. **[backend/src/youtubeAnalytics.ts](file:///g:/mes-stack/monthly-youtube-growth/backend/src/youtubeAnalytics.ts)** (`fetchMarketContext`, `extractKeywordsWithAI`, `fetchNicheTrends`) : Contient toute la logique de cache 24h, l'extraction SEO et la détection "Blue Ocean" via YouTube + Google Suggest.
5. **[backend/src/decisionEngine.ts](file:///g:/mes-stack/monthly-youtube-growth/backend/src/decisionEngine.ts)** (`generateNextDecision`, `calculateStrategicTensionScore`, `evaluateDecision`) : Cœur stratégique de Nerra (génération d'une décision unique, gestion des refus et évaluation des résultats).

---

## À revoir — évaluation des titres

Lors de l’essai de l’atelier avec un edit sur Toph Beifong, Nerra a attribué 3/10 au titre personnalisé et l’a jugé trop vague et hors sujet. Le titre évoquait le maître de la Terre d’Avatar. L’utilisateur estime qu’il correspond bien au sujet.

À examiner plus tard avec des exemples variés. Vérifier si l’évaluation reconnaît les références indirectes au personnage et à son univers, ainsi que la pertinence des critères de notation. Ce cas reste une observation à confirmer.

## Questions ouvertes (impossibles à vérifier sans exécution / accès externe)

1. **Google Cloud Console** : L'application OAuth est-elle toujours en mode *Testing* (expiration des tokens à 7 jours) ou *Production*, et quelles sont exactement les `Authorized redirect URIs` enregistrées ?
2. **Render** : Quelles variables d'environnement (`CLIENT_URL`, `GOOGLE_CALLBACK_URL`, `GROQ_API_KEY`, `GEMINI_API_KEY`, `YOUTUBE_API_KEY`, `SUPABASE_*`) sont actuellement configurées dans le dashboard Render ?
3. **Supabase (Dev vs Prod)** : La table `youtube_search_cache` existe-t-elle déjà en base (créée manuellement hors scripts `DB/`) sur les deux projets (`xjpahvdpzbnybkehhyeu` et `logfwxffbzpqrcgzrkwl`) ? Les migrations `01` à `09` ont-elles toutes été appliquées sur les deux environnements ?
4. **Tests & Builds locaux** : `npm run build` et `npm test` passent-ils actuellement sur ce nouveau PC (versions Node.js/npm installées) ?
5. **Quotas & Clés API** : Les clés `GROQ_API_KEY`, `GEMINI_API_KEY` et `YOUTUBE_API_KEY` présentes dans `backend/.env` sont-elles toujours valides et sous quota ?
