-- ============================================================================
-- Rallye des Neiges — Améliorations P1 (Anti-triche vitesse/téléportation + Advisors)
-- Date : 2026-12-31
-- Script 100% idempotent — exécuter dans Supabase -> SQL Editor
--
-- Contenu :
--   1. Révoque EXECUTE sur les 3 helpers RLS obsolètes (supprime les warnings
--      Supabase Security Advisors sur anon/authenticated)
--   2. validate_beacon_scan : ajoute la détection de déplacement impossible /
--      téléportation (>120 km/h sur >=300 m entre 2 scans consécutifs) pour
--      repérer le partage de QR par photo ou la séparation d'équipe
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Nettoyage des permissions EXECUTE sur anciens helpers RLS SECURITY DEFINER
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regprocedure('public.are_registrations_open()') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.are_registrations_open() FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.are_registrations_open() TO service_role;
  END IF;
  IF to_regprocedure('public.is_game_started()') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.is_game_started() FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.is_game_started() TO service_role;
  END IF;
  IF to_regprocedure('public.is_test_team_member()') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.is_test_team_member() FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.is_test_team_member() TO service_role;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. RPC : validate_beacon_scan (P0 + détection vitesse/téléportation)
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
  v_prev_scan RECORD;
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
  v_curr_lat double precision := NULL;
  v_curr_lng double precision := NULL;
  v_travel_meters integer := NULL;
  v_delta_sec double precision := NULL;
  v_speed_kmh integer := NULL;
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

  IF v_team.finished_at IS NOT NULL THEN
    RETURN jsonb_build_object('status', 409, 'error', 'Arrivée déjà validée ! Votre chrono est arrêté.');
  END IF;

  IF v_order_len = 0 THEN
    RETURN jsonb_build_object('status', 400, 'error', 'Aucun parcours n''a encore été généré pour ton équipe.');
  END IF;

  -- Contrôle GPS informatif (non bloquant)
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

  -- Dernier scan de l'équipe (pour anti-antidatage + contrôle vitesse/téléportation)
  SELECT
    s.scanned_at,
    COALESCE(s.scan_latitude, b.latitude) AS prev_lat,
    COALESCE(s.scan_longitude, b.longitude) AS prev_lng
  INTO v_prev_scan
  FROM public.scans s
  LEFT JOIN public.beacons b ON b.id = s.beacon_id
  WHERE s.team_id = v_team.id
  ORDER BY s.scanned_at DESC
  LIMIT 1;

  v_last_scan_at := v_prev_scan.scanned_at;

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

  -- Contrôle anti-téléportation / séparation d'équipe (>120 km/h sur >=300 m entre 2 scans consécutifs)
  v_curr_lat := COALESCE(p_scan_lat, v_beacon.latitude);
  v_curr_lng := COALESCE(p_scan_lng, v_beacon.longitude);
  IF v_prev_scan.scanned_at IS NOT NULL
     AND v_prev_scan.prev_lat IS NOT NULL
     AND v_prev_scan.prev_lng IS NOT NULL
     AND v_curr_lat IS NOT NULL
     AND v_curr_lng IS NOT NULL THEN
    v_dlat := radians(v_curr_lat - v_prev_scan.prev_lat);
    v_dlon := radians(v_curr_lng - v_prev_scan.prev_lng);
    v_a := power(sin(v_dlat / 2), 2)
      + cos(radians(v_prev_scan.prev_lat)) * cos(radians(v_curr_lat)) * power(sin(v_dlon / 2), 2);
    v_c := 2 * atan2(sqrt(v_a), sqrt(GREATEST(0, 1 - v_a)));
    v_travel_meters := round(6371000 * v_c)::integer;
    v_delta_sec := EXTRACT(EPOCH FROM (v_effective_scanned_at - v_prev_scan.scanned_at));

    IF v_travel_meters >= 300 AND (
      v_delta_sec <= 10 OR ((v_travel_meters / GREATEST(1.0, v_delta_sec)) * 3.6) > 120
    ) THEN
      v_speed_kmh := round((v_travel_meters / GREATEST(1.0, v_delta_sec)) * 3.6)::integer;
      v_gps_alert := true;
      v_gps_alert_reason := CASE
        WHEN v_gps_alert_reason IS NULL THEN format(
          'Vitesse suspecte : %s m en %s s (%s km/h)',
          v_travel_meters,
          GREATEST(1, round(v_delta_sec)::integer),
          v_speed_kmh
        )
        ELSE v_gps_alert_reason || format(
          ' • Vitesse suspecte : %s m en %s s (%s km/h)',
          v_travel_meters,
          GREATEST(1, round(v_delta_sec)::integer),
          v_speed_kmh
        )
      END;
    END IF;
  END IF;

  -- CAS SPÉCIAL : Balise Arrivée (Fût)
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

REVOKE ALL ON FUNCTION public.validate_beacon_scan(uuid, uuid, timestamptz, double precision, double precision, double precision, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_beacon_scan(uuid, uuid, timestamptz, double precision, double precision, double precision, text, uuid) TO service_role;
