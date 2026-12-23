# Rallye des Neiges — Plan d'Amélioration Complet

> **Objectif** : Transformer l'application en produit **production-ready**, maintenable, accessible, performant et sécurisé.

---

## 📋 Phase 1 — Architecture & Code Quality (Semaine 1-2)

### 1.1 Extraction Hooks Custom
- [ ] `hooks/useTeamAuth.ts` — login/register/logout + cookie management
- [ ] `hooks/useTeamState.ts` — fetch dashboard state + realtime subscription
- [ ] `hooks/useOfflineQueue.ts` — IndexedDB queue + sync logic + conflict resolution
- [ ] `hooks/useGeolocation.ts` — watchPosition + permissions + fallback
- [ ] `hooks/useScan.ts` — scan mutation + optimistic update + toast feedback

### 1.2 Components Atomiques (Atomic Design)
```
components/
├── atoms/
│   ├── Button.tsx
│   ├── Input.tsx
│   ├── Badge.tsx
│   ├── Card.tsx
│   ├── Toast.tsx
│   └── Loader.tsx
├── molecules/
│   ├── AuthForm.tsx
│   ├── BeaconCard.tsx
│   ├── ClueCard.tsx
│   ├── TeamProgress.tsx
│   └── MapControls.tsx
├── organisms/
│   ├── Dashboard.tsx
│   ├── ScanResult.tsx
│   ├── AdminBeaconsPanel.tsx
│   ├── AdminCluesPanel.tsx
│   └── AdminTeamsPanel.tsx
└── templates/
    ├── PlayerLayout.tsx
    └── AdminLayout.tsx
```

### 1.3 Validation Schémas (Zod)
- [ ] `lib/schemas/auth.ts` — login/register payloads
- [ ] `lib/schemas/scan.ts` — scan request/response
- [ ] `lib/schemas/admin.ts` — beacon/clue/team CRUD
- [ ] Middleware `validateRequest(schema)` pour toutes les routes API

### 1.4 TypeScript Strict Mode
```json
// tsconfig.json additions
{
  "compilerOptions": {
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "noImplicitReturns": true,
    "noFallthroughCasesInSwitch": true
  }
}
```

### 1.5 Error Boundaries
- [ ] `components/ErrorBoundary.tsx` — wrapper avec fallback UI + Sentry reporting
- [ ] `app/global-error.tsx` — Next.js 16 global error page
- [ ] `app/error.tsx` — per-route error pages

---

## 📋 Phase 2 — Data Fetching & Real-time (Semaine 2-3)

### 2.1 TanStack Query (React Query) Setup
- [ ] `lib/queryClient.ts` — config global (retry, staleTime, cacheTime)
- [ ] `lib/queryKeys.ts` — factory keys typées
- [ ] `hooks/queries/useTeamDashboard.ts` — query + invalidation
- [ ] `hooks/mutations/useScanBeacon.ts` — mutation + optimistic update
- [ ] `hooks/mutations/useAdminActions.ts` — create/update/delete beacons/clues/teams

### 2.2 Supabase Realtime Integration
- [ ] `hooks/useRealtimeTeamState.ts` — subscribe to `teams` + `scans` changes
- [ ] `hooks/useRealtimeLeaderboard.ts` — classement live pour page d'accueil
- [ ] `hooks/useRealtimeAdmin.ts` — admin dashboard updates sans refresh

### 2.3 Offline-First PWA
- [ ] `public/sw.js` — Workbox service worker (precache + runtime caching)
- [ ] `lib/offline/db.ts` — IndexedDB wrapper (idb library)
- [ ] `hooks/useOfflineSync.ts` — background sync + conflict resolution (last-write-wins + server authority)
- [ ] `next.config.ts` — PWA manifest + service worker registration
- [ ] `app/offline.tsx` — fallback page offline

### 2.4 Optimistic UI Patterns
- [ ] Scan beacon → immediate UI update → rollback on error
- [ ] Admin actions → immediate list update → sync confirmation
- [ ] Route generation → skeleton loading → toast success/error

---

## 📋 Phase 3 — Accessibilité & UX (Semaine 3-4)

### 3.1 Audit a11y Complet (WCAG 2.1 AA)
| Critère | Action |
|---------|--------|
| **Contraste** | Vérifier toutes les couleurs (Tailwind slate/amber/emerald/orange) |
| **Focus visible** | `focus-visible:ring-2 focus-visible:ring-offset-2` sur tous les interactifs |
| **ARIA labels** | Boutons icon-only, map controls, modals |
| **Landmarks** | `<main>`, `<nav>`, `<section aria-labelledby>` |
| **Clavier** | Tab order logique, Escape pour fermer modals, Enter/Space sur boutons |
| **Screen readers** | `aria-live="polite"` pour toasts, `aria-busy` pour loading |
| **Réduction mouvement** | `@media (prefers-reduced-motion)` pour animations/confetti |

### 3.2 Design System Unifié
- [ ] `tailwind.config.ts` — tokens sémantiques (colors, spacing, radius, shadows)
- [ ] `components/ui/*` — composants de base avec variants (cva/class-variance-authority)
- [ ] Dark mode support (optionnel, via `class` strategy)

### 3.3 Feedback Visuel & Loading
- [ ] **Skeleton loaders** pour dashboard, map, admin panels
- [ ] **Sonner** (toast library) — remplacements des `setSyncMsg` ad-hoc
- [ ] **Progress indicators** pour actions longues (génération routes, sync offline)
- [ ] **Haptic feedback** (navigator.vibrate) sur mobile pour scan success/error

### 3.4 Map UX Mobile/Gants
- [ ] Boutons 56px+ (déjà fait ✓)
- [ ] Gesture handling : pinch-zoom, drag, double-tap
- [ ] Compass/heading indicator
- [ ] "Ma position" + "Voir la cible" sticky bottom bar
- [ ] Offline map tiles caching (MapLibre + MBTiles ou Cache API)

---

## 📋 Phase 4 — Testing & CI/CD (Semaine 4-5)

### 4.1 Tests Unitaires (Vitest + RTL)
```bash
npm i -D vitest @testing-library/react @testing-library/user-event jsdom @vitest/coverage-v8
```
- [ ] `hooks/__tests__/useTeamAuth.test.ts`
- [ ] `hooks/__tests__/useOfflineQueue.test.ts`
- [ ] `components/__tests__/AuthForm.test.tsx`
- [ ] `components/__tests__/ScanResult.test.tsx`
- [ ] `lib/__tests__/distance.test.ts`
- [ ] `lib/__tests__/schemas.test.ts`

### 4.2 Tests E2E (Playwright)
```bash
npm i -D @playwright/test
```
- [ ] `e2e/auth.spec.ts` — login/register/logout flow
- [ ] `e2e/scan.spec.ts` — scan beacon → clue unlock → next beacon
- [ ] `e2e/admin.spec.ts` — create beacon/clue, generate routes, force advance
- [ ] `e2e/offline.spec.ts` — scan offline → reconnect → sync
- [ ] `e2e/a11y.spec.ts` — axe-core automated a11y checks

### 4.3 CI/CD GitHub Actions
```yaml
# .github/workflows/ci.yml
jobs:
  lint:      # eslint + prettier
  typecheck: # tsc --noEmit
  test:      # vitest --coverage
  e2e:       # playwright (chromium, firefox, webkit)
  build:     # next build
  deploy:    # vercel (on merge to main)
```

### 4.4 Quality Gates
- [ ] Coverage minimum 80% (lignes, branches, fonctions)
- [ ] ESLint 0 warnings (config strict)
- [ ] TypeScript 0 errors
- [ ] Bundle size budget (`next-bundle-analyzer`)

---

## 📋 Phase 5 — Sécurité & Observabilité (Semaine 5-6)

### 5.1 Authentification Renforcée
- [ ] **Admin** : NextAuth.js (credentials + email magic link) ou **Clerk** (2FA, sessions, audit logs)
- [ ] **Teams** : Actuellement HMAC cookie OK, ajouter :
  - Rate limiting login (5 req/min/IP)
  - Password strength meter (zxcvbn)
  - Session revocation (admin can logout all teams)

### 5.2 Rate Limiting & Protection
- [ ] `lib/ratelimit.ts` — Upstash Ratelimit (Redis) ou Arcjet
- [ ] Middleware Next.js sur `/api/*` :
  - Auth endpoints: 10 req/min
  - Scan endpoint: 30 req/min/team
  - Admin endpoints: 60 req/min

### 5.3 Monitoring & Logging
| Outil | Usage |
|-------|-------|
| **Sentry** | Error tracking + performance (Next.js SDK) |
| **PostHog** | Product analytics (funnels, retention, feature flags) |
| **Vercel Analytics** | Web vitals (LCP, CLS, INP) |
| **Supabase Logs** | Database query performance, RLS violations |

- [ ] `lib/sentry.ts` — init + custom tags (teamId, beaconId, userAgent)
- [ ] `lib/analytics.ts` — PostHog events (scan, route_generated, admin_action)
- [ ] Alerting : error rate > 1%, p95 latency > 2s

### 5.4 Security Hardening
- [ ] CSP headers stricts (`next.config.ts` → `headers()`)
- [ ] COOP/COEP headers pour SharedArrayBuffer (si besoin WebAssembly)
- [ ] Dependency scanning (`npm audit`, `snyk`, `github dependabot`)
- [ ] Secrets rotation policy (Supabase keys, session secrets)

---

## 📋 Phase 6 — Fonctionnalités Avancées (Nice-to-have, Post-MVP)

### 6.1 Classement Temps Réel (Leaderboard)
- [ ] Page publique `/classement` avec Realtime Supabase
- [ ] Colonnes : Équipe, Étape actuelle, Temps total, Dernière balise
- [ ] Filtres : Par parcours, Par temps
- [ ] WebSocket fallback polling

### 6.2 Notifications Push
- [ ] `lib/push.ts` — VAPID keys + web-push library
- [ ] Service worker push event handler
- [ ] Opt-in UI dans dashboard équipe
- [ ] Events : "Étape validée par coéquipier", "Admin a forcé une étape", "Parcours généré"

### 6.3 Internationalisation (i18n)
- [ ] `next-intl` setup (FR/EN/IT)
- [ ] Routing : `/fr`, `/en`, `/it`
- [ ] Dictionnaires : `messages/fr.json`, `messages/en.json`, `messages/it.json`
- [ ] Date/number formatting locale-aware

### 6.4 Export & Reporting Admin
- [ ] `/admin/export` — CSV/Excel : équipes, scans, temps, parcours
- [ ] PDF rapport final (pdfkit ou @react-pdf/renderer)
- [ ] Statistiques : temps moyen/étape, taux completion, heatmap balises

### 6.5 Mode Spectateur / Affichage Public
- [ ] `/spectateur` — carte live toutes équipes (anonymisées)
- [ ] Affichage grand écran (chalet d'arrivée) — fullscreen auto-rotate
- [ ] QR code public pour rejoindre en spectateur

---

## 📦 Dépendances à Ajouter

### Production
```json
{
  "@tanstack/react-query": "^5.x",
  "zod": "^3.x",
  "sonner": "^1.x",
  "class-variance-authority": "^0.7.x",
  "clsx": "^2.x",
  "tailwind-merge": "^2.x",
  "idb": "^8.x",
  "workbox-window": "^7.x",
  "next-intl": "^3.x",
  "@sentry/nextjs": "^8.x",
  "posthog-js": "^1.x",
  "@upstash/ratelimit": "^1.x",
  "@upstash/redis": "^1.x",
  "web-push": "^3.x",
  "zxcvbn": "^4.x"
}
```

### Développement
```json
{
  "vitest": "^2.x",
  "@testing-library/react": "^16.x",
  "@testing-library/user-event": "^14.x",
  "jsdom": "^25.x",
  "@vitest/coverage-v8": "^2.x",
  "@playwright/test": "^1.x",
  "eslint-plugin-testing-library": "^6.x",
  "eslint-plugin-jsx-a11y": "^6.x",
  "axe-core": "^4.x",
  "@next/bundle-analyzer": "^14.x"
}
```

---

## 🎯 Ordre d'Exécution Recommandé

| Semaine | Focus | Livrables |
|---------|-------|-----------|
| **1** | Architecture | Hooks extraits, components atomiques, Zod schemas, TS strict |
| **2** | Data Layer | React Query, Realtime, Offline sync, PWA |
| **3** | Accessibilité | Audit a11y, Design system, Skeleton/Toast, Map UX |
| **4** | Tests | Vitest (unit), Playwright (E2E), CI/CD pipeline |
| **5** | Sécurité | NextAuth/Clerk admin, Rate limiting, Sentry/PostHog |
| **6** | Features | Leaderboard, Push, i18n, Export, Spectateur |

---

## ✅ Definition of Done (par phase)

- [ ] **Code** : PR reviewée, tests passants, lint/clean
- [ ] **Docs** : README mis à jour, ADR pour décisions majeures
- [ ] **Deploy** : Preview Vercel fonctionnel, smoke test passé
- [ ] **Monitoring** : Alertes configurées, dashboards créés

---

## 📝 Notes & Décisions Architecturales (ADR)

> À documenter au fil de l'eau dans `docs/adr/` :
- ADR-001 : Choix TanStack Query vs SWR
- ADR-002 : Stratégie offline (IndexedDB + Service Worker)
- ADR-003 : Auth admin (NextAuth vs Clerk vs custom)
- ADR-004 : i18n routing strategy
- ADR-005 : Map provider (Leaflet vs MapLibre GL)

---

*Document vivant — à mettre à jour à chaque phase terminée.*