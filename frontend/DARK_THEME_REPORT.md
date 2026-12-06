# Rapport de Thème Clair / Sombre — Nerra Frontend

## 1. Architecture & Tokens créés

Le thème repose sur des variables CSS HSL définies dans `src/styles.css` (`:root` pour le mode clair, `:root.dark` pour le mode sombre par défaut), exposées dans Tailwind via `tailwind.config.js` (`darkMode: 'class'`) et pilotées par `ThemeService` (`'system' | 'light' | 'dark'`, défaut `'dark'`).

| Token CSS | Classe Tailwind | Usage | Clair (`:root`) | Sombre (`:root.dark`) |
| --- | --- | --- | --- | --- |
| `--background` | `bg-background` | Fond de page principal | `240 20% 98%` (`#f9f9fb`) | `240 10% 3.9%` (`#09090b`) |
| `--foreground` | `text-foreground` | Texte principal (WCAG AAA) | `240 10% 3.9%` (`#09090b`) | `0 0% 98%` (`#fafafa`) |
| `--surface` / `--card` | `bg-surface` / `bg-card` | Cartes, panneaux, modales | `0 0% 100%` (`#ffffff`) | `240 5.9% 10%` (`#18181b`) |
| `--surface-elevated` | `bg-surface-elevated` | Éléments surélevés, états actifs | `240 5% 96%` (`#f4f4f5`) | `240 3.7% 15.9%` (`#27272a`) |
| `--popover` | `bg-popover` | Tooltips, menus flottants | `0 0% 100%` | `240 5.9% 10%` |
| `--muted` / `--muted-foreground` | `bg-muted` / `text-muted-foreground` | Surfaces douces & texte secondaire (≥ 4.5:1) | `240 4.8% 95.9%` / `240 3.8% 40%` | `240 3.7% 15.9%` / `240 5% 64.9%` |
| `--primary` / `--primary-foreground` | `bg-primary` / `text-primary` | Accent violet Nerra | `262 83% 58%` / `0 0% 98%` | `252 96% 67%` (`#7C5CFC`) / `0 0% 98%` |
| `--success` / `--success-foreground` | `bg-success` / `text-success` | États validés / positifs | `161 94% 30%` / `0 0% 98%` | `158 64% 52%` / `240 10% 3.9%` |
| `--warning` / `--warning-foreground` | `bg-warning` / `text-warning` | Avertissements / en attente (`#b45309` clair) | `26 90% 37%` / `0 0% 98%` | `43 96% 56%` / `240 10% 3.9%` |
| `--danger` / `--danger-foreground` | `bg-danger` / `text-danger` | Erreurs / échecs | `347 77% 46%` / `0 0% 98%` | `351 95% 71%` / `240 10% 3.9%` |
| `--border` | `border-border` | Bordures de cartes et séparateurs | `240 5.9% 88%` | `240 3.7% 15.9%` |
| `--input` | `border-input` | Bordures des champs (≥ 3:1 en clair) | `240 4% 59%` | `240 3.7% 18.4%` |

---

## 2. Fichiers modifiés / créés

- **Lot 1 — Fondations** : `tailwind.config.js`, `src/styles.css`, `src/index.html`, `src/app/core/services/theme.service.ts` (nouveau), `src/app/app.component.ts`
- **Lot 2 — Partagés & Utilitaires** : `src/app/shared/components/niche-detector/niche-detector.component.ts`, `src/app/shared/components/nerra-loader/nerra-loader.component.ts`, `src/app/shared/utils/decision-status.util.ts`
- **Lot 3 — Dashboard Overview & Layout** : `src/app/features/dashboard/layout/dashboard-layout/dashboard-layout.component.html`, `src/app/features/dashboard/overview/overview.component.html`, `src/app/features/dashboard/overview/overview.component.css`, `src/app/features/dashboard/overview/overview.component.ts`
- **Lot 4 — Dashboard Decision** : `src/app/features/dashboard/decision/decision.component.html`
- **Lot 5 — AI Insights, Connect, Memory, AI Logs** : `src/app/features/dashboard/ai-insights/ai-insights.component.ts`, `src/app/features/dashboard/ai-insights/components/audit-score.component.ts`, `src/app/features/dashboard/connect/connect.component.ts`, `src/app/features/dashboard/connect/callback/callback.component.ts`, `src/app/features/dashboard/memory/memory.component.html`, `src/app/features/dashboard/memory/memory.component.css`, `src/app/features/dashboard/ai-logs/ai-logs.component.html`, `src/app/features/dashboard/ai-logs/ai-logs.component.ts`
- **Lot 6 — Landing, Auth & Onboarding** : `src/app/features/landing/landing.component.ts`, `src/app/features/landing/landing.component.html`, `src/app/features/auth/login/login.component.html`, `src/app/features/auth/signup/signup.component.html`, `src/app/features/auth/callback/callback.component.ts`, `src/app/features/onboarding/onboarding.component.ts`

---

## 3. Couleurs codées en dur conservées (justifiées)

- **Logo Google OAuth** (`login.component.html`, `signup.component.html`) : couleurs officielles `#4285F4`, `#34A853`, `#FBBC05`, `#EA4335`.
- **Bouton YouTube** (`connect.component.ts`, `onboarding.component.ts`) : rouge marque YouTube `bg-[#FF0000] hover:bg-[#CC0000] text-white`.
- **Carte décorative gradient dans le mockup Auth** (`login.component.html`, `signup.component.html`) : dégradé `from-violet-600 to-purple-700` avec barres `bg-white/40` et `bg-white`.
- **Palette `ngx-charts`** (`overview.component.ts`) : `#8b5cf6`, `#a78bfa`, `#7c3aed` (palette violette Nerra lisible sur fond clair et sombre).
- **Pre-bootstrap loader & `theme-color`** (`index.html`, `theme.service.ts`, `styles.css`) : valeurs hex `#09090b`, `#f9f9fb`, `#7C5CFC`, `#fafafa`, `#18181b`, `#a1a1aa`, `#52525b` nécessaires avant le chargement de Tailwind/CSS ou pour la balise `<meta name="theme-color">`.
- **`decision.model.ts`** : constantes hex `VERDICT_COLORS` non utilisées dans les templates HTML (laissées intactes car hors périmètre logique métier/modèles).
- **`app.component.html`** : template Angular CLI placeholder inutilisé (non référencé par `AppComponent`).

---

## 4. Points à vérifier visuellement & limites sans navigateur

Sans exécution dans un navigateur réel, les éléments suivants **n'ont pas pu être vérifiés visuellement** :
1. **Logo `nerra_dark.png` en mode clair** (`landing`, `login`, `signup`, `onboarding`, `dashboard-layout`) : si l'image PNG contient des tracés blancs sur fond transparent, elle sera peu visible sur fond clair sans variante `nerra_light.png`.
2. **Rendu réel `ngx-charts`** (`overview`) : axes, grilles et tooltips au survol dans les deux thèmes.
3. **Scrollbars et autofill navigateur** (`login`, `signup`, `decision`) sur Chrome/Edge/Firefox.
4. **`ngx-markdown`** : les styles globaux sont en place dans `styles.css`, mais aucun template n'utilise `<markdown>` actuellement.

---

## 5. Checklist de test visuel page par page (Sombre & Clair)

- [ ] **Landing (`/`)** : navbar, hero, mockup dashboard, cartes piliers, FAQ accordéon, footer.
- [ ] **Login (`/login`) & Signup (`/signup`)** : panneau marketing gauche, formulaire, inputs (bordure, focus, autofill), messages d'erreur/succès.
- [ ] **Auth Callback (`/auth/callback`) & Connect Callback (`/dashboard/connect/callback`)** : loader et état d'erreur/succès.
- [ ] **Onboarding (`/onboarding`)** : barre de progression, étape 1 (connexion + override ID), étape 2 (loader `decision`), étape 3 (aperçu).
- [ ] **Dashboard Layout (`/dashboard`)** : sidebar, état actif/inactif/hover, header, menu mobile.
- [ ] **Overview (`/dashboard`)** : bannière, carte Tension, KPIs, Laboratoire, graphiques `ngx-charts` (axes + tooltips), tableau Dernières vidéos, skeletons.
- [ ] **Decision (`/dashboard/decision`)** : header Mode + Tension, popup contexte, carte décision, Atelier étapes 1 à 5 (inputs/textareas, évaluations, upload miniature), historique, leviers résistés.
- [ ] **AI Insights (`/dashboard/ai-insights`)** : carte `hlmCard` (titre/description lisibles !), KPIs, patterns à éviter/multiplier, stratégie recommandée, `app-audit-score`.
- [ ] **Memory (`/dashboard/memory`)** : tableau historique, badges statut (`SUCCÈS`, `ÉCHEC`, `EN ATELIER`, `EN ÉVALUATION`, `IGNORÉE`).
- [ ] **Connect (`/dashboard/connect`)** : statut connexion, zone dépannage, input override ID.
- [ ] **AI Logs (`/dashboard/logs`)** : tableau, badges type/score, accordéon prompt/réponse.
- [ ] **Niche Detector** (panneau latéral) : états idle, loading, error, résultats, checkboxes.
