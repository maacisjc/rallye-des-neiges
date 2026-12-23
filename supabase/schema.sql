-- ============================================================================
-- Rallye des Neiges — Schéma Supabase Sécurisé (RLS strict + RPC atomiques)
-- Exécuter dans Supabase -> SQL Editor
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Table des balises physiques (puces NFC / QR codes de secours)
CREATE TABLE IF NOT EXISTS public.beacons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  token uuid UNIQUE NOT NULL DEFAULT gen_random_uuid(),
  latitude double precision NULL,
  longitude double precision NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 2. Table des indices globaux (liés au rang d'étape 1..X, indépendants des balises)
CREATE TABLE IF NOT EXISTS public.clues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  step_number integer UNIQUE NOT NULL CHECK (step_number >= 1),
  content text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 3. Table des équipes
CREATE TABLE IF NOT EXISTS public.teams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text UNIQUE NOT NULL,
  password text NOT NULL DEFAULT '',
  current_step integer NOT NULL DEFAULT 0,
  beacon_order uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.teams
  ADD COLUMN IF NOT EXISTS password text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS current_step integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS beacon_order uuid[] NOT NULL DEFAULT '{}';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'teams' AND column_name = 'pin_code'
  ) THEN
    ALTER TABLE public.teams ALTER COLUMN pin_code DROP NOT NULL;
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'teams' AND column_name = 'assigned_order'
  ) THEN
    ALTER TABLE public.teams ALTER COLUMN assigned_order DROP NOT NULL;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS teams_name_lower_idx ON public.teams (LOWER(name));

-- 4. Table des scans validés
CREATE TABLE IF NOT EXISTS public.scans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  beacon_id uuid REFERENCES public.beacons(id) ON DELETE CASCADE,
  step_number integer,
  validated_by_admin boolean NOT NULL DEFAULT false,
  admin_note text NULL,
  scanned_at timestamptz NOT NULL DEFAULT now()
);

-- 4b. Table d'état global de la partie (compatible avec les colonnes historiques)
CREATE TABLE IF NOT EXISTS public.game_state (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('waiting', 'running', 'finished')),
  is_frozen boolean NOT NULL DEFAULT false,
  is_final_unlocked boolean NOT NULL DEFAULT false,
  started_at timestamptz NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.game_state
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'running',
  ADD COLUMN IF NOT EXISTS is_frozen boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_final_unlocked boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS started_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'game_state_status_check'
      AND conrelid = 'public.game_state'::regclass
  ) THEN
    ALTER TABLE public.game_state
      ADD CONSTRAINT game_state_status_check
      CHECK (status IN ('waiting', 'running', 'finished'));
  END IF;
END $$;

INSERT INTO public.game_state (id, status, is_frozen, is_final_unlocked)
VALUES (1, 'running', false, false)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.scans
  ADD COLUMN IF NOT EXISTS beacon_id uuid REFERENCES public.beacons(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS step_number integer,
  ADD COLUMN IF NOT EXISTS validated_by_admin boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS admin_note text NULL,
  ADD COLUMN IF NOT EXISTS server_received_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS client_id uuid,
  ADD COLUMN IF NOT EXISTS scan_latitude double precision NULL,
  ADD COLUMN IF NOT EXISTS scan_longitude double precision NULL,
  ADD COLUMN IF NOT EXISTS scan_accuracy double precision NULL,
  ADD COLUMN IF NOT EXISTS distance_meters integer NULL,
  ADD COLUMN IF NOT EXISTS gps_alert boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS gps_alert_reason text NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'scans' AND column_name = 'checkpoint_id'
  ) THEN
    ALTER TABLE public.scans ALTER COLUMN checkpoint_id DROP NOT NULL;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS scans_team_step_uidx
  ON public.scans (team_id, step_number)
  WHERE step_number IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS scans_team_beacon_uidx
  ON public.scans (team_id, beacon_id)
  WHERE beacon_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS scans_team_client_uidx
  ON public.scans (team_id, client_id)
  WHERE client_id IS NOT NULL;

-- 5. Fonctions RPC transactionnelles (exécutables uniquement par service_role)

-- 5a. Validation atomique d'un scan (idempotence client_id + verrouillage équipe + anti-antidatage + alerte GPS)
DROP FUNCTION IF EXISTS public.increment_score(uuid, integer);
DROP FUNCTION IF EXISTS public.validate_beacon_scan(uuid, uuid, timestamp with time zone);
DROP FUNCTION IF EXISTS public.validate_beacon_scan(uuid, uuid, timestamp with time zone, double precision, double precision, double precision, text);
DROP FUNCTION IF EXISTS public.validate_beacon_scan(uuid, uuid, timestamp with time zone, double precision, double precision, double precision, text, uuid);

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

  SELECT id, name, current_step, beacon_order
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

-- 5d. Chargement du tableau de bord équipe en une seule RPC
CREATE OR REPLACE FUNCTION public.get_team_dashboard_state(p_team_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_team RECORD;
  v_total_steps integer;
  v_current_step integer;
  v_active_beacon jsonb := NULL;
  v_validated_beacons jsonb := '[]'::jsonb;
  v_unlocked_clues jsonb := '[]'::jsonb;
  v_game_status text := 'running';
BEGIN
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

  v_game_status := COALESCE(v_game_status, 'running');

  SELECT id, name, current_step, beacon_order
  INTO v_team
  FROM public.teams
  WHERE id = p_team_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('found', false);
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
      'total_steps', v_total_steps
    ),
    'activeBeacon', v_active_beacon,
    'validatedBeacons', v_validated_beacons,
    'unlockedClues', v_unlocked_clues,
    'isCompleted', v_total_steps > 0 AND v_current_step >= v_total_steps,
    'gameStatus', v_game_status
  );
END;
$$;

-- 5b. Échange atomique de deux indices
CREATE OR REPLACE FUNCTION public.swap_clue_steps(p_clue_a uuid, p_clue_b uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_step_a integer;
  v_step_b integer;
BEGIN
  SELECT step_number INTO v_step_a FROM public.clues WHERE id = p_clue_a FOR UPDATE;
  SELECT step_number INTO v_step_b FROM public.clues WHERE id = p_clue_b FOR UPDATE;
  IF v_step_a IS NULL OR v_step_b IS NULL THEN
    RAISE EXCEPTION 'Indice introuvable';
  END IF;

  UPDATE public.clues SET step_number = 999999 WHERE id = p_clue_a;
  UPDATE public.clues SET step_number = v_step_a WHERE id = p_clue_b;
  UPDATE public.clues SET step_number = v_step_b WHERE id = p_clue_a;
END;
$$;

-- 5c. Attribution transactionnelle des parcours uniques à toutes les équipes
DROP FUNCTION IF EXISTS public.assign_team_routes(jsonb);
DROP FUNCTION IF EXISTS public.assign_team_routes(jsonb, boolean);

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

-- 5e. Validation manuelle de secours par l'admin (balise enneigée / arrachée)
CREATE OR REPLACE FUNCTION public.force_advance_step(
  p_team_id uuid,
  p_admin_note text DEFAULT 'Validation manuelle admin'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_team RECORD;
  v_order_len integer;
  v_expected_id uuid;
  v_next_step integer;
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

  UPDATE public.teams
  SET current_step = v_next_step
  WHERE id = v_team.id;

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
  ON CONFLICT DO NOTHING;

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

-- 5f. Suppression propre d'une balise (réaligne beacon_order, current_step et step_number des scans)
CREATE OR REPLACE FUNCTION public.delete_beacon_cleanly(p_beacon_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_team RECORD;
  v_old_order uuid[];
  v_old_step integer;
  v_removed_pos integer;
  v_next_order uuid[];
  v_next_len integer;
  v_next_step integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.beacons WHERE id = p_beacon_id) THEN
    RETURN jsonb_build_object('status', 404, 'error', 'Balise introuvable.');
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

  RETURN jsonb_build_object('status', 200, 'success', true);
END;
$$;

-- 5g. Réinitialisation atomique d'une seule équipe (conserve son parcours, supprime ses scans)
CREATE OR REPLACE FUNCTION public.reset_team_progress(p_team_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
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
  SET current_step = 0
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

-- 5g. Réinitialisation globale de la partie (conserve équipes, balises, indices et parcours)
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

-- 5h. Suppression atomique d'une équipe et de ses scans associés (cascade propre)
CREATE OR REPLACE FUNCTION public.delete_team_cascade(p_team_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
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

  DELETE FROM public.teams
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

-- 5i. Mise à jour atomique de l'état global du jeu (En attente / En cours / Terminé)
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

-- 5j. Lecture détaillée admin d'une équipe (parcours complet, historique scans, indices)
CREATE OR REPLACE FUNCTION public.get_admin_team_detail(p_team_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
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
  v_started_at timestamptz := NULL;
  v_last_scan_at timestamptz := NULL;
  v_scans_count integer := 0;
  v_elapsed_ms bigint := NULL;
BEGIN
  SELECT id, name, current_step, beacon_order, created_at
  INTO v_team
  FROM public.teams
  WHERE id = p_team_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('found', false);
  END IF;

  v_total_steps := COALESCE(array_length(v_team.beacon_order, 1), 0);
  v_current_step := LEAST(GREATEST(COALESCE(v_team.current_step, 0), 0), v_total_steps);
  v_is_completed := v_total_steps > 0 AND v_current_step >= v_total_steps;

  IF v_total_steps > 0 AND NOT v_is_completed THEN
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
            WHEN u.ord::integer = v_current_step + 1 THEN 'current'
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
        'scanned_at', s.scanned_at,
        'validated_by_admin', COALESCE(s.validated_by_admin, false),
        'admin_note', s.admin_note
      )
      ORDER BY s.scanned_at ASC, s.step_number ASC NULLS LAST
    ),
    '[]'::jsonb
  ),
  MIN(s.scanned_at),
  MAX(s.scanned_at),
  COUNT(*)::integer
  INTO v_scans, v_started_at, v_last_scan_at, v_scans_count
  FROM public.scans s
  LEFT JOIN public.beacons b ON b.id = s.beacon_id
  WHERE s.team_id = v_team.id;

  IF v_started_at IS NOT NULL THEN
    IF v_is_completed AND v_last_scan_at IS NOT NULL THEN
      v_elapsed_ms := GREATEST(0, (EXTRACT(EPOCH FROM (v_last_scan_at - v_started_at)) * 1000)::bigint);
    ELSE
      v_elapsed_ms := GREATEST(0, (EXTRACT(EPOCH FROM (now() - v_started_at)) * 1000)::bigint);
    END IF;
  END IF;

  IF v_current_step > 0 THEN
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
      'created_at', v_team.created_at,
      'is_completed', v_is_completed,
      'active_beacon_name', v_active_beacon_name
    ),
    'stats', jsonb_build_object(
      'started_at', v_started_at,
      'last_scan_at', v_last_scan_at,
      'total_elapsed_ms', v_elapsed_ms,
      'scans_count', v_scans_count
    ),
    'route', v_route,
    'scans', v_scans,
    'unlockedClues', v_unlocked_clues
  );
END;
$$;

-- 6. Sécurité RLS stricte : bloquer totalement anon/authenticated, autoriser uniquement service_role
REVOKE ALL ON SCHEMA public FROM PUBLIC, anon, authenticated;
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

DROP POLICY IF EXISTS "Public read teams" ON public.teams;
DROP POLICY IF EXISTS "Public read checkpoints" ON public.checkpoints;
DROP POLICY IF EXISTS "Public read scans" ON public.scans;
DROP POLICY IF EXISTS "Public read game_state" ON public.game_state;
