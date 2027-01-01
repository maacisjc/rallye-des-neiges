-- ============================================================================
-- Rallye des Neiges — Correctifs post-review (sécurité, anti-triche, robustesse)
-- Date : 2027-01-01
-- Script 100% idempotent — exécuter dans Supabase -> SQL Editor
--
-- Contenu :
--   1. Index composites sur public.scans pour les contrôles par équipe
--      (rate-limit server_received_at + dernier scan scanned_at)
--   2. Privilèges public.teams : révocation complète pour PUBLIC, anon,
--      authenticated (vérifié dans app/, components/, lib/ : 100% BFF)
--   3. validate_beacon_scan :
--      - Rate-limit côté DB par équipe (3 s sur server_received_at, non-admin,
--        après la vérification d'idempotence client_id -> status 429 / rate_limited)
--      - Plafonnement strict de p_scanned_at dans le futur (+15 s au lieu de +2 min)
--      - Anti-triche vitesse non contournable en ligne : utilise les horodatages
--        serveur (server_received_at) quand les deux scans sont soumis en ligne
--        (<= 30 s d'écart serveur/client), tout en préservant le delta client
--        pour les synchronisations hors-ligne légitimes
--      - Réduction des faux positifs vitesse : soustraction de l'incertitude GPS
--        plafonnée à 150 m par scan (GREATEST(0, travel - (acc_curr + acc_prev)))
--        et contournement du contrôle vitesse si le scan précédent a été validé
--        manuellement par l'admin (validated_by_admin = true)
--   4. force_validate_arrival :
--      - Garde explicite si aucune balise is_arrival = true n'existe
--        (retourne status 400 / code 'no_arrival_beacon' au lieu d'insérer
--        beacon_id = NULL)
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Index composites sur public.scans (accélère rate-limit DB + dernier scan)
-- ----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS scans_team_server_received_at_idx
  ON public.scans (team_id, server_received_at DESC);

CREATE INDEX IF NOT EXISTS scans_team_scanned_at_idx
  ON public.scans (team_id, scanned_at DESC, server_received_at DESC);

-- ----------------------------------------------------------------------------
-- 2. Privilèges public.teams (moindre privilège)
--    Décision après audit complet du codebase (app/, components/, lib/) :
--    - Aucun client navigateur (lib/client-supabase.ts) n'interroge public.teams
--      ni ne s'abonne à public.teams en Realtime.
--    - Seule public.game_settings est écoutée via Supabase Realtime côté client
--      (app/page.tsx et components/LobbyClient.tsx).
--    - La vue public.lobby_teams n'est interrogée que côté serveur via service_role
--      (app/api/lobby/route.ts).
--    - Toutes les opérations sur public.teams transitent par les routes API Next.js
--      avec service_role. On révoque donc ALL sur public.teams pour PUBLIC, anon
--      et authenticated.
-- ----------------------------------------------------------------------------
ALTER TABLE public.teams ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.teams FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.teams TO service_role;

-- ----------------------------------------------------------------------------
-- 3. RPC : validate_beacon_scan (rate-limit DB + anti-triche vitesse durci)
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
  v_has_prev_scan boolean := false;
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
  v_recent_server_ts timestamptz := NULL;
  v_retry_after_sec integer := 3;
  v_curr_lat double precision := NULL;
  v_curr_lng double precision := NULL;
  v_travel_meters integer := NULL;
  v_gps_uncertainty_meters integer := 0;
  v_adjusted_travel_meters integer := NULL;
  v_curr_is_online boolean := false;
  v_prev_is_online boolean := false;
  v_delta_sec double precision := NULL;
  v_server_delta_sec double precision := NULL;
  v_speed_kmh integer := NULL;
  v_speed_alert_triggered boolean := false;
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

  -- Pour une balise de parcours séquentielle, vérifier l'ordre AVANT le rate-limit DB
  -- afin qu'un double-tap NFC ou un 2e téléphone d'équipe reçoive 409 (ou 403) et non 429.
  IF NOT v_beacon.is_arrival THEN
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
  END IF;

  -- Rate-limit côté DB par équipe (anti-contournement multi-instances Vercel) :
  -- placé après l'idempotence client_id ET les contrôles d'état (423/404/409/403)
  -- pour ne bloquer que des validations successives distinctes trop rapprochées (<3 s).
  SELECT MAX(s.server_received_at)
  INTO v_recent_server_ts
  FROM public.scans s
  WHERE s.team_id = v_team.id
    AND COALESCE(s.validated_by_admin, false) = false
    AND s.server_received_at > (v_server_now - interval '3 seconds');

  IF v_recent_server_ts IS NOT NULL THEN
    v_retry_after_sec := GREATEST(
      1,
      CEIL(3.0 - EXTRACT(EPOCH FROM (v_server_now - v_recent_server_ts)))::integer
    );
    RETURN jsonb_build_object(
      'status', 429,
      'code', 'rate_limited',
      'retryAfterSec', v_retry_after_sec,
      'error', 'Scans trop rapprochés. Patiente quelques secondes avant de réessayer.'
    );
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
    v_accuracy_bonus := round(LEAST(GREATEST(0.0, COALESCE(p_scan_accuracy, 0.0)), 250.0))::integer;
    v_threshold_meters := 200 + v_accuracy_bonus;

    IF p_scan_accuracy IS NOT NULL AND p_scan_accuracy > 250 THEN
      v_gps_alert := true;
      v_gps_alert_reason := format(
        'Précision GPS faible : ±%s m (plafond 250 m), distance %s m',
        round(LEAST(p_scan_accuracy, 999999.0))::integer,
        v_distance_meters
      );
    ELSIF v_distance_meters > v_threshold_meters THEN
      v_gps_alert := true;
      v_gps_alert_reason := format('Distance suspecte : %s m (seuil %s m)', v_distance_meters, v_threshold_meters);
    END IF;
  ELSIF p_scan_accuracy IS NOT NULL AND p_scan_accuracy > 250 THEN
    v_gps_alert := true;
    v_gps_alert_reason := format(
      'Précision GPS faible : ±%s m (plafond 250 m)',
      round(LEAST(p_scan_accuracy, 999999.0))::integer
    );
  END IF;

  -- Dernier scan de l'équipe (anti-antidatage + contrôle vitesse/téléportation)
  SELECT
    s.scanned_at,
    s.server_received_at,
    s.scan_latitude,
    s.scan_longitude,
    s.scan_accuracy,
    COALESCE(s.validated_by_admin, false) AS validated_by_admin,
    COALESCE(s.scan_latitude, b.latitude) AS prev_lat,
    COALESCE(s.scan_longitude, b.longitude) AS prev_lng
  INTO v_prev_scan
  FROM public.scans s
  LEFT JOIN public.beacons b ON b.id = s.beacon_id
  WHERE s.team_id = v_team.id
  ORDER BY s.scanned_at DESC, s.server_received_at DESC
  LIMIT 1;

  v_has_prev_scan := FOUND;
  IF v_has_prev_scan THEN
    v_last_scan_at := v_prev_scan.scanned_at;
  END IF;

  IF v_game_started_at IS NOT NULL AND v_last_scan_at IS NOT NULL THEN
    v_min_valid_ts := GREATEST(v_game_started_at, v_last_scan_at);
  ELSE
    v_min_valid_ts := COALESCE(v_game_started_at, v_last_scan_at);
  END IF;

  -- Plafonnement strict du futur à +15 s (empêche le postdatage pour fausser la vitesse)
  v_effective_scanned_at := COALESCE(p_scanned_at, v_server_now);
  IF v_effective_scanned_at > (v_server_now + interval '15 seconds')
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

  -- Contrôle anti-téléportation / séparation d'équipe (>120 km/h sur >=300 m ajustés)
  -- - Ignoré si le scan précédent a été validé manuellement par l'admin
  -- - Soustrait l'incertitude GPS (plafonnée à 150 m par scan) pour éviter les faux positifs
  -- - Utilise les horodatages serveur (server_received_at) pour les scans en ligne (<=30 s)
  --   afin d'empêcher tout contournement via p_scanned_at client, tout en restant compatible
  --   avec la synchronisation différée hors-ligne.
  v_curr_lat := COALESCE(p_scan_lat, v_beacon.latitude);
  v_curr_lng := COALESCE(p_scan_lng, v_beacon.longitude);
  IF v_has_prev_scan
     AND NOT v_prev_scan.validated_by_admin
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

    v_gps_uncertainty_meters :=
      CASE
        WHEN p_scan_lat IS NOT NULL AND p_scan_lng IS NOT NULL
        THEN round(LEAST(GREATEST(0.0, COALESCE(p_scan_accuracy, 0.0)), 150.0))::integer
        ELSE 0
      END
      + CASE
        WHEN v_prev_scan.scan_latitude IS NOT NULL AND v_prev_scan.scan_longitude IS NOT NULL
        THEN round(LEAST(GREATEST(0.0, COALESCE(v_prev_scan.scan_accuracy, 0.0)), 150.0))::integer
        ELSE 0
      END;
    v_adjusted_travel_meters := GREATEST(0, v_travel_meters - v_gps_uncertainty_meters);

    v_curr_is_online := ABS(EXTRACT(EPOCH FROM (v_server_now - v_effective_scanned_at))) <= 30;
    v_prev_is_online := v_prev_scan.server_received_at IS NOT NULL
      AND ABS(EXTRACT(EPOCH FROM (v_prev_scan.server_received_at - v_prev_scan.scanned_at))) <= 30;

    IF v_curr_is_online AND v_prev_is_online THEN
      v_delta_sec := EXTRACT(EPOCH FROM (v_server_now - v_prev_scan.server_received_at));
    ELSE
      v_delta_sec := EXTRACT(EPOCH FROM (v_effective_scanned_at - v_prev_scan.scanned_at));
    END IF;

    IF v_adjusted_travel_meters >= 300 AND (
      v_delta_sec <= 10 OR ((v_adjusted_travel_meters / GREATEST(1.0, v_delta_sec)) * 3.6) > 120
    ) THEN
      v_speed_alert_triggered := true;
      v_speed_kmh := round((v_adjusted_travel_meters / GREATEST(1.0, v_delta_sec)) * 3.6)::integer;
      v_gps_alert := true;
      v_gps_alert_reason := CASE
        WHEN v_gps_alert_reason IS NULL THEN format(
          'Vitesse suspecte : %s m en %s s (%s km/h)',
          v_adjusted_travel_meters,
          GREATEST(1, round(v_delta_sec)::integer),
          v_speed_kmh
        )
        ELSE v_gps_alert_reason || format(
          ' • Vitesse suspecte : %s m en %s s (%s km/h)',
          v_adjusted_travel_meters,
          GREATEST(1, round(v_delta_sec)::integer),
          v_speed_kmh
        )
      END;
    END IF;

    -- Contrôle secondaire sur horodatage serveur (ferme l'angle mort 31 s - 10 min) :
    -- alerte informative non bloquante si deux scans distants arrivent au serveur à >120 km/h
    -- même lorsqu'un scan est déclaré différé/hors-ligne (à vérifier côté admin).
    IF NOT v_speed_alert_triggered
       AND NOT (v_curr_is_online AND v_prev_is_online)
       AND v_prev_scan.server_received_at IS NOT NULL
       AND v_adjusted_travel_meters >= 300 THEN
      v_server_delta_sec := EXTRACT(EPOCH FROM (v_server_now - v_prev_scan.server_received_at));
      IF v_server_delta_sec <= 10 OR ((v_adjusted_travel_meters / GREATEST(1.0, v_server_delta_sec)) * 3.6) > 120 THEN
        v_gps_alert := true;
        v_gps_alert_reason := CASE
          WHEN v_gps_alert_reason IS NULL THEN format(
            'Déplacement serveur rapide : %s m en %s s serveur (synchro différée à vérifier)',
            v_adjusted_travel_meters,
            GREATEST(1, round(v_server_delta_sec)::integer)
          )
          ELSE v_gps_alert_reason || format(
            ' • Déplacement serveur rapide : %s m en %s s serveur (synchro différée à vérifier)',
            v_adjusted_travel_meters,
            GREATEST(1, round(v_server_delta_sec)::integer)
          )
        END;
      END IF;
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

  -- CAS STANDARD : Balise de parcours séquentielle (ordre déjà validé ci-dessus)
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
-- 4. RPC : force_validate_arrival (garde explicite si aucune balise Arrivée)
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

  -- Évite toute violation NOT NULL sur public.scans.beacon_id si aucune balise Arrivée n'est configurée
  IF v_arrival_beacon_id IS NULL THEN
    RETURN jsonb_build_object(
      'status', 400,
      'code', 'no_arrival_beacon',
      'error', 'Aucune balise Arrivée (is_arrival = true) n''est configurée. Crée ou définis d''abord une balise Arrivée.'
    );
  END IF;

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
-- 5. Permissions EXECUTE strictes (service_role uniquement)
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.validate_beacon_scan(uuid, uuid, timestamptz, double precision, double precision, double precision, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.force_validate_arrival(uuid, text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.validate_beacon_scan(uuid, uuid, timestamptz, double precision, double precision, double precision, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.force_validate_arrival(uuid, text) TO service_role;
