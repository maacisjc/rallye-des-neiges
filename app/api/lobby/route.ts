import { NextResponse } from 'next/server';
import { jsonWithEtag } from '@/lib/http-cache';
import { getServiceSupabase, hasValidAdminSessionCookie } from '@/lib/server-supabase';
import type { GamePhase, GameSettings, LobbyResponse } from '@/lib/types';

function normalizeSettings(
  row: {
    phase?: string | null;
    planned_start_time?: string | null;
    planned_end_time?: string | null;
    is_started?: boolean | null;
    registrations_open?: boolean | null;
    allow_reverse?: boolean | null;
    broadcast_message?: string | null;
    broadcast_updated_at?: string | null;
    gps_penalty_minutes?: number | null;
    updated_at?: string | null;
  } | null
): GameSettings {
  const phase =
    row?.phase === 'preparation' ||
    row?.phase === 'lobby' ||
    row?.phase === 'running' ||
    row?.phase === 'finished'
      ? (row.phase as GamePhase)
      : row?.is_started
        ? 'running'
        : row?.registrations_open === false
          ? 'preparation'
          : 'lobby';

  return {
    phase,
    planned_start_time: row?.planned_start_time ?? null,
    planned_end_time: row?.planned_end_time ?? null,
    is_started: Boolean(row?.is_started),
    registrations_open: row?.registrations_open !== false,
    allow_reverse: row?.allow_reverse !== false,
    broadcast_message: row?.broadcast_message ?? null,
    broadcast_updated_at: row?.broadcast_updated_at ?? null,
    gps_penalty_minutes:
      typeof row?.gps_penalty_minutes === 'number' ? row.gps_penalty_minutes : 10,
    updated_at: row?.updated_at ?? null,
  };
}

export async function GET(req: Request) {
  try {
    const supabase = getServiceSupabase();
    const isAdminPreview = hasValidAdminSessionCookie(req);

    const [settingsRes, nonTestTeamsRes] = await Promise.all([
      supabase
        .from('game_settings')
        .select('*')
        .eq('id', 1)
        .maybeSingle(),
      supabase
        .from('teams')
        .select('name')
        .eq('is_test', false)
        .order('name', { ascending: true }),
    ]);

    let settings: GameSettings = {
      phase: 'lobby',
      planned_start_time: null,
      planned_end_time: null,
      is_started: false,
      registrations_open: true,
      allow_reverse: true,
      broadcast_message: null,
      broadcast_updated_at: null,
      gps_penalty_minutes: 10,
      updated_at: null,
    };

    if (!settingsRes.error && settingsRes.data) {
      settings = normalizeSettings(
        settingsRes.data as {
          phase?: string | null;
          planned_start_time?: string | null;
          planned_end_time?: string | null;
          is_started?: boolean | null;
          registrations_open?: boolean | null;
          allow_reverse?: boolean | null;
          broadcast_message?: string | null;
          broadcast_updated_at?: string | null;
          gps_penalty_minutes?: number | null;
          updated_at?: string | null;
        }
      );
    } else if (
      settingsRes.error &&
      (settingsRes.error.code === '42P01' || settingsRes.error.code === 'PGRST205')
    ) {
      // Fallback temporaire si game_settings n'est pas encore créée
      const { data: stateRow } = await supabase
        .from('game_state')
        .select('status, is_frozen, updated_at')
        .eq('id', 1)
        .maybeSingle();
      const s = stateRow as { status?: string; is_frozen?: boolean; updated_at?: string } | null;
      const isStarted =
        s?.status === 'running' || (s?.status === undefined && s?.is_frozen === false);
      settings = {
        phase: s?.status === 'finished' ? 'finished' : isStarted ? 'running' : 'lobby',
        planned_start_time: null,
        planned_end_time: null,
        is_started: isStarted,
        registrations_open: true,
        allow_reverse: true,
        broadcast_message: null,
        broadcast_updated_at: null,
        gps_penalty_minutes: 10,
        updated_at: s?.updated_at ?? null,
      };
    }

    // Lecture publique strictement limitée au nom des équipes du jeu (hors équipes de test)
    let teamNames: string[] = [];
    if (!nonTestTeamsRes.error && Array.isArray(nonTestTeamsRes.data)) {
      teamNames = nonTestTeamsRes.data
        .map((row) => (typeof row.name === 'string' ? row.name.trim() : ''))
        .filter(Boolean);
    } else {
      const lobbyTeamsRes = await supabase
        .from('lobby_teams')
        .select('name')
        .order('name', { ascending: true });
      if (!lobbyTeamsRes.error && Array.isArray(lobbyTeamsRes.data)) {
        teamNames = lobbyTeamsRes.data
          .map((row) => (typeof row.name === 'string' ? row.name.trim() : ''))
          .filter(Boolean);
      } else {
        const { data: fallbackTeams } = await supabase
          .from('teams')
          .select('name')
          .order('name', { ascending: true });
        teamNames = (fallbackTeams || [])
          .map((row) => (typeof row.name === 'string' ? row.name.trim() : ''))
          .filter(Boolean);
      }
    }

    const payload: LobbyResponse = {
      settings,
      teams: teamNames,
      serverNow: new Date().toISOString(),
      isAdminPreview,
    };

    return jsonWithEtag(req, payload, {
      // On exclut serverNow de l'empreinte ETag pour renvoyer 304 (0 octet) tant que les paramètres et équipes n'ont pas changé
      fingerprintSource: { settings, teams: teamNames, isAdminPreview },
      cacheControl: 'private, no-cache',
    });
  } catch {
    return NextResponse.json(
      { error: "Impossible de charger la salle d'attente." },
      { status: 500 }
    );
  }
}
