-- ============================================================================
-- Rallye des Neiges — Salle d'attente (Lobby), mode Test & RLS serveur
-- Date : 2026-12-26
-- Exécuter dans Supabase -> SQL Editor (script 100% idempotent)
--
-- Tables existantes utilisées :
--   - public.teams        (équipes — pas de table users séparée)
--   - public.beacons      (balises physiques, coordonnées GPS, token NFC/QR)
--   - public.clues        (indices globaux)
--   - public.scans        (validations de scans)
--   - public.game_state   (état legacy conservé et synchronisé)
--   - public.checkpoints  (table legacy optionnelle, sécurisée si présente)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. Table public.game_settings (1 seule ligne : id = 1)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.game_settings (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  planned_start_time timestamptz NULL,
  is_started boolean NOT NULL DEFAULT false,
  registrations_open boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.game_settings
  ADD COLUMN IF NOT EXISTS planned_start_time timestamptz NULL,
  ADD COLUMN IF NOT EXISTS is_started boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS registrations_open boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- Initialisation alignée avec game_state si la ligne existe déjà
INSERT INTO public.game_settings (id, planned_start_time, is_started, registrations_open, updated_at)
VALUES (
  1,
  NULL,
  COALESCE(
    (SELECT status = 'running' FROM public.game_state WHERE id = 1),
    false
  ),
  true,
  now()
)
ON CONFLICT (id) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 2. Colonne is_test sur public.teams (bypass du lobby pour l'équipe de test)
-- ----------------------------------------------------------------------------
ALTER TABLE public.teams
  ADD COLUMN IF NOT EXISTS is_test boolean NOT NULL DEFAULT false;

-- ----------------------------------------------------------------------------
-- 3. Fonctions helper RLS (SECURITY DEFINER, search_path figé)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_game_started()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(
    (SELECT gs.is_started FROM public.game_settings gs WHERE gs.id = 1),
    false
  );
$$;

CREATE OR REPLACE FUNCTION public.are_registrations_open()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(
    (SELECT gs.registrations_open FROM public.game_settings gs WHERE gs.id = 1),
    true
  );
$$;

CREATE OR REPLACE FUNCTION public.is_test_team_member()
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_team_id uuid := NULL;
  v_claim text := NULL;
BEGIN
  -- 1) Si une session Supabase Auth existe avec auth.uid() = teams.id
  IF auth.uid() IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM public.teams t
      WHERE t.id = auth.uid() AND t.is_test = true
    ) THEN
      RETURN true;
    END IF;
  END IF;

  -- 2) Si un JWT custom Supabase expose le claim "team_id"
  v_claim := NULLIF(auth.jwt() ->> 'team_id', '');
  IF v_claim IS NOT NULL AND v_claim ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    v_team_id := v_claim::uuid;
    RETURN EXISTS (
      SELECT 1 FROM public.teams t
      WHERE t.id = v_team_id AND t.is_test = true
    );
  END IF;

  RETURN false;
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Vue publique du lobby : expose UNIQUEMENT le nom des équipes
--    (ni id, ni password, ni score, ni progression, ni beacon_order, ni is_test)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.lobby_teams AS
SELECT name
FROM public.teams
WHERE COALESCE(is_test, false) = false
ORDER BY LOWER(name) ASC;

-- ----------------------------------------------------------------------------
-- 5. Activation RLS & Policies strictes côté serveur
-- ----------------------------------------------------------------------------
ALTER TABLE public.game_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.beacons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clues ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.game_state ENABLE ROW LEVEL SECURITY;

-- Remise à plat propre des permissions de lecture/écriture publiques
REVOKE ALL ON TABLE public.game_settings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.beacons FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.clues FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.teams FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.scans FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.game_state FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.lobby_teams FROM PUBLIC, anon, authenticated;

-- Droits minimaux exposés à anon / authenticated :
-- - game_settings : lecture publique (Realtime + affichage du compte à rebours)
-- - lobby_teams   : lecture publique UNIQUEMENT sur la colonne name
-- - beacons/clues : jamais de lecture anon directe (surtout pas beacons.token) ;
--                   lecture authenticated uniquement si is_started = true ou équipe is_test
-- - teams         : insertion soumise à la policy registrations_open = true AND is_test = false
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT SELECT ON TABLE public.game_settings TO anon, authenticated;
GRANT SELECT (name) ON TABLE public.lobby_teams TO anon, authenticated;
GRANT SELECT (id, name, latitude, longitude) ON TABLE public.beacons TO authenticated;
GRANT SELECT (id, step_number, content) ON TABLE public.clues TO authenticated;
GRANT INSERT (name) ON TABLE public.teams TO anon, authenticated;

-- Accès complet réservé à service_role (routes API serveur Next.js / Admin)
GRANT ALL ON TABLE public.game_settings TO service_role;
GRANT ALL ON TABLE public.beacons TO service_role;
GRANT ALL ON TABLE public.clues TO service_role;
GRANT ALL ON TABLE public.teams TO service_role;
GRANT ALL ON TABLE public.scans TO service_role;
GRANT ALL ON TABLE public.game_state TO service_role;
GRANT SELECT ON TABLE public.lobby_teams TO service_role;

-- Policy game_settings : lecture publique, écriture strictement réservée à service_role
DROP POLICY IF EXISTS "Public read game_settings" ON public.game_settings;
CREATE POLICY "Public read game_settings"
  ON public.game_settings
  FOR SELECT
  TO anon, authenticated
  USING (true);

-- Policy beacons : lecture strictement bloquée tant que is_started = false (sauf équipe is_test)
DROP POLICY IF EXISTS "Read beacons when started or test team" ON public.beacons;
CREATE POLICY "Read beacons when started or test team"
  ON public.beacons
  FOR SELECT
  TO authenticated
  USING (public.is_game_started() OR public.is_test_team_member());

-- Policy clues : lecture strictement bloquée tant que is_started = false (sauf équipe is_test)
DROP POLICY IF EXISTS "Read clues when started or test team" ON public.clues;
CREATE POLICY "Read clues when started or test team"
  ON public.clues
  FOR SELECT
  TO authenticated
  USING (public.is_game_started() OR public.is_test_team_member());

-- Policy legacy public.checkpoints (si la table existe dans le projet)
DO $$
BEGIN
  IF to_regclass('public.checkpoints') IS NOT NULL THEN
    ALTER TABLE public.checkpoints ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE public.checkpoints FROM PUBLIC, anon, authenticated;
    GRANT SELECT ON TABLE public.checkpoints TO authenticated;
    GRANT ALL ON TABLE public.checkpoints TO service_role;

    DROP POLICY IF EXISTS "Public read checkpoints" ON public.checkpoints;
    DROP POLICY IF EXISTS "Read checkpoints when started or test team" ON public.checkpoints;
    CREATE POLICY "Read checkpoints when started or test team"
      ON public.checkpoints
      FOR SELECT
      TO authenticated
      USING (public.is_game_started() OR public.is_test_team_member());
  END IF;
END $$;

-- Policy teams : insertion bloquée si registrations_open = false (et interdiction d'auto-promouvoir is_test)
DROP POLICY IF EXISTS "Public read teams" ON public.teams;
DROP POLICY IF EXISTS "Insert team only when registrations open" ON public.teams;
CREATE POLICY "Insert team only when registrations open"
  ON public.teams
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (public.are_registrations_open() AND is_test = false);

-- ----------------------------------------------------------------------------
-- 6. Activation de Supabase Realtime sur public.game_settings
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'game_settings'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.game_settings;
    END IF;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 7. Fonctions RPC serveur (exécutables uniquement par service_role)
-- ----------------------------------------------------------------------------

-- 7a. Mise à jour atomique de game_settings (synchronisée avec game_state)
CREATE OR REPLACE FUNCTION public.set_game_settings(
  p_is_started boolean DEFAULT NULL,
  p_planned_start_time timestamptz DEFAULT NULL,
  p_clear_planned_start boolean DEFAULT false,
  p_registrations_open boolean DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_row public.game_settings%ROWTYPE;
BEGIN
  INSERT INTO public.game_settings (id, planned_start_time, is_started, registrations_open, updated_at)
  VALUES (1, NULL, false, true, v_now)
  ON CONFLICT (id) DO NOTHING;

  UPDATE public.game_settings
  SET
    is_started = COALESCE(p_is_started, is_started),
    registrations_open = COALESCE(p_registrations_open, registrations_open),
    planned_start_time = CASE
      WHEN COALESCE(p_clear_planned_start, false) THEN NULL
      WHEN p_planned_start_time IS NOT NULL THEN p_planned_start_time
      ELSE planned_start_time
    END,
    updated_at = v_now
  WHERE id = 1
  RETURNING * INTO v_row;

  -- Synchronisation avec public.game_state uniquement si is_started a été modifié
  IF p_is_started IS NOT NULL THEN
    INSERT INTO public.game_state (id, status, is_frozen, is_final_unlocked, started_at, updated_at)
    VALUES (
      1,
      CASE WHEN v_row.is_started THEN 'running' ELSE 'waiting' END,
      NOT v_row.is_started,
      false,
      CASE WHEN v_row.is_started THEN v_now ELSE NULL END,
      v_now
    )
    ON CONFLICT (id) DO UPDATE
    SET
      status = CASE WHEN v_row.is_started THEN 'running' ELSE 'waiting' END,
      is_frozen = NOT v_row.is_started,
      is_final_unlocked = false,
      started_at = CASE
        WHEN v_row.is_started THEN COALESCE(public.game_state.started_at, v_now)
        ELSE NULL
      END,
      updated_at = v_now;
  END IF;

  RETURN jsonb_build_object(
    'status', 200,
    'success', true,
    'gameSettings', jsonb_build_object(
      'planned_start_time', v_row.planned_start_time,
      'is_started', v_row.is_started,
      'registrations_open', v_row.registrations_open,
      'updated_at', v_row.updated_at
    ),
    'gameState', jsonb_build_object(
      'status', CASE WHEN v_row.is_started THEN 'running' ELSE 'waiting' END,
      'updated_at', v_now
    )
  );
END;
$$;

-- 7b. Activer / désactiver le mode équipe de test (bypass du lobby)
CREATE OR REPLACE FUNCTION public.set_team_is_test(
  p_team_id uuid,
  p_is_test boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_team RECORD;
BEGIN
  UPDATE public.teams
  SET is_test = COALESCE(p_is_test, false)
  WHERE id = p_team_id
  RETURNING id, name, is_test INTO v_team;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 404, 'error', 'Équipe introuvable.');
  END IF;

  RETURN jsonb_build_object(
    'status', 200,
    'success', true,
    'team', jsonb_build_object(
      'id', v_team.id,
      'name', v_team.name,
      'is_test', v_team.is_test
    )
  );
END;
$$;

-- 7c. Synchronisation de set_game_status avec game_settings.is_started
CREATE OR REPLACE FUNCTION public.set_game_status(p_status text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_is_frozen boolean;
  v_is_final boolean;
  v_is_started boolean;
  v_updated_at timestamptz := now();
BEGIN
  IF p_status NOT IN ('waiting', 'running', 'finished') THEN
    RETURN jsonb_build_object('status', 400, 'error', 'État de partie invalide.');
  END IF;

  v_is_frozen := p_status IN ('waiting', 'finished');
  v_is_final := p_status = 'finished';
  v_is_started := p_status = 'running';

  INSERT INTO public.game_state (id, status, is_frozen, is_final_unlocked, started_at, updated_at)
  VALUES (
    1,
    p_status,
    v_is_frozen,
    v_is_final,
    CASE WHEN v_is_started THEN v_updated_at ELSE NULL END,
    v_updated_at
  )
  ON CONFLICT (id) DO UPDATE
  SET status = EXCLUDED.status,
      is_frozen = EXCLUDED.is_frozen,
      is_final_unlocked = EXCLUDED.is_final_unlocked,
      started_at = CASE
        WHEN EXCLUDED.status = 'running' THEN COALESCE(public.game_state.started_at, EXCLUDED.updated_at)
        WHEN EXCLUDED.status = 'waiting' THEN NULL
        ELSE public.game_state.started_at
      END,
      updated_at = EXCLUDED.updated_at;

  IF p_status IN ('waiting', 'running') THEN
    INSERT INTO public.game_settings (id, planned_start_time, is_started, registrations_open, updated_at)
    VALUES (1, NULL, v_is_started, true, v_updated_at)
    ON CONFLICT (id) DO UPDATE
    SET is_started = EXCLUDED.is_started,
        updated_at = EXCLUDED.updated_at;
  END IF;

  RETURN jsonb_build_object(
    'status', 200,
    'success', true,
    'gameState', jsonb_build_object(
      'status', p_status,
      'updated_at', v_updated_at
    ),
    'isStarted', v_is_started
  );
END;
$$;

-- 7d. Réinitialisation globale : remet aussi game_settings.is_started à false
CREATE OR REPLACE FUNCTION public.reset_all_teams_progress()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_deleted_scans integer := 0;
  v_reset_teams integer := 0;
  v_now timestamptz := now();
BEGIN
  DELETE FROM public.scans WHERE id IS NOT NULL;
  GET DIAGNOSTICS v_deleted_scans = ROW_COUNT;

  UPDATE public.teams SET current_step = 0 WHERE id IS NOT NULL;
  GET DIAGNOSTICS v_reset_teams = ROW_COUNT;

  INSERT INTO public.game_state (id, status, is_frozen, is_final_unlocked, started_at, updated_at)
  VALUES (1, 'waiting', true, false, NULL, v_now)
  ON CONFLICT (id) DO UPDATE
  SET status = 'waiting',
      is_frozen = true,
      is_final_unlocked = false,
      started_at = NULL,
      updated_at = v_now;

  INSERT INTO public.game_settings (id, planned_start_time, is_started, registrations_open, updated_at)
  VALUES (1, NULL, false, true, v_now)
  ON CONFLICT (id) DO UPDATE
  SET is_started = false,
      updated_at = v_now;

  RETURN jsonb_build_object(
    'status', 200,
    'success', true,
    'resetTeams', v_reset_teams,
    'deletedScans', v_deleted_scans,
    'gameStatus', 'waiting'
  );
END;
$$;

-- 7e. Dashboard équipe : masque strictement balises/coordonnées/indices si is_started = false AND is_test = false
CREATE OR REPLACE FUNCTION public.get_team_dashboard_state(p_team_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_team RECORD;
  v_settings RECORD;
  v_total_steps integer;
  v_current_step integer;
  v_active_beacon jsonb := NULL;
  v_validated_beacons jsonb := '[]'::jsonb;
  v_unlocked_clues jsonb := '[]'::jsonb;
  v_game_status text := 'waiting';
  v_is_started boolean := false;
  v_planned_start_time timestamptz := NULL;
  v_registrations_open boolean := true;
  v_settings_updated_at timestamptz := NULL;
  v_can_access_game boolean := false;
BEGIN
  SELECT planned_start_time, is_started, registrations_open, updated_at
  INTO v_settings
  FROM public.game_settings
  WHERE id = 1;

  IF FOUND THEN
    v_is_started := COALESCE(v_settings.is_started, false);
    v_planned_start_time := v_settings.planned_start_time;
    v_registrations_open := COALESCE(v_settings.registrations_open, true);
    v_settings_updated_at := v_settings.updated_at;
  END IF;

  SELECT COALESCE(
    status,
    CASE
      WHEN is_final_unlocked THEN 'finished'
      WHEN is_frozen THEN 'waiting'
      ELSE 'running'
    END
  )
  INTO v_game_status
  FROM public.game_state
  WHERE id = 1;

  v_game_status := COALESCE(v_game_status, CASE WHEN v_is_started THEN 'running' ELSE 'waiting' END);

  SELECT id, name, current_step, beacon_order, COALESCE(is_test, false) AS is_test
  INTO v_team
  FROM public.teams
  WHERE id = p_team_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('found', false);
  END IF;

  v_can_access_game := v_is_started OR v_team.is_test;
  IF v_game_status = 'finished' AND NOT v_team.is_test THEN
    v_can_access_game := true; -- permet d'afficher l'écran de fin de course
  END IF;

  -- Tant que le jeu n'est pas lancé et que l'équipe n'est pas une équipe test :
  -- AUCUNE donnée de balise, coordonnée ou indice ne sort du backend.
  IF NOT v_can_access_game THEN
    RETURN jsonb_build_object(
      'found', true,
      'team', jsonb_build_object(
        'id', v_team.id,
        'name', v_team.name,
        'current_step', 0,
        'total_steps', 0,
        'is_test', false
      ),
      'activeBeacon', NULL,
      'validatedBeacons', '[]'::jsonb,
      'unlockedClues', '[]'::jsonb,
      'isCompleted', false,
      'gameStatus', 'waiting',
      'gameSettings', jsonb_build_object(
        'planned_start_time', v_planned_start_time,
        'is_started', v_is_started,
        'registrations_open', v_registrations_open,
        'updated_at', v_settings_updated_at
      )
    );
  END IF;

  v_total_steps := COALESCE(array_length(v_team.beacon_order, 1), 0);
  v_current_step := LEAST(GREATEST(COALESCE(v_team.current_step, 0), 0), v_total_steps);

  IF v_current_step < v_total_steps THEN
    SELECT jsonb_build_object(
      'id', b.id,
      'name', b.name,
      'latitude', b.latitude,
      'longitude', b.longitude
    )
    INTO v_active_beacon
    FROM public.beacons b
    WHERE b.id = v_team.beacon_order[v_current_step + 1];
  END IF;

  IF v_current_step > 0 THEN
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'id', b.id,
          'name', b.name,
          'latitude', b.latitude,
          'longitude', b.longitude,
          'step_number', u.ord::integer,
          'scanned_at', s.scanned_at
        )
        ORDER BY u.ord ASC
      ),
      '[]'::jsonb
    )
    INTO v_validated_beacons
    FROM unnest(v_team.beacon_order[1:v_current_step]) WITH ORDINALITY AS u(bid, ord)
    JOIN public.beacons b ON b.id = u.bid
    LEFT JOIN public.scans s ON s.team_id = v_team.id AND s.step_number = u.ord::integer;

    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'step_number', c.step_number,
          'content', c.content
        )
        ORDER BY c.step_number ASC
      ),
      '[]'::jsonb
    )
    INTO v_unlocked_clues
    FROM public.clues c
    WHERE c.step_number >= 1 AND c.step_number <= v_current_step;
  END IF;

  RETURN jsonb_build_object(
    'found', true,
    'team', jsonb_build_object(
      'id', v_team.id,
      'name', v_team.name,
      'current_step', v_current_step,
      'total_steps', v_total_steps,
      'is_test', v_team.is_test
    ),
    'activeBeacon', v_active_beacon,
    'validatedBeacons', v_validated_beacons,
    'unlockedClues', v_unlocked_clues,
    'isCompleted', v_total_steps > 0 AND v_current_step >= v_total_steps,
    'gameStatus', CASE
      WHEN v_team.is_test AND NOT v_is_started THEN 'running'
      ELSE v_game_status
    END,
    'gameSettings', jsonb_build_object(
      'planned_start_time', v_planned_start_time,
      'is_started', v_is_started,
      'registrations_open', v_registrations_open,
      'updated_at', v_settings_updated_at
    )
  );
END;
$$;

-- 7f. Validation de scan : respecte game_settings.is_started avec bypass pour is_test = true
DROP FUNCTION IF EXISTS public.validate_beacon_scan(uuid, uuid, timestamptz, double precision, double precision, double precision, text, uuid);

CREATE OR REPLACE FUNCTION public.validate_beacon_scan(
  p_team_id uuid,
  p_token uuid,
  p_scanned_at timestamptz DEFAULT now(),
  p_scan_lat double precision DEFAULT NULL,
  p_scan_lng double precision DEFAULT NULL,
  p_scan_accuracy double precision DEFAULT NULL,
  p_gps_status text DEFAULT NULL,
  p_client_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_team RECORD;
  v_beacon RECORD;
  v_existing_scan RECORD;
  v_order_len integer;
  v_expected_id uuid;
  v_next_step integer;
  v_clue text;
  v_next_beacon jsonb := NULL;
  v_dlat double precision;
  v_dlon double precision;
  v_a double precision;
  v_c double precision;
  v_distance_meters integer := NULL;
  v_accuracy_bonus integer := 0;
  v_threshold_meters integer := 200;
  v_gps_alert boolean := false;
  v_gps_alert_reason text := NULL;
  v_game_status text := 'waiting';
  v_is_started boolean := false;
  v_game_started_at timestamptz := NULL;
  v_last_scan_at timestamptz := NULL;
  v_min_valid_ts timestamptz := NULL;
  v_server_now timestamptz := now();
  v_effective_scanned_at timestamptz;
BEGIN
  SELECT COALESCE(is_started, false)
  INTO v_is_started
  FROM public.game_settings
  WHERE id = 1;
  v_is_started := COALESCE(v_is_started, false);

  SELECT
    COALESCE(
      status,
      CASE
        WHEN is_final_unlocked THEN 'finished'
        WHEN is_frozen THEN 'waiting'
        ELSE 'running'
      END
    ),
    started_at
  INTO v_game_status, v_game_started_at
  FROM public.game_state
  WHERE id = 1;

  v_game_status := COALESCE(v_game_status, CASE WHEN v_is_started THEN 'running' ELSE 'waiting' END);

  SELECT id, name, current_step, beacon_order, COALESCE(is_test, false) AS is_test
  INTO v_team
  FROM public.teams
  WHERE id = p_team_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 401, 'requireAuth', true, 'error', 'Équipe introuvable. Reconnecte-toi à ton équipe.');
  END IF;

  v_order_len := COALESCE(array_length(v_team.beacon_order, 1), 0);

  -- Idempotence : si (team_id, client_id) existe déjà, renvoyer immédiatement le scan en succès
  IF p_client_id IS NOT NULL THEN
    SELECT s.step_number, s.beacon_id, b.name AS beacon_name
    INTO v_existing_scan
    FROM public.scans s
    LEFT JOIN public.beacons b ON b.id = s.beacon_id
    WHERE s.team_id = v_team.id
      AND s.client_id = p_client_id
    LIMIT 1;

    IF FOUND THEN
      SELECT content INTO v_clue
      FROM public.clues
      WHERE step_number = v_existing_scan.step_number;

      IF v_existing_scan.step_number IS NOT NULL AND v_existing_scan.step_number < v_order_len THEN
        SELECT jsonb_build_object(
          'id', b.id,
          'name', b.name,
          'latitude', b.latitude,
          'longitude', b.longitude
        )
        INTO v_next_beacon
        FROM public.beacons b
        WHERE b.id = v_team.beacon_order[v_existing_scan.step_number + 1];
      END IF;

      RETURN jsonb_build_object(
        'status', 200,
        'success', true,
        'idempotent', true,
        'stepNumber', v_existing_scan.step_number,
        'totalSteps', v_order_len,
        'beaconName', COALESCE(v_existing_scan.beacon_name, 'Balise'),
        'clue', v_clue,
        'nextBeacon', v_next_beacon,
        'isCompleted', COALESCE(v_existing_scan.step_number, 0) >= v_order_len
      );
    END IF;
  END IF;

  -- Blocage tant que le jeu n'a pas démarré (sauf pour les équipes is_test = true)
  IF NOT v_is_started AND NOT v_team.is_test THEN
    RETURN jsonb_build_object('status', 423, 'error', 'Le rallye n’a pas encore commencé.');
  END IF;

  IF v_game_status = 'finished' AND NOT v_team.is_test THEN
    RETURN jsonb_build_object('status', 423, 'error', 'Le rallye est terminé.');
  END IF;

  SELECT id, name, latitude, longitude
  INTO v_beacon
  FROM public.beacons
  WHERE token = p_token;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 404, 'error', 'Balise inconnue ou puce NFC non reconnue.');
  END IF;

  IF v_order_len = 0 THEN
    RETURN jsonb_build_object('status', 400, 'error', 'Aucun parcours n''a encore été généré pour ton équipe.');
  END IF;

  IF v_team.current_step >= v_order_len THEN
    RETURN jsonb_build_object('status', 409, 'error', 'Parcours déjà terminé ! Toutes vos balises ont été validées.');
  END IF;

  v_expected_id := v_team.beacon_order[v_team.current_step + 1];

  IF v_beacon.id <> v_expected_id THEN
    IF v_team.current_step > 0 AND v_beacon.id = ANY(v_team.beacon_order[1:v_team.current_step]) THEN
      RETURN jsonb_build_object('status', 409, 'error', 'Balise déjà validée ! Cherche ta prochaine balise sur la carte.');
    END IF;
    RETURN jsonb_build_object('status', 403, 'error', 'Mauvaise balise ! Cette balise ne correspond pas à votre objectif actuel.');
  END IF;

  -- Enregistrement GPS informatif (non bloquant)
  IF p_scan_lat IS NULL OR p_scan_lng IS NULL THEN
    v_gps_alert := true;
    v_gps_alert_reason := CASE p_gps_status
      WHEN 'denied' THEN 'GPS refusé par le joueur'
      WHEN 'timeout' THEN 'GPS trop lent (>5 s)'
      WHEN 'unsupported' THEN 'GPS non supporté sur cet appareil'
      ELSE 'GPS indisponible lors du scan'
    END;
  ELSIF v_beacon.latitude IS NOT NULL AND v_beacon.longitude IS NOT NULL THEN
    v_dlat := radians(p_scan_lat - v_beacon.latitude);
    v_dlon := radians(p_scan_lng - v_beacon.longitude);
    v_a := power(sin(v_dlat / 2), 2)
      + cos(radians(v_beacon.latitude)) * cos(radians(p_scan_lat)) * power(sin(v_dlon / 2), 2);
    v_c := 2 * atan2(sqrt(v_a), sqrt(GREATEST(0, 1 - v_a)));
    v_distance_meters := round(6371000 * v_c)::integer;
    v_accuracy_bonus := LEAST(GREATEST(0, COALESCE(round(p_scan_accuracy)::integer, 0)), 250);
    v_threshold_meters := 200 + v_accuracy_bonus;

    IF p_scan_accuracy IS NOT NULL AND p_scan_accuracy > 250 THEN
      v_gps_alert := true;
      v_gps_alert_reason := format(
        'Précision GPS faible : ±%s m (plafond 250 m), distance %s m',
        round(p_scan_accuracy)::integer,
        v_distance_meters
      );
    ELSIF v_distance_meters > v_threshold_meters THEN
      v_gps_alert := true;
      v_gps_alert_reason := format('Distance suspecte : %s m (seuil %s m)', v_distance_meters, v_threshold_meters);
    END IF;
  ELSIF p_scan_accuracy IS NOT NULL AND p_scan_accuracy > 250 THEN
    v_gps_alert := true;
    v_gps_alert_reason := format('Précision GPS faible : ±%s m (plafond 250 m)', round(p_scan_accuracy)::integer);
  END IF;

  SELECT MAX(scanned_at)
  INTO v_last_scan_at
  FROM public.scans
  WHERE team_id = v_team.id;

  IF v_game_started_at IS NOT NULL AND v_last_scan_at IS NOT NULL THEN
    v_min_valid_ts := GREATEST(v_game_started_at, v_last_scan_at);
  ELSE
    v_min_valid_ts := COALESCE(v_game_started_at, v_last_scan_at);
  END IF;

  v_effective_scanned_at := COALESCE(p_scanned_at, v_server_now);
  IF v_effective_scanned_at > (v_server_now + interval '2 minutes')
     OR (v_min_valid_ts IS NOT NULL AND v_effective_scanned_at < v_min_valid_ts) THEN
    v_effective_scanned_at := v_server_now;
  END IF;

  v_next_step := v_team.current_step + 1;

  UPDATE public.teams
  SET current_step = v_next_step
  WHERE id = v_team.id;

  INSERT INTO public.scans (
    team_id,
    beacon_id,
    step_number,
    scanned_at,
    server_received_at,
    client_id,
    scan_latitude,
    scan_longitude,
    scan_accuracy,
    distance_meters,
    gps_alert,
    gps_alert_reason
  )
  VALUES (
    v_team.id,
    v_beacon.id,
    v_next_step,
    v_effective_scanned_at,
    v_server_now,
    p_client_id,
    p_scan_lat,
    p_scan_lng,
    p_scan_accuracy,
    v_distance_meters,
    v_gps_alert,
    v_gps_alert_reason
  )
  ON CONFLICT DO NOTHING;

  SELECT content INTO v_clue
  FROM public.clues
  WHERE step_number = v_next_step;

  IF v_next_step < v_order_len THEN
    SELECT jsonb_build_object(
      'id', b.id,
      'name', b.name,
      'latitude', b.latitude,
      'longitude', b.longitude
    )
    INTO v_next_beacon
    FROM public.beacons b
    WHERE b.id = v_team.beacon_order[v_next_step + 1];
  END IF;

  RETURN jsonb_build_object(
    'status', 200,
    'success', true,
    'idempotent', false,
    'stepNumber', v_next_step,
    'totalSteps', v_order_len,
    'beaconName', v_beacon.name,
    'clue', v_clue,
    'nextBeacon', v_next_beacon,
    'isCompleted', v_next_step >= v_order_len
  );
END;
$$;

-- 7f-bis. Génération des parcours : ignore les scans des équipes de test et préserve leurs parcours
CREATE OR REPLACE FUNCTION public.assign_team_routes(
  p_routes jsonb,
  p_force_reset boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_item jsonb;
  v_team_id uuid;
  v_team_ids uuid[] := ARRAY[]::uuid[];
  v_order uuid[];
  v_game_status text := 'waiting';
  v_scans_count integer := 0;
BEGIN
  IF NOT COALESCE(p_force_reset, false) THEN
    SELECT COALESCE(
      status,
      CASE
        WHEN is_final_unlocked THEN 'finished'
        WHEN is_frozen THEN 'waiting'
        ELSE 'running'
      END
    )
    INTO v_game_status
    FROM public.game_state
    WHERE id = 1;

    SELECT COUNT(*)::integer
    INTO v_scans_count
    FROM public.scans s
    JOIN public.teams t ON t.id = s.team_id
    WHERE COALESCE(t.is_test, false) = false;

    IF v_game_status = 'running' THEN
      RAISE EXCEPTION 'Impossible de régénérer les parcours pendant une partie en cours (utilisez p_force_reset = true si voulu).';
    END IF;

    IF v_scans_count > 0 THEN
      RAISE EXCEPTION 'Impossible de régénérer les parcours : % scan(s) d''équipes du jeu déjà enregistré(s).', v_scans_count;
    END IF;
  END IF;

  SELECT COALESCE(array_agg((item->>'teamId')::uuid), ARRAY[]::uuid[])
  INTO v_team_ids
  FROM jsonb_array_elements(p_routes) AS item;

  IF array_length(v_team_ids, 1) > 0 THEN
    DELETE FROM public.scans WHERE team_id = ANY(v_team_ids);
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_routes)
  LOOP
    v_team_id := (v_item->>'teamId')::uuid;
    SELECT ARRAY(SELECT jsonb_array_elements_text(v_item->'beaconOrder')::uuid)
    INTO v_order;

    UPDATE public.teams
    SET beacon_order = v_order,
        current_step = 0
    WHERE id = v_team_id;
  END LOOP;
END;
$$;

-- 7g. Verrouillage EXECUTE sur les nouvelles/mises à jour RPCs
REVOKE ALL ON FUNCTION public.is_game_started() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.are_registrations_open() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_test_team_member() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_game_started() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.are_registrations_open() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_test_team_member() TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.set_game_settings(boolean, timestamptz, boolean, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_team_is_test(uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_game_status(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reset_all_teams_progress() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_team_dashboard_state(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.validate_beacon_scan(uuid, uuid, timestamptz, double precision, double precision, double precision, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.assign_team_routes(jsonb, boolean) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.set_game_settings(boolean, timestamptz, boolean, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_team_is_test(uuid, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_game_status(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.reset_all_teams_progress() TO service_role;
GRANT EXECUTE ON FUNCTION public.get_team_dashboard_state(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.validate_beacon_scan(uuid, uuid, timestamptz, double precision, double precision, double precision, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.assign_team_routes(jsonb, boolean) TO service_role;
