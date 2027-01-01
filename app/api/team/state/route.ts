import { NextResponse } from 'next/server';
import { jsonWithEtag } from '@/lib/http-cache';
import {
  TEAM_COOKIE_NAME,
  getAuthenticatedTeamId,
  getServiceSupabase,
} from '@/lib/server-supabase';
import type {
  GamePhase,
  GameSettings,
  GameStatus,
  PublicBeacon,
  TeamStateResponse,
  UnlockedClue,
  ValidatedBeacon,
} from '@/lib/types';

type DashboardRpcResult = Omit<TeamStateResponse, 'gameStatus'> & {
  found: boolean;
  gameStatus?: string | null;
  gameStartedAt?: string | null;
  isArrivalValidated?: boolean;
  gameSettings?: Partial<GameSettings> | null;
};

type GameStateRow = {
  status?: string | null;
  is_frozen?: boolean | null;
  is_final_unlocked?: boolean | null;
  started_at?: string | null;
};

type GameSettingsRow = {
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
};

function resolveGameStatus(row: GameStateRow | null | undefined): GameStatus {
  if (!row) return 'waiting';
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

function normalizePhase(
  raw: string | null | undefined,
  isStarted: boolean,
  registrationsOpen: boolean,
  fallbackStatus: GameStatus
): GamePhase {
  if (raw === 'preparation' || raw === 'lobby' || raw === 'running' || raw === 'finished') {
    return raw;
  }
  if (fallbackStatus === 'finished') return 'finished';
  if (isStarted) return 'running';
  return registrationsOpen ? 'lobby' : 'preparation';
}

function normalizeGameSettings(
  row: GameSettingsRow | null | undefined,
  fallbackStatus: GameStatus
): GameSettings {
  if (!row) {
    const isStarted = fallbackStatus === 'running';
    return {
      phase: normalizePhase(null, isStarted, true, fallbackStatus),
      planned_start_time: null,
      planned_end_time: null,
      is_started: isStarted,
      registrations_open: true,
      allow_reverse: true,
      broadcast_message: null,
      broadcast_updated_at: null,
      gps_penalty_minutes: 10,
      updated_at: null,
    };
  }
  const isStarted = Boolean(row.is_started);
  const registrationsOpen = row.registrations_open !== false;
  return {
    phase: normalizePhase(row.phase, isStarted, registrationsOpen, fallbackStatus),
    planned_start_time: row.planned_start_time ?? null,
    planned_end_time: row.planned_end_time ?? null,
    is_started: isStarted,
    registrations_open: registrationsOpen,
    allow_reverse: row.allow_reverse !== false,
    broadcast_message: row.broadcast_message ?? null,
    broadcast_updated_at: row.broadcast_updated_at ?? null,
    gps_penalty_minutes:
      typeof row.gps_penalty_minutes === 'number' ? row.gps_penalty_minutes : 10,
    updated_at: row.updated_at ?? null,
  };
}

export async function GET(req: Request) {
  // Sécurité anti-IDOR : on lit UNIQUEMENT le cookie HttpOnly signé HMAC
  const teamId = getAuthenticatedTeamId(req);

  if (!teamId) {
    return NextResponse.json({ error: 'Aucune équipe connectée.' }, { status: 401 });
  }

  try {
    const supabase = getServiceSupabase();

    // 1. Chemin rapide : RPC unique (évite des requêtes DB redondantes toutes les 15 s)
    const { data: rpcData, error: rpcErr } = await supabase.rpc('get_team_dashboard_state', {
      p_team_id: teamId,
    });

    if (!rpcErr && rpcData) {
      const result = rpcData as DashboardRpcResult;
      if (!result.found) {
        const res = NextResponse.json({ error: 'Équipe introuvable.' }, { status: 404 });
        res.cookies.delete(TEAM_COOKIE_NAME);
        return res;
      }

      let fallbackGameStatus: GameStatus | null = isValidGameStatus(result.gameStatus)
        ? result.gameStatus
        : null;
      let gameStartedAt: string | null = result.gameStartedAt ?? null;
      let gameSettings: GameSettings | null =
        result.gameSettings && typeof result.gameSettings.is_started === 'boolean'
          ? normalizeGameSettings(
              result.gameSettings as GameSettingsRow,
              fallbackGameStatus ?? 'waiting'
            )
          : null;

      if (!fallbackGameStatus || !gameSettings) {
        const [gameStateRes, gameSettingsRes] = await Promise.all([
          fallbackGameStatus
            ? Promise.resolve({ data: null, error: null })
            : supabase.from('game_state').select('*').eq('id', 1).maybeSingle(),
          gameSettings
            ? Promise.resolve({ data: null, error: null })
            : supabase.from('game_settings').select('*').eq('id', 1).maybeSingle(),
        ]);

        if (!fallbackGameStatus) {
          const gsRow = gameStateRes.data as GameStateRow | null;
          fallbackGameStatus = gameStateRes.error ? 'waiting' : resolveGameStatus(gsRow);
          gameStartedAt = gameStartedAt ?? gsRow?.started_at ?? null;
        }
        if (!gameSettings) {
          gameSettings = gameSettingsRes.error
            ? normalizeGameSettings(null, fallbackGameStatus)
            : normalizeGameSettings(
                gameSettingsRes.data as GameSettingsRow | null,
                fallbackGameStatus
              );
        }
      }

      let isTest = Boolean(result.team?.is_test);
      if (result.team?.is_test === undefined) {
        const { data: teamFlag } = await supabase
          .from('teams')
          .select('is_test')
          .eq('id', teamId)
          .maybeSingle();
        if (teamFlag && typeof (teamFlag as { is_test?: boolean }).is_test === 'boolean') {
          isTest = Boolean((teamFlag as { is_test?: boolean }).is_test);
        }
      }

      const gameStatus: GameStatus = fallbackGameStatus;

      const canAccessGame =
        gameSettings.is_started || isTest || gameStatus === 'finished';

      // Verrouillage backend strict : aucune balise, coordonnée ni indice tant que le jeu n'est pas lancé
      if (!canAccessGame) {
        return jsonWithEtag(req, {
          team: {
            id: result.team.id,
            name: result.team.name,
            current_step: 0,
            total_steps: 0,
            is_test: false,
            finished_at: null,
            penalty_minutes: 0,
            net_elapsed_ms: null,
          },
          activeBeacon: null,
          validatedBeacons: [],
          unlockedClues: [],
          isCompleted: false,
          isArrivalValidated: false,
          gameStatus: 'waiting',
          gameStartedAt,
          gameSettings,
        });
      }

      const resolvedGameStatus: GameStatus =
        isTest && !gameSettings.is_started && gameStatus !== 'finished'
          ? 'running'
          : gameStatus;

      const teamPayload = {
        ...result.team,
        is_test: isTest,
        finished_at: result.team.finished_at ?? null,
        penalty_minutes: result.team.penalty_minutes ?? 0,
        net_elapsed_ms: result.team.net_elapsed_ms ?? null,
      };

      const payload: TeamStateResponse = {
        team: teamPayload,
        activeBeacon: result.activeBeacon ?? null,
        validatedBeacons: result.validatedBeacons ?? [],
        unlockedClues: result.unlockedClues ?? [],
        isCompleted: Boolean(result.isCompleted),
        isArrivalValidated: Boolean(result.isArrivalValidated || result.team.finished_at),
        gameStatus: resolvedGameStatus,
        gameStartedAt,
        gameSettings,
      };

      // Exclure le champ volatil net_elapsed_ms du fingerprint tant que l'arrivée n'est pas validée
      // (la RPC le recalcule avec now() pendant la course, tandis que le client calcule le chrono live).
      const fingerprintSource: TeamStateResponse = teamPayload.finished_at
        ? payload
        : {
            ...payload,
            team: {
              ...teamPayload,
              net_elapsed_ms: null,
            },
          };

      return jsonWithEtag(req, payload, { fingerprintSource });
    }

    if (rpcErr && rpcErr.code !== 'PGRST202' && rpcErr.code !== '42883') {
      throw rpcErr;
    }

    const [gameStateRes, gameSettingsRes] = await Promise.all([
      supabase.from('game_state').select('*').eq('id', 1).maybeSingle(),
      supabase.from('game_settings').select('*').eq('id', 1).maybeSingle(),
    ]);

    const gsRow = gameStateRes.data as GameStateRow | null;
    const fallbackGameStatus: GameStatus = gameStateRes.error
      ? 'waiting'
      : resolveGameStatus(gsRow);
    const gameStartedAt = gsRow?.started_at ?? null;

    const fetchedSettings: GameSettings = gameSettingsRes.error
      ? normalizeGameSettings(null, fallbackGameStatus)
      : normalizeGameSettings(gameSettingsRes.data as GameSettingsRow | null, fallbackGameStatus);

    // 2. Fallback si get_team_dashboard_state n'est pas encore déployée
    let teamRes = await supabase
      .from('teams')
      .select('id, name, current_step, beacon_order, is_test, finished_at')
      .eq('id', teamId)
      .maybeSingle();

    if (
      teamRes.error &&
      (teamRes.error.code === '42703' || teamRes.error.code === 'PGRST204')
    ) {
      teamRes = (await supabase
        .from('teams')
        .select('id, name, current_step, beacon_order')
        .eq('id', teamId)
        .maybeSingle()) as typeof teamRes;
    }

    if (teamRes.error) throw teamRes.error;
    const team = teamRes.data as {
      id: string;
      name: string;
      current_step: number;
      beacon_order: string[];
      is_test?: boolean;
      finished_at?: string | null;
    } | null;

    if (!team) {
      const res = NextResponse.json({ error: 'Équipe introuvable.' }, { status: 404 });
      res.cookies.delete(TEAM_COOKIE_NAME);
      return res;
    }

    const isTest = Boolean(team.is_test);
    const canAccessGame =
      fetchedSettings.is_started || isTest || fallbackGameStatus === 'finished';

    if (!canAccessGame) {
      return jsonWithEtag(req, {
        team: {
          id: team.id,
          name: team.name,
          current_step: 0,
          total_steps: 0,
          is_test: false,
          finished_at: null,
          penalty_minutes: 0,
          net_elapsed_ms: null,
        },
        activeBeacon: null,
        validatedBeacons: [],
        unlockedClues: [],
        isCompleted: false,
        isArrivalValidated: false,
        gameStatus: 'waiting',
        gameStartedAt,
        gameSettings: fetchedSettings,
      });
    }

    const [
      { data: beaconsData, error: bErr },
      { data: cluesData, error: cErr },
      { data: scansData, error: sErr },
    ] = await Promise.all([
      supabase.from('beacons').select('id, name, latitude, longitude'),
      supabase.from('clues').select('step_number, content').order('step_number', { ascending: true }),
      supabase
        .from('scans')
        .select('beacon_id, step_number, scanned_at')
        .eq('team_id', teamId)
        .order('step_number', { ascending: true }),
    ]);

    if (bErr) throw bErr;
    if (cErr) throw cErr;
    if (sErr) throw sErr;

    const beaconMap = new Map<string, PublicBeacon>(
      ((beaconsData || []) as PublicBeacon[]).map((b) => [b.id, b])
    );
    const beaconOrder = Array.isArray(team.beacon_order) ? (team.beacon_order as string[]) : [];
    const totalSteps = beaconOrder.length;
    const currentStep = Math.min(Math.max(Number(team.current_step || 0), 0), totalSteps);
    const isArrivalValidated = Boolean(team.finished_at);
    const isCompleted = isArrivalValidated || (totalSteps > 0 && currentStep >= totalSteps);

    let activeBeacon: PublicBeacon | null = null;
    if (!isArrivalValidated && currentStep < totalSteps) {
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

    return jsonWithEtag(req, {
      team: {
        id: team.id,
        name: team.name,
        current_step: currentStep,
        total_steps: totalSteps,
        is_test: isTest,
        finished_at: team.finished_at ?? null,
        penalty_minutes: 0,
        net_elapsed_ms: null,
      },
      activeBeacon,
      validatedBeacons,
      unlockedClues,
      isCompleted,
      isArrivalValidated,
      gameStatus: isTest && !fetchedSettings.is_started ? 'running' : fallbackGameStatus,
      gameStartedAt,
      gameSettings: fetchedSettings,
    });
  } catch {
    return NextResponse.json(
      { error: "Impossible de charger l'état de l'équipe." },
      { status: 500 }
    );
  }
}
