import { NextResponse } from 'next/server';
import {
  TEAM_COOKIE_NAME,
  getAuthenticatedTeamId,
  getServiceSupabase,
} from '@/lib/server-supabase';
import type {
  GameStatus,
  PublicBeacon,
  TeamStateResponse,
  UnlockedClue,
  ValidatedBeacon,
} from '@/lib/types';

type DashboardRpcResult = Omit<TeamStateResponse, 'gameStatus'> & {
  found: boolean;
  gameStatus?: string | null;
};

type GameStateRow = {
  status?: string | null;
  is_frozen?: boolean | null;
  is_final_unlocked?: boolean | null;
};

function resolveGameStatus(row: GameStateRow | null | undefined): GameStatus {
  if (!row) return 'running';
  if (row.status === 'waiting' || row.status === 'running' || row.status === 'finished') {
    return row.status;
  }
  if (row.is_final_unlocked) return 'finished';
  if (row.is_frozen) return 'waiting';
  return 'running';
}

function isValidGameStatus(value: unknown): value is GameStatus {
  return value === 'waiting' || value === 'running' || value === 'finished';
}

export async function GET(req: Request) {
  // Sécurité anti-IDOR : on lit UNIQUEMENT le cookie HttpOnly signé HMAC
  const teamId = getAuthenticatedTeamId(req);

  if (!teamId) {
    return NextResponse.json({ error: 'Aucune équipe connectée.' }, { status: 401 });
  }

  try {
    const supabase = getServiceSupabase();

    // 1. Chemin rapide : 1 seule RPC PostgreSQL (lecture game_state en parallèle si RPC non encore mise à jour)
    const [{ data: rpcData, error: rpcErr }, gameStateRes] = await Promise.all([
      supabase.rpc('get_team_dashboard_state', {
        p_team_id: teamId,
      }),
      supabase.from('game_state').select('*').eq('id', 1).maybeSingle(),
    ]);

    const fallbackGameStatus: GameStatus = gameStateRes.error
      ? 'running'
      : resolveGameStatus(gameStateRes.data as GameStateRow | null);

    if (!rpcErr && rpcData) {
      const result = rpcData as DashboardRpcResult;
      if (!result.found) {
        const res = NextResponse.json({ error: 'Équipe introuvable.' }, { status: 404 });
        res.cookies.delete(TEAM_COOKIE_NAME);
        return res;
      }

      const gameStatus: GameStatus = isValidGameStatus(result.gameStatus)
        ? result.gameStatus
        : fallbackGameStatus;

      return NextResponse.json({
        team: result.team,
        activeBeacon: result.activeBeacon ?? null,
        validatedBeacons: result.validatedBeacons ?? [],
        unlockedClues: result.unlockedClues ?? [],
        isCompleted: Boolean(result.isCompleted),
        gameStatus,
      });
    }

    if (rpcErr && rpcErr.code !== 'PGRST202' && rpcErr.code !== '42883') {
      throw rpcErr;
    }

    // 2. Fallback si get_team_dashboard_state n'est pas encore déployée
    const [
      { data: team, error: teamErr },
      { data: beaconsData, error: bErr },
      { data: cluesData, error: cErr },
      { data: scansData, error: sErr },
    ] = await Promise.all([
      supabase
        .from('teams')
        .select('id, name, current_step, beacon_order')
        .eq('id', teamId)
        .maybeSingle(),
      supabase.from('beacons').select('id, name, latitude, longitude'),
      supabase.from('clues').select('step_number, content').order('step_number', { ascending: true }),
      supabase
        .from('scans')
        .select('beacon_id, step_number, scanned_at')
        .eq('team_id', teamId)
        .order('step_number', { ascending: true }),
    ]);

    if (teamErr) throw teamErr;
    if (!team) {
      const res = NextResponse.json({ error: 'Équipe introuvable.' }, { status: 404 });
      res.cookies.delete(TEAM_COOKIE_NAME);
      return res;
    }
    if (bErr) throw bErr;
    if (cErr) throw cErr;
    if (sErr) throw sErr;

    const beaconMap = new Map<string, PublicBeacon>(
      ((beaconsData || []) as PublicBeacon[]).map((b) => [b.id, b])
    );
    const beaconOrder = Array.isArray(team.beacon_order) ? (team.beacon_order as string[]) : [];
    const totalSteps = beaconOrder.length;
    const currentStep = Math.min(Math.max(Number(team.current_step || 0), 0), totalSteps);
    const isCompleted = totalSteps > 0 && currentStep >= totalSteps;

    let activeBeacon: PublicBeacon | null = null;
    if (currentStep < totalSteps) {
      const activeId = beaconOrder[currentStep];
      activeBeacon = beaconMap.get(activeId) || null;
    }

    const scanByStep = new Map<number, string>(
      (scansData || []).map((s) => [Number(s.step_number), String(s.scanned_at)])
    );
    const validatedBeacons: ValidatedBeacon[] = [];
    for (let i = 0; i < currentStep; i++) {
      const b = beaconMap.get(beaconOrder[i]);
      if (b) {
        validatedBeacons.push({
          ...b,
          step_number: i + 1,
          scanned_at: scanByStep.get(i + 1),
        });
      }
    }

    const unlockedClues: UnlockedClue[] = ((cluesData || []) as UnlockedClue[]).filter(
      (c) => c.step_number >= 1 && c.step_number <= currentStep
    );

    return NextResponse.json({
      team: {
        id: team.id,
        name: team.name,
        current_step: currentStep,
        total_steps: totalSteps,
      },
      activeBeacon,
      validatedBeacons,
      unlockedClues,
      isCompleted,
      gameStatus: fallbackGameStatus,
    });
  } catch {
    return NextResponse.json(
      { error: "Impossible de charger l'état de l'équipe." },
      { status: 500 }
    );
  }
}
