-- ============================================================================
-- Rallye des Neiges — v2 Game Design & Exploitation Terrain
-- Date : 2026-12-31
-- Script 100% idempotent — exécuter dans Supabase -> SQL Editor
--
-- Contenu :
--   1. Boucle ordonnée (beacons.loop_order, is_start_point, is_arrival, altitude)
--   2. Entonnoir d'indices (clues.category : 'detail' | 'zone')
--   3. Validation Arrivée (teams.finished_at, scans.is_arrival_scan)
--   4. Pénalités GPS confirmées (scans.gps_alert_confirmed, scans.penalty_minutes)
--   5. Paramètres unifiés (game_settings.phase, allow_reverse, planned_end_time,
--      broadcast_message, broadcast_updated_at, gps_penalty_minutes)
--   6. RPCs atomiques mises à jour & nouvelles :
--      - validate_beacon_scan (support Arrivée anticipée)
--      - skip_current_beacon (remontée fermée -> déplacer en fin de parcours)
--      - confirm_gps_alert (confirmer / annuler pénalité GPS)
--      - set_game_phase (cycle unifié preparation -> lobby -> running -> finished)
--      - set_game_settings (tous paramètres + broadcast + heure de fin + allow_reverse)
--      - reorder_beacon_loop / delete_clue_cleanly / delete_beacon_cleanly
--      - get_team_dashboard_state / get_admin_team_detail / reset_* / assign_team_routes
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Évolutions de schéma (tables existantes)
-- ----------------------------------------------------------------------------

-- 1a. public.beacons
ALTER TABLE public.beacons
  ADD COLUMN IF NOT EXISTS loop_order integer NULL,
  ADD COLUMN IF NOT EXISTS is_start_point boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_arrival boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS altitude double precision NULL;

-- Initialiser loop_order pour les balises existantes non-arrivée si NULL
WITH numbered AS (
  SELECT id, ROW_NUMBER() OVER (ORDER BY created_at ASC, id ASC) AS rn
  FROM public.beacons
  WHERE is_arrival = false
    AND loop_order IS NULL
),
max_ord AS (
  SELECT COALESCE(MAX(loop_order), 0) AS base_ord
  FROM public.beacons
  WHERE is_arrival = false
)
UPDATE public.beacons b
SET loop_order = m.base_ord + n.rn
FROM numbered n, max_ord m
WHERE b.id = n.id;

-- Au plus une seule balise Arrivée
CREATE UNIQUE INDEX IF NOT EXISTS beacons_single_arrival_uidx
  ON public.beacons ((true))
  WHERE is_arrival = true;

-- 1b. public.clues
ALTER TABLE public.clues
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'detail';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'clues_category_check'
      AND conrelid = 'public.clues'::regclass
  ) THEN
    ALTER TABLE public.clues
      ADD CONSTRAINT clues_category_check
      CHECK (category IN ('detail', 'zone'));
  END IF;
END $$;

-- 1c. public.teams
ALTER TABLE public.teams
  ADD COLUMN IF NOT EXISTS finished_at timestamptz NULL;

-- 1d. public.scans
ALTER TABLE public.scans
  ADD COLUMN IF NOT EXISTS is_arrival_scan boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS gps_alert_confirmed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS penalty_minutes integer NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'scans_penalty_minutes_check'
      AND conrelid = 'public.scans'::regclass
  ) THEN
    ALTER TABLE public.scans
      ADD CONSTRAINT scans_penalty_minutes_check
      CHECK (penalty_minutes >= 0);
  END IF;
END $$;

-- Index pour requêtes fréquentes sur les alertes GPS par équipe
CREATE INDEX IF NOT EXISTS scans_team_gps_alert_idx
  ON public.scans (team_id)
  WHERE gps_alert = true;

-- 1e. public.game_settings
ALTER TABLE public.game_settings
  ADD COLUMN IF NOT EXISTS phase text NOT NULL DEFAULT 'lobby',
  ADD COLUMN IF NOT EXISTS allow_reverse boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS planned_end_time timestamptz NULL,
  ADD COLUMN IF NOT EXISTS broadcast_message text NULL,
  ADD COLUMN IF NOT EXISTS broadcast_updated_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS gps_penalty_minutes integer NOT NULL DEFAULT 10;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'game_settings_phase_check'
      AND conrelid = 'public.game_settings'::regclass
  ) THEN
    ALTER TABLE public.game_settings
      ADD CONSTRAINT game_settings_phase_check
      CHECK (phase IN ('preparation', 'lobby', 'running', 'finished'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'game_settings_gps_penalty_check'
      AND conrelid = 'public.game_settings'::regclass
  ) THEN
    ALTER TABLE public.game_settings
      ADD CONSTRAINT game_settings_gps_penalty_check
      CHECK (gps_penalty_minutes >= 0 AND gps_penalty_minutes <= 180);
  END IF;
END $$;

-- Synchroniser phase initiale avec l'état courant
UPDATE public.game_settings gs
SET phase = CASE
  WHEN (SELECT status FROM public.game_state WHERE id = 1) = 'finished' THEN 'finished'
  WHEN gs.is_started THEN 'running'
  WHEN gs.registrations_open THEN 'lobby'
  ELSE 'preparation'
END
WHERE gs.id = 1;

-- Mettre à jour les colonnes autorisées en SELECT pour authenticated sur beacons/clues (sans jamais exposer beacons.token)
GRANT SELECT (id, name, latitude, longitude, altitude, is_arrival) ON TABLE public.beacons TO authenticated;
GRANT SELECT (id, step_number, content, category) ON TABLE public.clues TO authenticated;

-- ----------------------------------------------------------------------------
-- 2. RPC : Cycle de vie unifié (preparation -> lobby -> running -> finished)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_game_phase(p_phase text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_is_started boolean;
  v_registrations_open boolean;
  v_game_status text;
  v_is_frozen boolean;
  v_is_final boolean;
  v_row public.game_settings%ROWTYPE;
  v_started_at timestamptz;
BEGIN
  IF p_phase NOT IN ('preparation', 'lobby', 'running', 'finished') THEN
    RETURN jsonb_build_object('status', 400, 'error', 'Phase de partie invalide.');
  END IF;

  v_is_started := (p_phase = 'running');
  v_registrations_open := (p_phase = 'lobby');
  v_game_status := CASE
    WHEN p_phase = 'running' THEN 'running'
    WHEN p_phase = 'finished' THEN 'finished'
    ELSE 'waiting'
  END;
  v_is_frozen := (v_game_status <> 'running');
  v_is_final := (v_game_status = 'finished');

  INSERT INTO public.game_settings (id, phase, is_started, registrations_open, updated_at)
  VALUES (1, p_phase, v_is_started, v_registrations_open, v_now)
  ON CONFLICT (id) DO UPDATE
  SET phase = EXCLUDED.phase,
      is_started = EXCLUDED.is_started,
      registrations_open = EXCLUDED.registrations_open,
      updated_at = v_now
  RETURNING * INTO v_row;

  INSERT INTO public.game_state (id, status, is_frozen, is_final_unlocked, started_at, updated_at)
  VALUES (
    1,
    v_game_status,
    v_is_frozen,
    v_is_final,
    CASE WHEN v_game_status = 'running' THEN v_now ELSE NULL END,
    v_now
  )
  ON CONFLICT (id) DO UPDATE
  SET status = EXCLUDED.status,
      is_frozen = EXCLUDED.is_frozen,
      is_final_unlocked = EXCLUDED.is_final_unlocked,
      started_at = CASE
        WHEN EXCLUDED.status = 'running' THEN COALESCE(public.game_state.started_at, v_now)
        WHEN EXCLUDED.status = 'waiting' THEN NULL
        ELSE public.game_state.started_at
      END,
      updated_at = v_now
  RETURNING started_at INTO v_started_at;

  RETURN jsonb_build_object(
    'status', 200,
    'success', true,
    'gameState', jsonb_build_object(
      'status', v_game_status,
      'started_at', v_started_at,
      'updated_at', v_now
    ),
    'gameSettings', jsonb_build_object(
      'phase', v_row.phase,
      'planned_start_time', v_row.planned_start_time,
      'planned_end_time', v_row.planned_end_time,
      'is_started', v_row.is_started,
      'registrations_open', v_row.registrations_open,
      'allow_reverse', v_row.allow_reverse,
      'broadcast_message', v_row.broadcast_message,
      'broadcast_updated_at', v_row.broadcast_updated_at,
      'gps_penalty_minutes', v_row.gps_penalty_minutes,
      'updated_at', v_row.updated_at
    )
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. RPC : set_game_settings étendue (rétrocompatible)
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.set_game_settings(boolean, timestamptz, boolean, boolean);
DROP FUNCTION IF EXISTS public.set_game_settings(boolean, timestamptz, boolean, boolean, boolean, timestamptz, boolean, text, boolean, integer, text);

CREATE OR REPLACE FUNCTION public.set_game_settings(
  p_is_started boolean DEFAULT NULL,
  p_planned_start_time timestamptz DEFAULT NULL,
  p_clear_planned_start boolean DEFAULT false,
  p_registrations_open boolean DEFAULT NULL,
  p_allow_reverse boolean DEFAULT NULL,
  p_planned_end_time timestamptz DEFAULT NULL,
  p_clear_planned_end boolean DEFAULT false,
  p_broadcast_message text DEFAULT NULL,
  p_clear_broadcast boolean DEFAULT false,
  p_gps_penalty_minutes integer DEFAULT NULL,
  p_phase text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_row public.game_settings%ROWTYPE;
  v_next_phase text;
  v_game_status text;
  v_started_at timestamptz;
BEGIN
  IF p_phase IS NOT NULL AND p_phase NOT IN ('preparation', 'lobby', 'running', 'finished') THEN
    RETURN jsonb_build_object('status', 400, 'error', 'Phase de partie invalide.');
  END IF;

  IF p_gps_penalty_minutes IS NOT NULL AND (p_gps_penalty_minutes < 0 OR p_gps_penalty_minutes > 180) THEN
    RETURN jsonb_build_object('status', 400, 'error', 'Durée de pénalité GPS invalide (0 à 180 min).');
  END IF;

  INSERT INTO public.game_settings (id, phase, planned_start_time, is_started, registrations_open, updated_at)
  VALUES (1, 'lobby', NULL, false, true, v_now)
  ON CONFLICT (id) DO NOTHING;

  UPDATE public.game_settings
  SET
    is_started = CASE
      WHEN p_phase IS NOT NULL THEN (p_phase = 'running')
      WHEN p_is_started IS NOT NULL THEN p_is_started
      ELSE is_started
    END,
    registrations_open = CASE
      WHEN p_registrations_open IS NOT NULL THEN p_registrations_open
      WHEN p_phase = 'lobby' THEN true
      WHEN p_phase IN ('preparation', 'running', 'finished') THEN false
      WHEN p_is_started = true THEN false
      ELSE registrations_open
    END,
    phase = CASE
      WHEN p_phase IS NOT NULL THEN p_phase
      WHEN p_is_started = true THEN 'running'
      WHEN p_is_started = false THEN CASE WHEN COALESCE(p_registrations_open, registrations_open) THEN 'lobby' ELSE 'preparation' END
      WHEN p_registrations_open = true AND NOT is_started AND phase = 'preparation' THEN 'lobby'
      WHEN p_registrations_open = false AND NOT is_started AND phase = 'lobby' THEN 'preparation'
      ELSE phase
    END,
    planned_start_time = CASE
      WHEN COALESCE(p_clear_planned_start, false) THEN NULL
      WHEN p_planned_start_time IS NOT NULL THEN p_planned_start_time
      ELSE planned_start_time
    END,
    planned_end_time = CASE
      WHEN COALESCE(p_clear_planned_end, false) THEN NULL
      WHEN p_planned_end_time IS NOT NULL THEN p_planned_end_time
      ELSE planned_end_time
    END,
    allow_reverse = COALESCE(p_allow_reverse, allow_reverse),
    broadcast_message = CASE
      WHEN COALESCE(p_clear_broadcast, false) THEN NULL
      WHEN p_broadcast_message IS NOT NULL THEN NULLIF(trim(p_broadcast_message), '')
      ELSE broadcast_message
    END,
    broadcast_updated_at = CASE
      WHEN COALESCE(p_clear_broadcast, false) THEN NULL
      WHEN p_broadcast_message IS NOT NULL THEN v_now
      ELSE broadcast_updated_at
    END,
    gps_penalty_minutes = COALESCE(p_gps_penalty_minutes, gps_penalty_minutes),
    updated_at = v_now
  WHERE id = 1
  RETURNING * INTO v_row;

  v_next_phase := v_row.phase;
  v_game_status := CASE
    WHEN v_next_phase = 'running' THEN 'running'
    WHEN v_next_phase = 'finished' THEN 'finished'
    ELSE 'waiting'
  END;

  IF p_is_started IS NOT NULL OR p_phase IS NOT NULL THEN
    INSERT INTO public.game_state (id, status, is_frozen, is_final_unlocked, started_at, updated_at)
    VALUES (
      1,
      v_game_status,
      v_game_status <> 'running',
      v_game_status = 'finished',
      CASE WHEN v_game_status = 'running' THEN v_now ELSE NULL END,
      v_now
    )
    ON CONFLICT (id) DO UPDATE
    SET
      status = EXCLUDED.status,
      is_frozen = EXCLUDED.is_frozen,
      is_final_unlocked = EXCLUDED.is_final_unlocked,
      started_at = CASE
        WHEN EXCLUDED.status = 'running' THEN COALESCE(public.game_state.started_at, v_now)
        WHEN EXCLUDED.status = 'waiting' THEN NULL
        ELSE public.game_state.started_at
      END,
      updated_at = v_now
    RETURNING started_at INTO v_started_at;
  ELSE
    SELECT started_at INTO v_started_at FROM public.game_state WHERE id = 1;
  END IF;

  RETURN jsonb_build_object(
    'status', 200,
    'success', true,
    'gameSettings', jsonb_build_object(
      'phase', v_row.phase,
      'planned_start_time', v_row.planned_start_time,
      'planned_end_time', v_row.planned_end_time,
      'is_started', v_row.is_started,
      'registrations_open', v_row.registrations_open,
      'allow_reverse', v_row.allow_reverse,
      'broadcast_message', v_row.broadcast_message,
      'broadcast_updated_at', v_row.broadcast_updated_at,
      'gps_penalty_minutes', v_row.gps_penalty_minutes,
      'updated_at', v_row.updated_at
    ),
    'gameState', jsonb_build_object(
      'status', v_game_status,
      'started_at', v_started_at,
      'updated_at', v_now
    )
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. RPC : validate_beacon_scan (support balise Arrivée anticipée + altitude)
-- ----------------------------------------------------------------------------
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
  v_inserted_scan_id uuid := NULL;
  v_clue text;
  v_clue_category text := NULL;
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
  v_is_frozen boolean := false;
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
    COALESCE(is_frozen, false),
    started_at
  INTO v_game_status, v_is_frozen, v_game_started_at
  FROM public.game_state
  WHERE id = 1;

  v_game_status := COALESCE(v_game_status, CASE WHEN v_is_started THEN 'running' ELSE 'waiting' END);
  v_is_frozen := COALESCE(v_is_frozen, false);

  SELECT id, name, current_step, beacon_order, COALESCE(is_test, false) AS is_test, finished_at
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
    SELECT s.step_number, s.beacon_id, COALESCE(s.is_arrival_scan, false) AS is_arrival_scan,
           s.scanned_at, b.name AS beacon_name
    INTO v_existing_scan
    FROM public.scans s
    LEFT JOIN public.beacons b ON b.id = s.beacon_id
    WHERE s.team_id = v_team.id
      AND s.client_id = p_client_id
    LIMIT 1;

    IF FOUND THEN
      IF v_existing_scan.is_arrival_scan THEN
        RETURN jsonb_build_object(
          'status', 200,
          'success', true,
          'idempotent', true,
          'isArrival', true,
          'stepNumber', v_team.current_step,
          'totalSteps', v_order_len,
          'beaconName', COALESCE(v_existing_scan.beacon_name, 'Arrivée — Fût'),
          'clue', NULL,
          'clueCategory', NULL,
          'nextBeacon', NULL,
          'finishedAt', v_existing_scan.scanned_at,
          'isCompleted', true
        );
      END IF;

      SELECT content, category INTO v_clue, v_clue_category
      FROM public.clues
      WHERE step_number = v_existing_scan.step_number;

      IF v_existing_scan.step_number IS NOT NULL AND v_existing_scan.step_number < v_order_len THEN
        SELECT jsonb_build_object(
          'id', b.id,
          'name', b.name,
          'latitude', b.latitude,
          'longitude', b.longitude,
          'altitude', b.altitude
        )
        INTO v_next_beacon
        FROM public.beacons b
        WHERE b.id = v_team.beacon_order[v_existing_scan.step_number + 1];
      END IF;

      RETURN jsonb_build_object(
        'status', 200,
        'success', true,
        'idempotent', true,
        'isArrival', false,
        'stepNumber', v_existing_scan.step_number,
        'totalSteps', v_order_len,
        'beaconName', COALESCE(v_existing_scan.beacon_name, 'Balise'),
        'clue', v_clue,
        'clueCategory', v_clue_category,
        'nextBeacon', v_next_beacon,
        'isCompleted', COALESCE(v_existing_scan.step_number, 0) >= v_order_len
      );
    END IF;
  END IF;

  IF v_game_status = 'finished' AND NOT v_team.is_test THEN
    RETURN jsonb_build_object('status', 423, 'error', 'Le rallye est terminé.');
  END IF;

  IF (NOT v_is_started OR v_is_frozen) AND NOT v_team.is_test THEN
    RETURN jsonb_build_object('status', 423, 'error', 'Le rallye n’a pas encore commencé.');
  END IF;

  SELECT id, name, latitude, longitude, altitude, COALESCE(is_arrival, false) AS is_arrival
  INTO v_beacon
  FROM public.beacons
  WHERE token = p_token;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 404, 'error', 'Balise inconnue ou puce NFC non reconnue.');
  END IF;

  -- Si l'équipe a déjà validé la balise Arrivée
  IF v_team.finished_at IS NOT NULL THEN
    RETURN jsonb_build_object('status', 409, 'error', 'Arrivée déjà validée ! Votre chrono est arrêté.');
  END IF;

  -- Contrôle GPS informatif (non bloquant) commun aux balises de parcours et à l'Arrivée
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

  -- Horodatage effectif + anti-antidatage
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
    v_gps_alert := true;
    v_gps_alert_reason := CASE
      WHEN v_gps_alert_reason IS NULL THEN 'Horodatage client hors bornes (remplacé par heure serveur)'
      ELSE v_gps_alert_reason || ' • Horodatage client hors bornes'
    END;
  ELSIF (v_server_now - v_effective_scanned_at) > interval '10 minutes' THEN
    v_gps_alert := true;
    v_gps_alert_reason := CASE
      WHEN v_gps_alert_reason IS NULL THEN format(
        'Scan différé hors-ligne : décalage %s min',
        round(EXTRACT(EPOCH FROM (v_server_now - v_effective_scanned_at)) / 60)::integer
      )
      ELSE v_gps_alert_reason || format(
        ' • Décalage %s min',
        round(EXTRACT(EPOCH FROM (v_server_now - v_effective_scanned_at)) / 60)::integer
      )
    END;
  END IF;

  -- CAS SPÉCIAL : Balise Arrivée (Fût) — scannable à tout moment, même si parcours incomplet !
  IF v_beacon.is_arrival THEN
    INSERT INTO public.scans (
      team_id,
      beacon_id,
      step_number,
      is_arrival_scan,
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
      NULL,
      true,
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
    ON CONFLICT DO NOTHING
    RETURNING id INTO v_inserted_scan_id;

    IF v_inserted_scan_id IS NULL THEN
      RETURN jsonb_build_object(
        'status', 409,
        'error', 'Arrivée déjà validée ! Votre chrono est arrêté.'
      );
    END IF;

    UPDATE public.teams
    SET finished_at = v_effective_scanned_at
    WHERE id = v_team.id;

    RETURN jsonb_build_object(
      'status', 200,
      'success', true,
      'idempotent', false,
      'isArrival', true,
      'stepNumber', v_team.current_step,
      'totalSteps', v_order_len,
      'beaconName', v_beacon.name,
      'clue', NULL,
      'clueCategory', NULL,
      'nextBeacon', NULL,
      'finishedAt', v_effective_scanned_at,
      'isCompleted', true
    );
  END IF;

  -- CAS STANDARD : Balise de parcours séquentielle
  IF v_order_len = 0 THEN
    RETURN jsonb_build_object('status', 400, 'error', 'Aucun parcours n''a encore été généré pour ton équipe.');
  END IF;

  IF v_team.current_step >= v_order_len THEN
    RETURN jsonb_build_object('status', 409, 'error', 'Toutes vos balises de parcours sont validées ! Utilisez vos indices pour trouver la balise Arrivée (le Fût).');
  END IF;

  v_expected_id := v_team.beacon_order[v_team.current_step + 1];

  IF v_beacon.id <> v_expected_id THEN
    IF v_team.current_step > 0 AND v_beacon.id = ANY(v_team.beacon_order[1:v_team.current_step]) THEN
      RETURN jsonb_build_object('status', 409, 'error', 'Balise déjà validée ! Cherche ta prochaine balise sur la carte.');
    END IF;
    RETURN jsonb_build_object('status', 403, 'error', 'Mauvaise balise ! Cette balise ne correspond pas à votre objectif actuel.');
  END IF;

  v_next_step := v_team.current_step + 1;

  INSERT INTO public.scans (
    team_id,
    beacon_id,
    step_number,
    is_arrival_scan,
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
    false,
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
  ON CONFLICT DO NOTHING
  RETURNING id INTO v_inserted_scan_id;

  IF v_inserted_scan_id IS NULL THEN
    RETURN jsonb_build_object(
      'status', 409,
      'error', 'Conflit détecté : cette balise ou cette étape a déjà été enregistrée.'
    );
  END IF;

  UPDATE public.teams
  SET current_step = v_next_step
  WHERE id = v_team.id;

  SELECT content, category INTO v_clue, v_clue_category
  FROM public.clues
  WHERE step_number = v_next_step;

  IF v_next_step < v_order_len THEN
    SELECT jsonb_build_object(
      'id', b.id,
      'name', b.name,
      'latitude', b.latitude,
      'longitude', b.longitude,
      'altitude', b.altitude
    )
    INTO v_next_beacon
    FROM public.beacons b
    WHERE b.id = v_team.beacon_order[v_next_step + 1];
  END IF;

  RETURN jsonb_build_object(
    'status', 200,
    'success', true,
    'idempotent', false,
    'isArrival', false,
    'stepNumber', v_next_step,
    'totalSteps', v_order_len,
    'beaconName', v_beacon.name,
    'clue', v_clue,
    'clueCategory', v_clue_category,
    'nextBeacon', v_next_beacon,
    'isCompleted', v_next_step >= v_order_len
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. RPC : skip_current_beacon (remontée fermée : déplacer la cible en fin de parcours)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.skip_current_beacon(p_team_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_team RECORD;
  v_order_len integer;
  v_skipped_id uuid;
  v_next_id uuid;
  v_prefix uuid[];
  v_rest uuid[];
  v_new_order uuid[];
  v_skipped_name text;
  v_next_name text;
BEGIN
  SELECT id, name, current_step, beacon_order, finished_at
  INTO v_team
  FROM public.teams
  WHERE id = p_team_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 404, 'error', 'Équipe introuvable.');
  END IF;

  IF v_team.finished_at IS NOT NULL THEN
    RETURN jsonb_build_object('status', 409, 'error', 'Cette équipe a déjà validé son Arrivée.');
  END IF;

  v_order_len := COALESCE(array_length(v_team.beacon_order, 1), 0);
  IF v_order_len = 0 THEN
    RETURN jsonb_build_object('status', 400, 'error', 'Aucun parcours attribué à cette équipe.');
  END IF;

  IF v_team.current_step >= v_order_len THEN
    RETURN jsonb_build_object('status', 409, 'error', 'Toutes les balises du parcours sont déjà validées.');
  END IF;

  IF (v_order_len - v_team.current_step) < 2 THEN
    RETURN jsonb_build_object('status', 409, 'error', 'Il ne reste qu''une seule balise : impossible de la déplacer plus loin.');
  END IF;

  v_skipped_id := v_team.beacon_order[v_team.current_step + 1];
  IF v_team.current_step > 0 THEN
    v_prefix := v_team.beacon_order[1:v_team.current_step];
  ELSE
    v_prefix := ARRAY[]::uuid[];
  END IF;

  v_rest := v_team.beacon_order[(v_team.current_step + 2):v_order_len];
  v_new_order := v_prefix || v_rest || ARRAY[v_skipped_id];
  v_next_id := v_new_order[v_team.current_step + 1];

  UPDATE public.teams
  SET beacon_order = v_new_order
  WHERE id = v_team.id;

  SELECT name INTO v_skipped_name FROM public.beacons WHERE id = v_skipped_id;
  SELECT name INTO v_next_name FROM public.beacons WHERE id = v_next_id;

  RETURN jsonb_build_object(
    'status', 200,
    'success', true,
    'teamId', v_team.id,
    'teamName', v_team.name,
    'skippedBeaconName', COALESCE(v_skipped_name, 'Balise'),
    'nextBeaconName', COALESCE(v_next_name, 'Balise')
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. RPC : confirm_gps_alert (confirmer/annuler une alerte GPS & pénalité)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.confirm_gps_alert(
  p_scan_id uuid,
  p_confirmed boolean,
  p_penalty_minutes integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_scan RECORD;
  v_default_penalty integer := 10;
  v_applied_penalty integer := 0;
  v_total_penalty integer := 0;
BEGIN
  SELECT COALESCE(gps_penalty_minutes, 10)
  INTO v_default_penalty
  FROM public.game_settings
  WHERE id = 1;

  SELECT id, team_id, gps_alert
  INTO v_scan
  FROM public.scans
  WHERE id = p_scan_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 404, 'error', 'Scan introuvable.');
  END IF;

  IF COALESCE(p_confirmed, false) THEN
    v_applied_penalty := GREATEST(0, LEAST(180, COALESCE(p_penalty_minutes, v_default_penalty, 10)));
    UPDATE public.scans
    SET gps_alert_confirmed = true,
        penalty_minutes = v_applied_penalty
    WHERE id = v_scan.id;
  ELSE
    v_applied_penalty := 0;
    UPDATE public.scans
    SET gps_alert_confirmed = false,
        penalty_minutes = 0
    WHERE id = v_scan.id;
  END IF;

  SELECT COALESCE(SUM(penalty_minutes), 0)::integer
  INTO v_total_penalty
  FROM public.scans
  WHERE team_id = v_scan.team_id
    AND gps_alert_confirmed = true;

  RETURN jsonb_build_object(
    'status', 200,
    'success', true,
    'scanId', v_scan.id,
    'teamId', v_scan.team_id,
    'confirmed', COALESCE(p_confirmed, false),
    'penaltyMinutes', v_applied_penalty,
    'teamTotalPenaltyMinutes', v_total_penalty
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. RPC : reorder_beacon_loop & delete_clue_cleanly
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reorder_beacon_loop(p_beacon_a uuid, p_beacon_b uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ord_a integer;
  v_ord_b integer;
BEGIN
  SELECT loop_order INTO v_ord_a FROM public.beacons WHERE id = p_beacon_a AND is_arrival = false FOR UPDATE;
  SELECT loop_order INTO v_ord_b FROM public.beacons WHERE id = p_beacon_b AND is_arrival = false FOR UPDATE;
  IF NOT FOUND OR v_ord_a IS NULL OR v_ord_b IS NULL THEN
    -- Réinitialiser tous les loop_order si certains étaient NULL
    WITH ordered AS (
      SELECT id, ROW_NUMBER() OVER (ORDER BY loop_order ASC NULLS LAST, created_at ASC, id ASC) AS rn
      FROM public.beacons
      WHERE is_arrival = false
    )
    UPDATE public.beacons b
    SET loop_order = o.rn
    FROM ordered o
    WHERE b.id = o.id;

    SELECT loop_order INTO v_ord_a FROM public.beacons WHERE id = p_beacon_a AND is_arrival = false FOR UPDATE;
    SELECT loop_order INTO v_ord_b FROM public.beacons WHERE id = p_beacon_b AND is_arrival = false FOR UPDATE;
    IF v_ord_a IS NULL OR v_ord_b IS NULL THEN
      RETURN jsonb_build_object('status', 404, 'error', 'Balise de boucle introuvable.');
    END IF;
  END IF;

  UPDATE public.beacons SET loop_order = v_ord_b WHERE id = p_beacon_a;
  UPDATE public.beacons SET loop_order = v_ord_a WHERE id = p_beacon_b;

  RETURN jsonb_build_object('status', 200, 'success', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_clue_cleanly(p_clue_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  DELETE FROM public.clues WHERE id = p_clue_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 404, 'error', 'Indice introuvable.');
  END IF;

  -- Renumérotation atomique sans collision de contrainte UNIQUE(step_number)
  UPDATE public.clues SET step_number = step_number + 100000;

  WITH ordered AS (
    SELECT id, ROW_NUMBER() OVER (ORDER BY step_number ASC, id ASC) AS rn
    FROM public.clues
  )
  UPDATE public.clues c
  SET step_number = o.rn
  FROM ordered o
  WHERE c.id = o.id;

  RETURN jsonb_build_object('status', 200, 'success', true);
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. RPC : Mise à jour des RPCs existantes (dashboard joueur, fiche admin, resets, routes)
-- ----------------------------------------------------------------------------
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
  v_game_started_at timestamptz := NULL;
  v_is_started boolean := false;
  v_phase text := 'lobby';
  v_planned_start_time timestamptz := NULL;
  v_planned_end_time timestamptz := NULL;
  v_registrations_open boolean := true;
  v_allow_reverse boolean := true;
  v_broadcast_message text := NULL;
  v_broadcast_updated_at timestamptz := NULL;
  v_gps_penalty_minutes integer := 10;
  v_settings_updated_at timestamptz := NULL;
  v_can_access_game boolean := false;
  v_penalty_minutes integer := 0;
  v_raw_elapsed_ms bigint := NULL;
  v_net_elapsed_ms bigint := NULL;
BEGIN
  SELECT
    phase,
    planned_start_time,
    planned_end_time,
    is_started,
    registrations_open,
    allow_reverse,
    broadcast_message,
    broadcast_updated_at,
    gps_penalty_minutes,
    updated_at
  INTO v_settings
  FROM public.game_settings
  WHERE id = 1;

  IF FOUND THEN
    v_phase := COALESCE(v_settings.phase, 'lobby');
    v_is_started := COALESCE(v_settings.is_started, false);
    v_planned_start_time := v_settings.planned_start_time;
    v_planned_end_time := v_settings.planned_end_time;
    v_registrations_open := COALESCE(v_settings.registrations_open, true);
    v_allow_reverse := COALESCE(v_settings.allow_reverse, true);
    v_broadcast_message := v_settings.broadcast_message;
    v_broadcast_updated_at := v_settings.broadcast_updated_at;
    v_gps_penalty_minutes := COALESCE(v_settings.gps_penalty_minutes, 10);
    v_settings_updated_at := v_settings.updated_at;
  END IF;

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

  SELECT id, name, current_step, beacon_order, COALESCE(is_test, false) AS is_test, finished_at
  INTO v_team
  FROM public.teams
  WHERE id = p_team_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('found', false);
  END IF;

  v_can_access_game := v_is_started OR v_team.is_test;
  IF v_game_status = 'finished' AND NOT v_team.is_test THEN
    v_can_access_game := true;
  END IF;

  IF NOT v_can_access_game THEN
    RETURN jsonb_build_object(
      'found', true,
      'team', jsonb_build_object(
        'id', v_team.id,
        'name', v_team.name,
        'current_step', 0,
        'total_steps', 0,
        'is_test', false,
        'finished_at', NULL,
        'penalty_minutes', 0,
        'net_elapsed_ms', NULL
      ),
      'activeBeacon', NULL,
      'validatedBeacons', '[]'::jsonb,
      'unlockedClues', '[]'::jsonb,
      'isCompleted', false,
      'isArrivalValidated', false,
      'gameStatus', 'waiting',
      'gameStartedAt', v_game_started_at,
      'gameSettings', jsonb_build_object(
        'phase', v_phase,
        'planned_start_time', v_planned_start_time,
        'planned_end_time', v_planned_end_time,
        'is_started', v_is_started,
        'registrations_open', v_registrations_open,
        'allow_reverse', v_allow_reverse,
        'broadcast_message', v_broadcast_message,
        'broadcast_updated_at', v_broadcast_updated_at,
        'gps_penalty_minutes', v_gps_penalty_minutes,
        'updated_at', v_settings_updated_at
      )
    );
  END IF;

  v_total_steps := COALESCE(array_length(v_team.beacon_order, 1), 0);
  v_current_step := LEAST(GREATEST(COALESCE(v_team.current_step, 0), 0), v_total_steps);

  SELECT COALESCE(SUM(penalty_minutes), 0)::integer
  INTO v_penalty_minutes
  FROM public.scans
  WHERE team_id = v_team.id
    AND gps_alert_confirmed = true;

  IF v_game_started_at IS NOT NULL THEN
    IF v_team.finished_at IS NOT NULL THEN
      v_raw_elapsed_ms := GREATEST(0, (EXTRACT(EPOCH FROM (v_team.finished_at - v_game_started_at)) * 1000)::bigint);
      v_net_elapsed_ms := v_raw_elapsed_ms + (v_penalty_minutes::bigint * 60000);
    ELSIF v_game_status = 'running' THEN
      v_raw_elapsed_ms := GREATEST(0, (EXTRACT(EPOCH FROM (now() - v_game_started_at)) * 1000)::bigint);
      v_net_elapsed_ms := v_raw_elapsed_ms + (v_penalty_minutes::bigint * 60000);
    END IF;
  END IF;

  -- Ne jamais afficher de balise cible si l'équipe a déjà validé l'Arrivée (Fût)
  IF v_team.finished_at IS NULL AND v_current_step < v_total_steps THEN
    SELECT jsonb_build_object(
      'id', b.id,
      'name', b.name,
      'latitude', b.latitude,
      'longitude', b.longitude,
      'altitude', b.altitude
    )
    INTO v_active_beacon
    FROM public.beacons b
    WHERE b.id = v_team.beacon_order[v_current_step + 1]
      AND COALESCE(b.is_arrival, false) = false;
  END IF;

  IF v_current_step > 0 THEN
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'id', b.id,
          'name', b.name,
          'latitude', b.latitude,
          'longitude', b.longitude,
          'altitude', b.altitude,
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
          'content', c.content,
          'category', COALESCE(c.category, 'detail')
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
      'is_test', v_team.is_test,
      'finished_at', v_team.finished_at,
      'penalty_minutes', v_penalty_minutes,
      'net_elapsed_ms', v_net_elapsed_ms
    ),
    'activeBeacon', v_active_beacon,
    'validatedBeacons', v_validated_beacons,
    'unlockedClues', v_unlocked_clues,
    'isCompleted', (v_team.finished_at IS NOT NULL) OR (v_total_steps > 0 AND v_current_step >= v_total_steps),
    'isArrivalValidated', v_team.finished_at IS NOT NULL,
    'gameStatus', CASE
      WHEN v_team.is_test AND NOT v_is_started AND v_game_status <> 'finished' THEN 'running'
      ELSE v_game_status
    END,
    'gameStartedAt', v_game_started_at,
    'gameSettings', jsonb_build_object(
      'phase', v_phase,
      'planned_start_time', v_planned_start_time,
      'planned_end_time', v_planned_end_time,
      'is_started', v_is_started,
      'registrations_open', v_registrations_open,
      'allow_reverse', v_allow_reverse,
      'broadcast_message', v_broadcast_message,
      'broadcast_updated_at', v_broadcast_updated_at,
      'gps_penalty_minutes', v_gps_penalty_minutes,
      'updated_at', v_settings_updated_at
    )
  );
END;
$$;

-- Fiche détail admin : chrono depuis game_state.started_at + pénalités GPS + alertes + dernière position GPS
CREATE OR REPLACE FUNCTION public.get_admin_team_detail(p_team_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_team RECORD;
  v_total_steps integer;
  v_current_step integer;
  v_is_completed boolean;
  v_active_beacon_name text := NULL;
  v_route jsonb := '[]'::jsonb;
  v_scans jsonb := '[]'::jsonb;
  v_unlocked_clues jsonb := '[]'::jsonb;
  v_game_started_at timestamptz := NULL;
  v_first_scan_at timestamptz := NULL;
  v_last_scan_at timestamptz := NULL;
  v_scans_count integer := 0;
  v_penalty_minutes integer := 0;
  v_ref_start timestamptz := NULL;
  v_raw_elapsed_ms bigint := NULL;
  v_net_elapsed_ms bigint := NULL;
  v_last_pos jsonb := NULL;
BEGIN
  SELECT started_at INTO v_game_started_at FROM public.game_state WHERE id = 1;

  SELECT id, name, current_step, beacon_order, created_at, COALESCE(is_test, false) AS is_test, finished_at
  INTO v_team
  FROM public.teams
  WHERE id = p_team_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('found', false);
  END IF;

  v_total_steps := COALESCE(array_length(v_team.beacon_order, 1), 0);
  v_current_step := LEAST(GREATEST(COALESCE(v_team.current_step, 0), 0), v_total_steps);
  v_is_completed := (v_team.finished_at IS NOT NULL) OR (v_total_steps > 0 AND v_current_step >= v_total_steps);

  IF v_team.finished_at IS NULL AND v_total_steps > 0 AND v_current_step < v_total_steps THEN
    SELECT name INTO v_active_beacon_name
    FROM public.beacons
    WHERE id = v_team.beacon_order[v_current_step + 1];
  END IF;

  IF v_total_steps > 0 THEN
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'step_number', u.ord::integer,
          'beacon_id', u.bid,
          'beacon_name', COALESCE(b.name, 'Balise supprimée'),
          'latitude', b.latitude,
          'longitude', b.longitude,
          'status', CASE
            WHEN u.ord::integer <= v_current_step THEN 'validated'
            WHEN v_team.finished_at IS NULL AND u.ord::integer = v_current_step + 1 THEN 'current'
            ELSE 'upcoming'
          END,
          'scanned_at', s.scanned_at,
          'validated_by_admin', COALESCE(s.validated_by_admin, false)
        )
        ORDER BY u.ord ASC
      ),
      '[]'::jsonb
    )
    INTO v_route
    FROM unnest(v_team.beacon_order) WITH ORDINALITY AS u(bid, ord)
    LEFT JOIN public.beacons b ON b.id = u.bid
    LEFT JOIN public.scans s ON s.team_id = v_team.id AND s.step_number = u.ord::integer;
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', s.id,
        'beacon_id', s.beacon_id,
        'beacon_name', COALESCE(b.name, 'Balise supprimée'),
        'step_number', s.step_number,
        'is_arrival_scan', COALESCE(s.is_arrival_scan, false),
        'scanned_at', s.scanned_at,
        'validated_by_admin', COALESCE(s.validated_by_admin, false),
        'admin_note', s.admin_note,
        'distance_meters', s.distance_meters,
        'scan_accuracy', s.scan_accuracy,
        'scan_latitude', s.scan_latitude,
        'scan_longitude', s.scan_longitude,
        'gps_alert', COALESCE(s.gps_alert, false),
        'gps_alert_reason', s.gps_alert_reason,
        'gps_alert_confirmed', COALESCE(s.gps_alert_confirmed, false),
        'penalty_minutes', COALESCE(s.penalty_minutes, 0)
      )
      ORDER BY s.scanned_at ASC, s.step_number ASC NULLS LAST
    ),
    '[]'::jsonb
  ),
  MIN(s.scanned_at),
  MAX(s.scanned_at),
  COUNT(*)::integer,
  COALESCE(SUM(CASE WHEN s.gps_alert_confirmed THEN s.penalty_minutes ELSE 0 END), 0)::integer
  INTO v_scans, v_first_scan_at, v_last_scan_at, v_scans_count, v_penalty_minutes
  FROM public.scans s
  LEFT JOIN public.beacons b ON b.id = s.beacon_id
  WHERE s.team_id = v_team.id;

  SELECT jsonb_build_object(
    'latitude', s.scan_latitude,
    'longitude', s.scan_longitude,
    'accuracy', s.scan_accuracy,
    'scanned_at', s.scanned_at,
    'beacon_name', COALESCE(b.name, 'Balise')
  )
  INTO v_last_pos
  FROM public.scans s
  LEFT JOIN public.beacons b ON b.id = s.beacon_id
  WHERE s.team_id = v_team.id
    AND s.scan_latitude IS NOT NULL
    AND s.scan_longitude IS NOT NULL
  ORDER BY s.scanned_at DESC
  LIMIT 1;

  v_ref_start := COALESCE(v_game_started_at, v_first_scan_at);
  IF v_ref_start IS NOT NULL THEN
    IF v_team.finished_at IS NOT NULL THEN
      v_raw_elapsed_ms := GREATEST(0, (EXTRACT(EPOCH FROM (v_team.finished_at - v_ref_start)) * 1000)::bigint);
    ELSE
      v_raw_elapsed_ms := GREATEST(0, (EXTRACT(EPOCH FROM (now() - v_ref_start)) * 1000)::bigint);
    END IF;
    v_net_elapsed_ms := v_raw_elapsed_ms + (v_penalty_minutes::bigint * 60000);
  END IF;

  IF v_current_step > 0 THEN
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'step_number', c.step_number,
          'content', c.content,
          'category', COALESCE(c.category, 'detail')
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
      'created_at', v_team.created_at,
      'is_completed', v_is_completed,
      'is_arrival_validated', v_team.finished_at IS NOT NULL,
      'finished_at', v_team.finished_at,
      'active_beacon_name', v_active_beacon_name,
      'is_test', v_team.is_test
    ),
    'stats', jsonb_build_object(
      'game_started_at', v_game_started_at,
      'started_at', v_ref_start,
      'last_scan_at', v_last_scan_at,
      'finished_at', v_team.finished_at,
      'raw_elapsed_ms', v_raw_elapsed_ms,
      'penalty_minutes', v_penalty_minutes,
      'total_elapsed_ms', v_net_elapsed_ms,
      'scans_count', v_scans_count,
      'last_position', v_last_pos
    ),
    'route', v_route,
    'scans', v_scans,
    'unlockedClues', v_unlocked_clues
  );
END;
$$;

-- Réinitialisations : effacer aussi finished_at
CREATE OR REPLACE FUNCTION public.reset_team_progress(p_team_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_team RECORD;
  v_deleted_scans integer := 0;
BEGIN
  SELECT id, name
  INTO v_team
  FROM public.teams
  WHERE id = p_team_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 404, 'error', 'Équipe introuvable.');
  END IF;

  DELETE FROM public.scans
  WHERE team_id = v_team.id;
  GET DIAGNOSTICS v_deleted_scans = ROW_COUNT;

  UPDATE public.teams
  SET current_step = 0,
      finished_at = NULL
  WHERE id = v_team.id;

  RETURN jsonb_build_object(
    'status', 200,
    'success', true,
    'teamId', v_team.id,
    'teamName', v_team.name,
    'deletedScans', v_deleted_scans
  );
END;
$$;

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

  UPDATE public.teams
  SET current_step = 0,
      finished_at = NULL
  WHERE id IS NOT NULL;
  GET DIAGNOSTICS v_reset_teams = ROW_COUNT;

  INSERT INTO public.game_state (id, status, is_frozen, is_final_unlocked, started_at, updated_at)
  VALUES (1, 'waiting', true, false, NULL, v_now)
  ON CONFLICT (id) DO UPDATE
  SET status = 'waiting',
      is_frozen = true,
      is_final_unlocked = false,
      started_at = NULL,
      updated_at = v_now;

  INSERT INTO public.game_settings (id, phase, planned_start_time, is_started, registrations_open, updated_at)
  VALUES (1, 'lobby', NULL, false, true, v_now)
  ON CONFLICT (id) DO UPDATE
  SET phase = 'lobby',
      is_started = false,
      registrations_open = true,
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
        current_step = 0,
        finished_at = NULL
    WHERE id = v_team_id;
  END LOOP;
END;
$$;

-- Suppression propre d'une balise (gère aussi balise Arrivée + recompacte loop_order)
CREATE OR REPLACE FUNCTION public.delete_beacon_cleanly(p_beacon_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_beacon RECORD;
  v_team RECORD;
  v_old_order uuid[];
  v_old_step integer;
  v_removed_pos integer;
  v_next_order uuid[];
  v_next_len integer;
  v_next_step integer;
BEGIN
  SELECT id, COALESCE(is_arrival, false) AS is_arrival
  INTO v_beacon
  FROM public.beacons
  WHERE id = p_beacon_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 404, 'error', 'Balise introuvable.');
  END IF;

  IF v_beacon.is_arrival THEN
    UPDATE public.teams
    SET finished_at = NULL
    WHERE id IN (
      SELECT DISTINCT team_id FROM public.scans WHERE beacon_id = p_beacon_id
    );
  END IF;

  DELETE FROM public.scans
  WHERE beacon_id = p_beacon_id;

  FOR v_team IN
    SELECT id, current_step, beacon_order
    FROM public.teams
    WHERE p_beacon_id = ANY(beacon_order)
    FOR UPDATE
  LOOP
    v_old_order := COALESCE(v_team.beacon_order, '{}'::uuid[]);
    v_old_step := COALESCE(v_team.current_step, 0);
    v_removed_pos := array_position(v_old_order, p_beacon_id);
    v_next_order := array_remove(v_old_order, p_beacon_id);
    v_next_len := COALESCE(array_length(v_next_order, 1), 0);

    IF v_removed_pos IS NOT NULL AND v_removed_pos <= v_old_step THEN
      v_next_step := GREATEST(0, v_old_step - 1);

      DELETE FROM public.scans
      WHERE team_id = v_team.id
        AND step_number = v_removed_pos;

      UPDATE public.scans
      SET step_number = -(step_number - 1)
      WHERE team_id = v_team.id
        AND step_number > v_removed_pos;

      UPDATE public.scans
      SET step_number = -step_number
      WHERE team_id = v_team.id
        AND step_number < 0;
    ELSE
      v_next_step := LEAST(GREATEST(v_old_step, 0), v_next_len);
    END IF;

    UPDATE public.teams
    SET beacon_order = v_next_order,
        current_step = v_next_step
    WHERE id = v_team.id;
  END LOOP;

  DELETE FROM public.beacons
  WHERE id = p_beacon_id;

  -- Recompacter loop_order sur les balises de parcours restantes
  WITH ordered AS (
    SELECT id, ROW_NUMBER() OVER (ORDER BY loop_order ASC NULLS LAST, created_at ASC, id ASC) AS rn
    FROM public.beacons
    WHERE COALESCE(is_arrival, false) = false
  )
  UPDATE public.beacons b
  SET loop_order = o.rn
  FROM ordered o
  WHERE b.id = o.id;

  RETURN jsonb_build_object('status', 200, 'success', true);
END;
$$;

-- revert_last_step : gère aussi l'annulation d'une Arrivée validée
CREATE OR REPLACE FUNCTION public.revert_last_step(p_team_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_team RECORD;
  v_deleted_step integer;
  v_next_step integer;
  v_deleted_scans integer := 0;
BEGIN
  SELECT id, name, current_step, finished_at
  INTO v_team
  FROM public.teams
  WHERE id = p_team_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 404, 'error', 'Équipe introuvable.');
  END IF;

  -- Si l'équipe a validé l'Arrivée, annuler d'abord le scan d'Arrivée
  IF v_team.finished_at IS NOT NULL THEN
    DELETE FROM public.scans
    WHERE team_id = v_team.id
      AND is_arrival_scan = true;
    GET DIAGNOSTICS v_deleted_scans = ROW_COUNT;

    UPDATE public.teams
    SET finished_at = NULL
    WHERE id = v_team.id;

    RETURN jsonb_build_object(
      'status', 200,
      'success', true,
      'teamId', v_team.id,
      'teamName', v_team.name,
      'revertedArrival', true,
      'currentStep', v_team.current_step,
      'deletedScans', v_deleted_scans
    );
  END IF;

  IF COALESCE(v_team.current_step, 0) <= 0 THEN
    RETURN jsonb_build_object('status', 409, 'error', 'Aucune étape à annuler pour cette équipe.');
  END IF;

  v_deleted_step := v_team.current_step;
  v_next_step := GREATEST(0, v_deleted_step - 1);

  DELETE FROM public.scans
  WHERE team_id = v_team.id
    AND step_number = v_deleted_step;
  GET DIAGNOSTICS v_deleted_scans = ROW_COUNT;

  UPDATE public.teams
  SET current_step = v_next_step
  WHERE id = v_team.id;

  RETURN jsonb_build_object(
    'status', 200,
    'success', true,
    'teamId', v_team.id,
    'teamName', v_team.name,
    'revertedStep', v_deleted_step,
    'currentStep', v_next_step,
    'deletedScans', v_deleted_scans
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 9. Permissions EXECUTE (service_role uniquement)
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.set_game_phase(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_game_settings(boolean, timestamptz, boolean, boolean, boolean, timestamptz, boolean, text, boolean, integer, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.validate_beacon_scan(uuid, uuid, timestamptz, double precision, double precision, double precision, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.skip_current_beacon(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.confirm_gps_alert(uuid, boolean, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reorder_beacon_loop(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.delete_clue_cleanly(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_team_dashboard_state(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_admin_team_detail(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reset_team_progress(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reset_all_teams_progress() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.assign_team_routes(jsonb, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.delete_beacon_cleanly(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revert_last_step(uuid) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.set_game_phase(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_game_settings(boolean, timestamptz, boolean, boolean, boolean, timestamptz, boolean, text, boolean, integer, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.validate_beacon_scan(uuid, uuid, timestamptz, double precision, double precision, double precision, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.skip_current_beacon(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.confirm_gps_alert(uuid, boolean, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.reorder_beacon_loop(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.delete_clue_cleanly(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_team_dashboard_state(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_admin_team_detail(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.reset_team_progress(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.reset_all_teams_progress() TO service_role;
GRANT EXECUTE ON FUNCTION public.assign_team_routes(jsonb, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.delete_beacon_cleanly(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.revert_last_step(uuid) TO service_role;
