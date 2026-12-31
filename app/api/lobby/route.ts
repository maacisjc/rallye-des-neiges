import { NextResponse } from 'next/server';
import { getServiceSupabase } from '@/lib/server-supabase';
import type { GameSettings, LobbyResponse } from '@/lib/types';

function normalizeSettings(
  row: {
    planned_start_time?: string | null;
    is_started?: boolean | null;
    registrations_open?: boolean | null;
    updated_at?: string | null;
  } | null
): GameSettings {
  return {
    planned_start_time: row?.planned_start_time ?? null,
    is_started: Boolean(row?.is_started),
    registrations_open: row?.registrations_open !== false,
    updated_at: row?.updated_at ?? null,
  };
}

export async function GET() {
  try {
    const supabase = getServiceSupabase();

    const [settingsRes, nonTestTeamsRes] = await Promise.all([
      supabase
        .from('game_settings')
        .select('planned_start_time, is_started, registrations_open, updated_at')
        .eq('id', 1)
        .maybeSingle(),
      supabase
        .from('teams')
        .select('name')
        .eq('is_test', false)
        .order('name', { ascending: true }),
    ]);

    let settings: GameSettings = {
      planned_start_time: null,
      is_started: false,
      registrations_open: true,
      updated_at: null,
    };

    if (!settingsRes.error && settingsRes.data) {
      settings = normalizeSettings(
        settingsRes.data as {
          planned_start_time?: string | null;
          is_started?: boolean | null;
          registrations_open?: boolean | null;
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
      settings = {
        planned_start_time: null,
        is_started: s?.status === 'running' || (s?.status === undefined && s?.is_frozen === false),
        registrations_open: true,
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
    };

    return NextResponse.json(payload, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch {
    return NextResponse.json(
      { error: "Impossible de charger la salle d'attente." },
      { status: 500 }
    );
  }
}
