-- ============================================================================
-- Rallye des Neiges — Correctifs P0 (Sécurité RLS, Arrivée manuelle, Fiabilité)
-- Date : 2026-12-31
-- Script 100% idempotent — exécuter dans Supabase -> SQL Editor
--
-- Contenu :
--   1. Durcissement RLS : révoque INSERT public/anon sur teams et SELECT
--      authenticated inutilisés sur beacons/clues/checkpoints (architecture BFF)
--   2. validate_beacon_scan : exige un parcours attribué avant de valider l'Arrivée
--      + cohérence message timeout GPS (>3 s)
--   3. force_advance_step : bloque si l'équipe a déjà validé son Arrivée
--   4. force_validate_arrival : nouvelle RPC atomique pour valider manuellement
--      l'Arrivée (Fût) sans pénalité (batterie morte / tag arraché)
--   5. set_game_phase / set_game_settings / set_game_status : préserve
--      game_state.started_at en cas de retour temporaire en lobby/préparation
--      (seul reset_all_teams_progress remet started_at à NULL)
--   6. get_admin_team_detail : fige le chrono quand la partie est 'finished'
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Durcissement RLS (architecture 100% BFF via service_role)
--    Conserve uniquement SELECT sur game_settings (Realtime) & lobby_teams (noms)
-- ----------------------------------------------------------------------------
REVOKE INSERT, UPDATE, DELETE ON TABLE public.teams FROM PUBLIC, anon, authenticated;
DROP POLICY IF EXISTS "Insert team only when registrations open" ON public.teams;

REVOKE ALL ON TABLE public.beacons FROM PUBLIC, anon, authenticated;
DROP POLICY IF EXISTS "Read beacons when started or test team" ON public.beacons;

REVOKE ALL ON TABLE public.clues FROM PUBLIC, anon, authenticated;
DROP POLICY IF EXISTS "Read clues when started or test team" ON public.clues;

DO $$
BEGIN
  IF to_regclass('public.checkpoints') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.checkpoints FROM PUBLIC, anon, authenticated;
    DROP POLICY IF EXISTS "Read checkpoints when started or test team" ON public.checkpoints;
  END IF;
END $$;

-- Vérifie les droits minimaux nécessaires au navigateur (Realtime game_settings + noms lobby)
GRANT SELECT ON TABLE public.game_settings TO anon, authenticated;
GRANT SELECT (name) ON TABLE public.lobby_teams TO anon, authenticated;

-- ----------------------------------------------------------------------------
-- 2. RPC : validate_beacon_scan
--    - Bloque le scan Arrivée si l'équipe n'a aucun parcours attribué
--    - Message timeout GPS aligné sur le timeout client (>3 s)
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

  -- Exiger qu'un parcours ait été attribué avant tout scan (y compris la balise Arrivée)
  IF v_order_len = 0 THEN
    RETURN jsonb_build_object('status', 400, 'error', 'Aucun parcours n''a encore été généré pour ton équipe.');
  END IF;

  -- Contrôle GPS informatif (non bloquant) commun aux balises de parcours et à l'Arrivée
  IF p_scan_lat IS NULL OR p_scan_lng IS NULL THEN
    v_gps_alert := true;
    v_gps_alert_reason := CASE p_gps_status
      WHEN 'denied' THEN 'GPS refusé par le joueur'
      WHEN 'timeout' THEN 'GPS trop lent (>3 s)'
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

  -- CAS SPÉCIAL : Balise Arrivée (Fût) — scannable à tout moment du parcours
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
-- 3. RPC : force_advance_step (garde finished_at IS NOT NULL + v2)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.force_advance_step(
  p_team_id uuid,
  p_admin_note text DEFAULT 'Validation manuelle admin'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_team RECORD;
  v_order_len integer;
  v_expected_id uuid;
  v_next_step integer;
  v_inserted_scan_id uuid := NULL;
  v_beacon_name text;
  v_clue text;
  v_clue_category text := NULL;
  v_now timestamptz := now();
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
    RETURN jsonb_build_object('status', 409, 'error', 'Cette équipe a déjà validé son Arrivée (Fût).');
  END IF;

  v_order_len := COALESCE(array_length(v_team.beacon_order, 1), 0);
  IF v_order_len = 0 THEN
    RETURN jsonb_build_object('status', 400, 'error', 'Aucun parcours attribué à cette équipe.');
  END IF;

  IF v_team.current_step >= v_order_len THEN
    RETURN jsonb_build_object('status', 409, 'error', 'Parcours déjà terminé pour cette équipe.');
  END IF;

  v_expected_id := v_team.beacon_order[v_team.current_step + 1];
  v_next_step := v_team.current_step + 1;

  SELECT name INTO v_beacon_name
  FROM public.beacons
  WHERE id = v_expected_id;

  INSERT INTO public.scans (
    team_id,
    beacon_id,
    step_number,
    is_arrival_scan,
    scanned_at,
    server_received_at,
    validated_by_admin,
    admin_note
  )
  VALUES (
    v_team.id,
    v_expected_id,
    v_next_step,
    false,
    v_now,
    v_now,
    true,
    COALESCE(NULLIF(trim(p_admin_note), ''), 'Validation manuelle admin')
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

  RETURN jsonb_build_object(
    'status', 200,
    'success', true,
    'teamId', v_team.id,
    'teamName', v_team.name,
    'stepNumber', v_next_step,
    'totalSteps', v_order_len,
    'beaconName', COALESCE(v_beacon_name, 'Balise'),
    'clue', v_clue,
    'clueCategory', v_clue_category,
    'isCompleted', v_next_step >= v_order_len
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. RPC : force_validate_arrival (validation manuelle Arrivée / Fût sans pénalité)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.force_validate_arrival(
  p_team_id uuid,
  p_admin_note text DEFAULT 'Validation manuelle Arrivée (admin)'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_team RECORD;
  v_order_len integer;
  v_arrival_beacon_id uuid := NULL;
  v_arrival_beacon_name text := 'Arrivée — Fût';
  v_inserted_scan_id uuid := NULL;
  v_now timestamptz := now();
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

  IF EXISTS (
    SELECT 1 FROM public.scans
    WHERE team_id = v_team.id
      AND is_arrival_scan = true
  ) THEN
    RETURN jsonb_build_object('status', 409, 'error', 'Un scan d''Arrivée existe déjà pour cette équipe.');
  END IF;

  SELECT id, name
  INTO v_arrival_beacon_id, v_arrival_beacon_name
  FROM public.beacons
  WHERE is_arrival = true
  LIMIT 1;

  v_arrival_beacon_name := COALESCE(v_arrival_beacon_name, 'Arrivée — Fût');

  INSERT INTO public.scans (
    team_id,
    beacon_id,
    step_number,
    is_arrival_scan,
    scanned_at,
    server_received_at,
    validated_by_admin,
    admin_note
  )
  VALUES (
    v_team.id,
    v_arrival_beacon_id,
    NULL,
    true,
    v_now,
    v_now,
    true,
    COALESCE(NULLIF(trim(p_admin_note), ''), 'Validation manuelle Arrivée (admin)')
  )
  ON CONFLICT DO NOTHING
  RETURNING id INTO v_inserted_scan_id;

  IF v_inserted_scan_id IS NULL THEN
    RETURN jsonb_build_object(
      'status', 409,
      'error', 'Arrivée déjà enregistrée pour cette équipe.'
    );
  END IF;

  UPDATE public.teams
  SET finished_at = v_now
  WHERE id = v_team.id;

  RETURN jsonb_build_object(
    'status', 200,
    'success', true,
    'teamId', v_team.id,
    'teamName', v_team.name,
    'beaconName', v_arrival_beacon_name,
    'finishedAt', v_now,
    'stepNumber', v_team.current_step,
    'totalSteps', v_order_len
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Préservation de game_state.started_at lors des transitions de phase
--    (seul reset_all_teams_progress() remet started_at à NULL)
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
  v_started_at timestamptz;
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
        ELSE public.game_state.started_at
      END,
      updated_at = EXCLUDED.updated_at
  RETURNING started_at INTO v_started_at;

  INSERT INTO public.game_settings (id, phase, planned_start_time, is_started, registrations_open, updated_at)
  VALUES (
    1,
    CASE WHEN p_status = 'running' THEN 'running' WHEN p_status = 'finished' THEN 'finished' ELSE 'lobby' END,
    NULL,
    v_is_started,
    NOT v_is_started AND p_status <> 'finished',
    v_updated_at
  )
  ON CONFLICT (id) DO UPDATE
  SET is_started = EXCLUDED.is_started,
      registrations_open = CASE
        WHEN EXCLUDED.is_started OR p_status = 'finished' THEN false
        ELSE public.game_settings.registrations_open
      END,
      phase = CASE
        WHEN p_status = 'running' THEN 'running'
        WHEN p_status = 'finished' THEN 'finished'
        WHEN public.game_settings.registrations_open THEN 'lobby'
        ELSE 'preparation'
      END,
      updated_at = EXCLUDED.updated_at;

  RETURN jsonb_build_object(
    'status', 200,
    'success', true,
    'gameState', jsonb_build_object(
      'status', p_status,
      'started_at', v_started_at,
      'updated_at', v_updated_at
    ),
    'isStarted', v_is_started
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. RPC : get_admin_team_detail (ne fait plus tourner le chrono si status='finished')
-- ----------------------------------------------------------------------------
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
  v_game_status text := 'waiting';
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

  v_game_status := COALESCE(v_game_status, 'waiting');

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
      v_net_elapsed_ms := v_raw_elapsed_ms + (v_penalty_minutes::bigint * 60000);
    ELSIF v_game_status = 'running' THEN
      v_raw_elapsed_ms := GREATEST(0, (EXTRACT(EPOCH FROM (now() - v_ref_start)) * 1000)::bigint);
      v_net_elapsed_ms := v_raw_elapsed_ms + (v_penalty_minutes::bigint * 60000);
    END IF;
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

-- ----------------------------------------------------------------------------
-- 7. Permissions EXECUTE strictes (service_role uniquement)
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.validate_beacon_scan(uuid, uuid, timestamptz, double precision, double precision, double precision, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.force_advance_step(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.force_validate_arrival(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_game_phase(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_game_settings(boolean, timestamptz, boolean, boolean, boolean, timestamptz, boolean, text, boolean, integer, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_game_status(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_admin_team_detail(uuid) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.validate_beacon_scan(uuid, uuid, timestamptz, double precision, double precision, double precision, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.force_advance_step(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.force_validate_arrival(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_game_phase(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_game_settings(boolean, timestamptz, boolean, boolean, boolean, timestamptz, boolean, text, boolean, integer, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_game_status(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_admin_team_detail(uuid) TO service_role;
