-- ============================================================================
-- Rallye des Neiges — Migration de durcissement Lot 1 (idempotente)
-- Date : 2026-12-23
-- Exécuter dans Supabase -> SQL Editor
-- Contraintes respectées :
--   - Ne supprime aucune table ni colonne legacy (checkpoints,
--     scans.checkpoint_id / client_lat / client_lng,
--     teams.pin_code / score / assigned_order).
--   - Zéro overload sur public.validate_beacon_scan et public.assign_team_routes.
--   - p_token reste de type UUID.
-- ============================================================================

-- 1. Suppression des fonctions obsolètes et des anciennes signatures (anti-overload)
DROP FUNCTION IF EXISTS public.increment_score(uuid, integer);
DROP FUNCTION IF EXISTS public.validate_beacon_scan(uuid, uuid, timestamp with time zone);
DROP FUNCTION IF EXISTS public.validate_beacon_scan(uuid, uuid, timestamp with time zone, double precision, double precision, double precision, text);
DROP FUNCTION IF EXISTS public.validate_beacon_scan(uuid, uuid, timestamp with time zone, double precision, double precision, double precision, text, uuid);
DROP FUNCTION IF EXISTS public.assign_team_routes(jsonb);
DROP FUNCTION IF EXISTS public.assign_team_routes(jsonb, boolean);

-- 2. Colonnes de traçabilité & d'idempotence sur public.scans et public.game_state
ALTER TABLE public.scans
  ADD COLUMN IF NOT EXISTS server_received_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS client_id uuid;

CREATE UNIQUE INDEX IF NOT EXISTS scans_team_client_uidx
  ON public.scans (team_id, client_id)
  WHERE client_id IS NOT NULL;

ALTER TABLE public.game_state
  ADD COLUMN IF NOT EXISTS started_at timestamptz NULL;

-- 3. RPC atomique public.validate_beacon_scan (UNIQUE signature, UUID p_token)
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
  v_game_status text := 'running';
  v_game_started_at timestamptz := NULL;
  v_last_scan_at timestamptz := NULL;
  v_min_valid_ts timestamptz := NULL;
  v_server_now timestamptz := now();
  v_effective_scanned_at timestamptz;
BEGIN
  -- Lecture de l'état global de la partie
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

  v_game_status := COALESCE(v_game_status, 'running');

  -- Verrouillage de la ligne équipe pour sérialiser les scans concurrents
  SELECT id, name, current_step, beacon_order
  INTO v_team
  FROM public.teams
  WHERE id = p_team_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'status', 401,
      'requireAuth', true,
      'error', 'Équipe introuvable. Reconnecte-toi à ton équipe.'
    );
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

  -- Vérification de l'état global de la partie avant toute nouvelle validation
  IF v_game_status = 'waiting' THEN
    RETURN jsonb_build_object('status', 423, 'error', 'Le rallye n’a pas encore commencé.');
  END IF;

  IF v_game_status = 'finished' THEN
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

  -- Tableaux PostgreSQL indexés à partir de 1
  v_expected_id := v_team.beacon_order[v_team.current_step + 1];

  IF v_beacon.id <> v_expected_id THEN
    IF v_team.current_step > 0 AND v_beacon.id = ANY(v_team.beacon_order[1:v_team.current_step]) THEN
      RETURN jsonb_build_object('status', 409, 'error', 'Balise déjà validée ! Cherche ta prochaine balise sur la carte.');
    END IF;
    RETURN jsonb_build_object('status', 403, 'error', 'Mauvaise balise ! Cette balise ne correspond pas à votre objectif actuel.');
  END IF;

  -- Contrôle GPS non bloquant : bonus accuracy plafonné à 250 m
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

  -- Anti-antidatage compatible hors-ligne montagne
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

-- 4. RPC public.assign_team_routes sécurisée contre l'écrasement en cours de partie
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

    SELECT COUNT(*)::integer INTO v_scans_count FROM public.scans;

    IF v_game_status = 'running' THEN
      RAISE EXCEPTION 'Impossible de régénérer les parcours pendant une partie en cours (utilisez p_force_reset = true si voulu).';
    END IF;

    IF v_scans_count > 0 THEN
      RAISE EXCEPTION 'Impossible de régénérer les parcours : % scan(s) déjà enregistré(s) (utilisez p_force_reset = true si voulu).', v_scans_count;
    END IF;
  END IF;

  DELETE FROM public.scans WHERE id IS NOT NULL;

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

-- 5. Maintien de game_state.started_at lors des transitions d'état et reset global
CREATE OR REPLACE FUNCTION public.reset_all_teams_progress()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_deleted_scans integer := 0;
  v_reset_teams integer := 0;
BEGIN
  DELETE FROM public.scans WHERE id IS NOT NULL;
  GET DIAGNOSTICS v_deleted_scans = ROW_COUNT;

  UPDATE public.teams SET current_step = 0 WHERE id IS NOT NULL;
  GET DIAGNOSTICS v_reset_teams = ROW_COUNT;

  INSERT INTO public.game_state (id, status, is_frozen, is_final_unlocked, started_at, updated_at)
  VALUES (1, 'waiting', true, false, NULL, now())
  ON CONFLICT (id) DO UPDATE
  SET status = 'waiting',
      is_frozen = true,
      is_final_unlocked = false,
      started_at = NULL,
      updated_at = now();

  RETURN jsonb_build_object(
    'status', 200,
    'success', true,
    'resetTeams', v_reset_teams,
    'deletedScans', v_deleted_scans,
    'gameStatus', 'waiting'
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.set_game_status(p_status text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_is_frozen boolean;
  v_is_final boolean;
  v_updated_at timestamptz := now();
BEGIN
  IF p_status NOT IN ('waiting', 'running', 'finished') THEN
    RETURN jsonb_build_object('status', 400, 'error', 'État de partie invalide.');
  END IF;

  v_is_frozen := p_status IN ('waiting', 'finished');
  v_is_final := p_status = 'finished';

  INSERT INTO public.game_state (id, status, is_frozen, is_final_unlocked, started_at, updated_at)
  VALUES (
    1,
    p_status,
    v_is_frozen,
    v_is_final,
    CASE WHEN p_status = 'running' THEN v_updated_at ELSE NULL END,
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

  RETURN jsonb_build_object(
    'status', 200,
    'success', true,
    'gameState', jsonb_build_object(
      'status', p_status,
      'updated_at', v_updated_at
    )
  );
END;
$$;

-- 6. Verrouillage final idempotent (RLS + REVOKE/GRANT stricts)
ALTER TABLE public.beacons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clues ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.game_state ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF to_regclass('public.checkpoints') IS NOT NULL THEN
    ALTER TABLE public.checkpoints ENABLE ROW LEVEL SECURITY;
  END IF;
END $$;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon, authenticated;

GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;

GRANT EXECUTE ON FUNCTION public.validate_beacon_scan(uuid, uuid, timestamptz, double precision, double precision, double precision, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.swap_clue_steps(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.assign_team_routes(jsonb, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_team_dashboard_state(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.force_advance_step(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.delete_beacon_cleanly(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.reset_team_progress(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.reset_all_teams_progress() TO service_role;
GRANT EXECUTE ON FUNCTION public.delete_team_cascade(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_game_status(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_admin_team_detail(uuid) TO service_role;
