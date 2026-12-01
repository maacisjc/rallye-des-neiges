# Admin Force Advance & Silent Teammate Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Permettre à l'organisateur de débloquer manuellement une équipe face à une balise enneigée/arrachée via une RPC atomique traçable, et synchroniser silencieusement l'avancement entre coéquipiers toutes les 15 secondes sans clignotement de la carte.

**Architecture:** Ajout d'une fonction PostgreSQL `force_advance_step(p_team_id uuid, p_admin_note text)` (`SECURITY DEFINER`, verrou `FOR UPDATE`, écriture traçable dans `scans`) exposée uniquement via `POST /api/admin` (`action: 'force_advance_step'`), reliée à un bouton `⏭️ Valider l'étape` avec confirmation dans le Bloc 3 de `/admin`. Côté joueur (`app/page.tsx`), mise en place d'un polling `setInterval(..., 15000)` pausé quand `document.hidden === true` et arrêté quand le parcours est terminé, ne déclenchant ni spinner ni re-render inutile de `SkiMap` grâce à la comparaison de payload, avec notification discrète si `current_step` progresse.

**Tech Stack:** Next.js 16 App Router, TypeScript, Tailwind CSS, Supabase PostgreSQL (RPC `PL/pgSQL`), React hooks.

**Spec:** Demande utilisateur du 2026-12-01 + choix brainstorming validé (Option 1 : bandeau discret quand un coéquipier valide une balise).

## Global Constraints

- Conserver l'architecture existante (`app/` à la racine, routes API serveur avec `SUPABASE_SERVICE_ROLE_KEY`, RLS strict sans accès `anon`).
- Protection `/admin` via cookie HttpOnly signé HMAC (`isAdminAuthorized(req)`).
- Confirmation explicite (`confirm(...)`) avant toute validation manuelle côté admin.
- Aucune régression `npm run lint`, `npx tsc --noEmit`, `npm run build` (0 erreur, 0 warning).
- Vérification complète par test end-to-end avant de déclarer terminé (`verification-before-completion`).

## Review Focus

- **Double-clic ou concurrence `force_advance_step` :** Deux clics rapides ou un scan simultané d'un joueur ne doivent jamais faire avancer deux étapes ni échouer sans verrou ; la RPC utilise `SELECT ... FOR UPDATE` et `ON CONFLICT DO NOTHING`.
- **Équipe sans parcours ou déjà terminée :** `force_advance_step` sur une équipe avec `beacon_order = '{}'` doit renvoyer `400`, et sur `current_step >= total_steps` doit renvoyer `409`.
- **Fallback si la RPC SQL n'est pas encore déployée :** `POST /api/admin` doit basculer proprement sur une mise à jour conditionnelle (`.eq('current_step', currentStep)`) si Postgres renvoie `PGRST202` / `42883`.
- **Polling quand l'onglet est caché ou parcours terminé :** Aucun appel réseau `GET /api/team/state` ne doit partir si `document.hidden === true`, si l'équipe est déconnectée, ou si `isCompleted === true`.
- **Stabilité de `SkiMap` pendant le polling :** Aucun état `loading` / `refreshing` modifié, et `setTeamState` ignoré si le payload JSON est identique au précédent.

---

### Task 1: RPC atomique `force_advance_step` & traçabilité `scans`

**Files:**
- Modify: `supabase/schema.sql:62-92,265-352`

**Interfaces:**
- Produces SQL function: `public.force_advance_step(p_team_id uuid, p_admin_note text DEFAULT 'Validation manuelle admin') RETURNS jsonb`
- Modifies table `public.scans`: columns `validated_by_admin boolean NOT NULL DEFAULT false`, `admin_note text NULL`

- [ ] **Step 1: Ajouter les colonnes de traçabilité sur `public.scans` dans `supabase/schema.sql`**
  Ajouter `validated_by_admin boolean NOT NULL DEFAULT false` et `admin_note text NULL` via `ALTER TABLE public.scans ADD COLUMN IF NOT EXISTS ...`.

- [ ] **Step 2: Ajouter la fonction `public.force_advance_step(uuid, text)` dans `supabase/schema.sql`**
  `SECURITY DEFINER`, verrou `FOR UPDATE` sur `public.teams`, vérifications `NOT FOUND` (`404`), `v_order_len = 0` (`400`), `current_step >= v_order_len` (`409`), incrément `current_step`, insertion dans `scans` avec `validated_by_admin = true` et `admin_note`, récupération `beaconName`, `clue` et `nextBeacon`, et `GRANT EXECUTE ... TO service_role`.

- [ ] **Step 3: Vérifier la syntaxe SQL**
  Vérifier la cohérence des noms de colonnes, index uniques (`scans_team_step_uidx`) et permissions `REVOKE`/`GRANT` dans `supabase/schema.sql`.

---

### Task 2: Action serveur `force_advance_step` dans `POST /api/admin`

**Files:**
- Modify: `app/api/admin/route.ts:1-20,205-220`

**Interfaces:**
- Consumes: `public.force_advance_step` RPC + `isAdminAuthorized(req)`
- Produces: `POST /api/admin` `{ action: 'force_advance_step', teamId: string, note?: string }` -> `{ success: true, teamId, teamName, stepNumber, totalSteps, beaconName, isCompleted }`

- [ ] **Step 1: Valider `teamId` (format UUID) dans `POST /api/admin`**
  Vérifier que `body.action === 'force_advance_step'` valide `teamId` contre `UUID_REGEX` (`400` si invalide).

- [ ] **Step 2: Appeler la RPC `force_advance_step` avec fallback conditionnel**
  Appeler `supabase.rpc('force_advance_step', { p_team_id: teamId, p_admin_note: note })`, propager les statuts `400/404/409`, et prévoir le fallback (`PGRST202`/`42883`) avec mise à jour atomique `.eq('current_step', currentStep)` et insertion dans `scans`.

- [ ] **Step 3: Vérifier le typage TypeScript**
  Run: `npx tsc --noEmit`
  Expected: PASS (exit code 0).

---

### Task 3: Bouton de secours `⏭️ Valider l'étape` dans `/admin`

**Files:**
- Modify: `app/admin/page.tsx:30-38,315-355,645-705`

**Interfaces:**
- Consumes: `POST /api/admin` `{ action: 'force_advance_step', teamId }`

- [ ] **Step 1: Ajouter l'état `advancingTeamId` et le handler `handleForceAdvanceStep(team, activeBeaconName)`**
  Demander confirmation via `window.confirm(...)`, envoyer `POST /api/admin` avec `action: 'force_advance_step'`, afficher le message de confirmation dans `statusMsg`, puis rafraîchir les données via `fetchAdminData()`.

- [ ] **Step 2: Mettre à jour l'affichage du Bloc 3 dans `app/admin/page.tsx`**
  Afficher le nom de la balise cible courante (`beaconMap.get(t.beacon_order[t.current_step])?.name`) et le bouton `⏭️ Valider l'étape` uniquement lorsque `total > 0 && t.current_step < total`.

- [ ] **Step 3: Vérifier lint et compilation**
  Run: `npm run lint` et `npx tsc --noEmit`
  Expected: PASS (0 erreur, 0 warning).

---

### Task 4: Polling silencieux 15 s & bandeau coéquipier sur `app/page.tsx`

**Files:**
- Modify: `app/page.tsx:25-135,345-415`

**Interfaces:**
- Consumes: `GET /api/team/state`
- Produces: Rafraîchissement silencieux toutes les 15 s (pausé si `document.hidden`, arrêté si `!teamState || isCompleted || total_steps === 0`) + bandeau discret temporaire si `current_step` augmente.

- [ ] **Step 1: Ajouter la détection de changement par signature JSON (`lastStateSignatureRef`) et suivi d'étape (`lastKnownStepRef`)**
  Ne mettre à jour `teamState` que si `JSON.stringify(data) !== lastStateSignatureRef.current`. Lors d'un appel avec `notifyOnAdvance: true`, si `data.team.current_step > lastKnownStepRef.current` pour la même équipe, afficher `🎉 Étape ${data.team.current_step} validée par un coéquipier !` pendant 6 secondes.

- [ ] **Step 2: Configurer le `setInterval(..., 15000)` et la pause sur `document.hidden`**
  Dans un `useEffect` dédié dépendant de `teamState?.team.id`, `teamState?.team.total_steps` et `teamState?.isCompleted`, lancer l'intervalle uniquement quand le parcours est actif et non terminé, et ignorer le tick si `document.hidden` est vrai.

- [ ] **Step 3: Ajouter le rendu du bandeau discret et vérifier lint/typecheck/build**
  Run: `npm run lint && npx tsc --noEmit && npm run build`
  Expected: exit code 0.

---

### Task 5: Vérification End-to-End (Evidence Before Claims)

**Files:**
- Test via script Node éphémère sur `next start -p 3099` + nettoyage de l'équipe de test.

- [ ] **Step 1: Vérifier `npm run lint`, `npx tsc --noEmit`, `npm run build` après la dernière édition**
- [ ] **Step 2: Exécuter le scénario E2E complet contre le serveur de production**
  Tester :
  1. `POST /api/admin` `force_advance_step` sans session admin -> `401`.
  2. `POST /api/admin` `force_advance_step` sur une équipe sans parcours -> `400`.
  3. Attribuer `[b1, b2]` à une équipe de test temporaire :
     - `force_advance_step` étape 1 -> `200`, `stepNumber: 1`, `beaconName: b1.name`.
     - `GET /api/team/state` -> `current_step: 1`, `activeBeacon: b2`, `unlockedClues: [clue 1]`, et présence de la trace dans `scans`.
     - `force_advance_step` étape 2 -> `200`, `isCompleted: true`.
     - `force_advance_step` alors que le parcours est déjà terminé -> `409`.
  4. Nettoyage de l'équipe de test temporaire et arrêt du serveur sur port 3099.
