-- ============================================================================
-- Rallye des Neiges — Correctifs SQL QA (rollback étape, atomicité, alerte)
-- Date : 2026-12-29
-- ============================================================================

-- 1. Annuler la dernière étape d'une équipe (sous verrou FOR UPDATE)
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
  SELECT id, name, current_step
  INTO v_team
  FROM public.teams
  WHERE id = p_team_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 404, 'error', 'Équipe introuvable.');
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

-- 2. force_advance_step : INSERT avant UPDATE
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
BEGIN
  SELECT id, name, current_step, beacon_order
  INTO v_team
  FROM public.teams
  WHERE id = p_team_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 404, 'error', 'Équipe introuvable.');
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
    scanned_at,
    validated_by_admin,
    admin_note
  )
  VALUES (
    v_team.id,
    v_expected_id,
    v_next_step,
    now(),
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

  SELECT content INTO v_clue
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
    'isCompleted', v_next_step >= v_order_len
  );
END;
$$;

-- 3. validate_beacon_scan : réintègre l'alerte sur scan différé > 10 min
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

  SELECT id, name, current_step, beacon_order, COALESCE(is_test, false) AS is_test
  INTO v_team
  FROM public.teams
  WHERE id = p_team_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 401, 'requireAuth', true, 'error', 'Équipe introuvable. Reconnecte-toi à ton équipe.');
  END IF;

  v_order_len := COALESCE(array_length(v_team.beacon_order, 1), 0);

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

  IF v_game_status = 'finished' AND NOT v_team.is_test THEN
    RETURN jsonb_build_object('status', 423, 'error', 'Le rallye est terminé.');
  END IF;

  IF (NOT v_is_started OR v_is_frozen) AND NOT v_team.is_test THEN
    RETURN jsonb_build_object('status', 423, 'error', 'Le rallye n’a pas encore commencé.');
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

-- 4. set_game_settings & set_game_status : ferme registrations_open au démarrage
--    (sans empêcher de rouvrir manuellement via p_registrations_open = true)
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
    registrations_open = CASE
      WHEN p_registrations_open IS NOT NULL THEN p_registrations_open
      WHEN p_is_started = true THEN false
      ELSE registrations_open
    END,
    planned_start_time = CASE
      WHEN COALESCE(p_clear_planned_start, false) THEN NULL
      WHEN p_planned_start_time IS NOT NULL THEN p_planned_start_time
      ELSE planned_start_time
    END,
    updated_at = v_now
  WHERE id = 1
  RETURNING * INTO v_row;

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

  INSERT INTO public.game_settings (id, planned_start_time, is_started, registrations_open, updated_at)
  VALUES (1, NULL, v_is_started, NOT v_is_started, v_updated_at)
  ON CONFLICT (id) DO UPDATE
  SET is_started = EXCLUDED.is_started,
      registrations_open = CASE
        WHEN EXCLUDED.is_started THEN false
        ELSE public.game_settings.registrations_open
      END,
      updated_at = EXCLUDED.updated_at;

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

REVOKE ALL ON FUNCTION public.revert_last_step(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.force_advance_step(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.validate_beacon_scan(uuid, uuid, timestamptz, double precision, double precision, double precision, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_game_settings(boolean, timestamptz, boolean, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_game_status(text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.revert_last_step(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.force_advance_step(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.validate_beacon_scan(uuid, uuid, timestamptz, double precision, double precision, double precision, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_game_settings(boolean, timestamptz, boolean, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_game_status(text) TO service_role;
