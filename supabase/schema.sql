-- ============================================================================
-- Rallye des Neiges — Schéma Supabase (Parcours unique par équipe & Indices)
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

-- 3. Table des équipes (création / mise à jour compatible avec schéma existant)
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

-- Si les anciennes colonnes pin_code / assigned_order existent avec NOT NULL, les rendre optionnelles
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

-- Contrainte d'unicité sur le nom d'équipe (insensible à la casse)
CREATE UNIQUE INDEX IF NOT EXISTS teams_name_lower_idx ON public.teams (LOWER(name));

-- 4. Table des scans validés
CREATE TABLE IF NOT EXISTS public.scans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  beacon_id uuid REFERENCES public.beacons(id) ON DELETE CASCADE,
  step_number integer,
  scanned_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.scans
  ADD COLUMN IF NOT EXISTS beacon_id uuid REFERENCES public.beacons(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS step_number integer;

-- Si l'ancienne colonne checkpoint_id existe avec NOT NULL, la rendre optionnelle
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

-- 5. Sécurité : tout passe par les routes API Next.js (service_role).
--    Aucun accès direct en lecture/écriture depuis le navigateur (anon).
GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;

ALTER TABLE public.beacons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clues ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scans ENABLE ROW LEVEL SECURITY;

-- Nettoyer d'éventuelles anciennes policies permissives pour anon
DROP POLICY IF EXISTS "Public read teams" ON public.teams;
DROP POLICY IF EXISTS "Public read checkpoints" ON public.checkpoints;
DROP POLICY IF EXISTS "Public read scans" ON public.scans;
DROP POLICY IF EXISTS "Public read game_state" ON public.game_state;
