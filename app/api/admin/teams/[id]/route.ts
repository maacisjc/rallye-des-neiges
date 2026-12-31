import { NextResponse } from 'next/server';
import { jsonWithEtag } from '@/lib/http-cache';
import {
  getServiceSupabase,
  hashPassword,
  hasValidAdminSessionCookie,
  isAdminAuthorized,
  isSameOriginRequest,
} from '@/lib/server-supabase';
import type {
  AdminTeamDetailResponse,
  AdminTeamRouteItem,
  AdminTeamScan,
  GameStatus,
  UnlockedClue,
} from '@/lib/types';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function resolveGameStatus(
  row: { status?: string | null; is_frozen?: boolean | null; is_final_unlocked?: boolean | null } | null | undefined
): GameStatus | undefined {
  if (!row) return undefined;
  if (row.status === 'waiting' || row.status === 'running' || row.status === 'finished') {
    return row.status;
  }
  if (row.is_final_unlocked) return 'finished';
  if (row.is_frozen) return 'waiting';
  return 'running';
}

type TeamDetailRpcResult = AdminTeamDetailResponse & {
  found: boolean;
};

type DeleteTeamRpcResult = {
  status?: number;
  error?: string;
  success?: boolean;
  teamId?: string;
  teamName?: string;
  deletedScans?: number;
};

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  if (!hasValidAdminSessionCookie(req)) {
    return NextResponse.json({ error: 'Session admin requise.' }, { status: 401 });
  }

  const { id } = await context.params;
  const teamId = typeof id === 'string' ? id.trim() : '';
  if (!teamId || !UUID_REGEX.test(teamId)) {
    return NextResponse.json({ error: "ID d'équipe invalide." }, { status: 400 });
  }

  try {
    const supabase = getServiceSupabase();

    // 1. Chemin principal : RPC PostgreSQL SECURITY DEFINER unique + statut global + défaut pénalité GPS
    const [{ data: rpcData, error: rpcErr }, gameStateRes, gameSettingsRes] = await Promise.all([
      supabase.rpc('get_admin_team_detail', {
        p_team_id: teamId,
      }),
      supabase
        .from('game_state')
        .select('status, is_frozen, is_final_unlocked, started_at')
        .eq('id', 1)
        .maybeSingle(),
      supabase
        .from('game_settings')
        .select('gps_penalty_minutes')
        .eq('id', 1)
        .maybeSingle(),
    ]);

    const gameStateRow = gameStateRes.error
      ? null
      : (gameStateRes.data as {
          status?: string | null;
          is_frozen?: boolean | null;
          is_final_unlocked?: boolean | null;
          started_at?: string | null;
        } | null);

    const gameStatus = resolveGameStatus(gameStateRow);
    const gpsPenaltyDefault =
      !gameSettingsRes.error &&
      typeof (gameSettingsRes.data as { gps_penalty_minutes?: number } | null)
        ?.gps_penalty_minutes === 'number'
        ? (gameSettingsRes.data as { gps_penalty_minutes: number }).gps_penalty_minutes
        : 10;

    if (!rpcErr && rpcData) {
      const result = rpcData as TeamDetailRpcResult;
      if (!result.found) {
        return NextResponse.json({ error: 'Équipe introuvable.' }, { status: 404 });
      }
      let isTest = Boolean(result.team?.is_test);
      if (result.team?.is_test === undefined) {
        const { data: flagRow } = await supabase
          .from('teams')
          .select('is_test')
          .eq('id', teamId)
          .maybeSingle();
        if (flagRow && typeof (flagRow as { is_test?: boolean }).is_test === 'boolean') {
          isTest = Boolean((flagRow as { is_test?: boolean }).is_test);
        }
      }
      const payload = {
        team: { ...result.team, is_test: isTest },
        stats: result.stats,
        route: result.route ?? [],
        scans: result.scans ?? [],
        unlockedClues: result.unlockedClues ?? [],
        gameStatus,
        gpsPenaltyDefault,
      };
      return jsonWithEtag(req, payload, {
        fingerprintSource: result.team?.finished_at
          ? payload
          : {
              ...payload,
              stats: { ...payload.stats, raw_elapsed_ms: null, total_elapsed_ms: null },
            },
      });
    }

    if (rpcErr && rpcErr.code !== 'PGRST202' && rpcErr.code !== '42883') {
      throw rpcErr;
    }

    // 2. Fallback si la RPC get_admin_team_detail n'est pas encore déployée
    const [
      { data: team, error: tErr },
      { data: beacons, error: bErr },
      { data: clues, error: cErr },
      { data: scansRaw, error: sErr },
    ] = await Promise.all([
      supabase
        .from('teams')
        .select('id, name, current_step, beacon_order, is_test, created_at')
        .eq('id', teamId)
        .maybeSingle(),
      supabase.from('beacons').select('id, name, latitude, longitude'),
      supabase
        .from('clues')
        .select('step_number, content')
        .order('step_number', { ascending: true }),
      supabase
        .from('scans')
        .select('id, beacon_id, step_number, scanned_at, validated_by_admin, admin_note')
        .eq('team_id', teamId)
        .order('scanned_at', { ascending: true }),
    ]);

    if (tErr) throw tErr;
    if (!team) {
      return NextResponse.json({ error: 'Équipe introuvable.' }, { status: 404 });
    }
    if (bErr) throw bErr;
    if (cErr) throw cErr;

    let scansList: Array<{
      id: string;
      beacon_id: string | null;
      step_number: number | null;
      scanned_at: string;
      validated_by_admin?: boolean | null;
      admin_note?: string | null;
    }> = [];

    if (sErr) {
      if (sErr.code === '42703' || sErr.code === 'PGRST204') {
        const { data: scansBasic, error: sBasicErr } = await supabase
          .from('scans')
          .select('id, beacon_id, step_number, scanned_at')
          .eq('team_id', teamId)
          .order('scanned_at', { ascending: true });
        if (sBasicErr) throw sBasicErr;
        scansList = scansBasic || [];
      } else {
        throw sErr;
      }
    } else {
      scansList = scansRaw || [];
    }

    const beaconMap = new Map(
      (beacons || []).map((b) => [
        b.id as string,
        {
          id: b.id as string,
          name: b.name as string,
          latitude: (b.latitude ?? null) as number | null,
          longitude: (b.longitude ?? null) as number | null,
        },
      ])
    );

    const beaconOrder = Array.isArray(team.beacon_order)
      ? (team.beacon_order as string[])
      : [];
    const totalSteps = beaconOrder.length;
    const currentStep = Math.min(Math.max(Number(team.current_step || 0), 0), totalSteps);
    const isCompleted = totalSteps > 0 && currentStep >= totalSteps;

    const scanByStep = new Map<number, (typeof scansList)[number]>();
    for (const sc of scansList) {
      if (typeof sc.step_number === 'number') {
        scanByStep.set(sc.step_number, sc);
      }
    }

    const route: AdminTeamRouteItem[] = beaconOrder.map((bid, idx) => {
      const stepNumber = idx + 1;
      const b = beaconMap.get(bid);
      const sc = scanByStep.get(stepNumber);
      const status: AdminTeamRouteItem['status'] =
        stepNumber <= currentStep
          ? 'validated'
          : stepNumber === currentStep + 1
            ? 'current'
            : 'upcoming';

      return {
        step_number: stepNumber,
        beacon_id: bid,
        beacon_name: b?.name ?? 'Balise supprimée',
        latitude: b?.latitude ?? null,
        longitude: b?.longitude ?? null,
        status,
        scanned_at: sc?.scanned_at ?? null,
        validated_by_admin: Boolean(sc?.validated_by_admin),
      };
    });

    const scans: AdminTeamScan[] = scansList.map((sc) => ({
      id: sc.id,
      beacon_id: sc.beacon_id,
      beacon_name: sc.beacon_id
        ? (beaconMap.get(sc.beacon_id)?.name ?? 'Balise supprimée')
        : 'Balise inconnue',
      step_number: sc.step_number,
      scanned_at: sc.scanned_at,
      validated_by_admin: Boolean(sc.validated_by_admin),
      admin_note: sc.admin_note ?? null,
    }));

    const startedAt = scans.length > 0 ? scans[0].scanned_at : null;
    const lastScanAt = scans.length > 0 ? scans[scans.length - 1].scanned_at : null;
    let totalElapsedMs: number | null = null;
    if (startedAt) {
      const startMs = new Date(startedAt).getTime();
      const endMs =
        isCompleted && lastScanAt ? new Date(lastScanAt).getTime() : Date.now();
      if (!Number.isNaN(startMs) && !Number.isNaN(endMs)) {
        totalElapsedMs = Math.max(0, endMs - startMs);
      }
    }

    const unlockedClues: UnlockedClue[] = ((clues || []) as UnlockedClue[]).filter(
      (c) => c.step_number >= 1 && c.step_number <= currentStep
    );

    const activeBeaconName =
      totalSteps > 0 && !isCompleted
        ? (beaconMap.get(beaconOrder[currentStep])?.name ?? null)
        : null;

    const payload: AdminTeamDetailResponse = {
      team: {
        id: team.id,
        name: team.name,
        current_step: currentStep,
        total_steps: totalSteps,
        created_at: team.created_at,
        is_completed: isCompleted,
        active_beacon_name: activeBeaconName,
        is_test: Boolean((team as { is_test?: boolean }).is_test),
      },
      stats: {
        started_at: startedAt,
        last_scan_at: lastScanAt,
        total_elapsed_ms: totalElapsedMs,
        scans_count: scans.length,
      },
      route,
      scans,
      unlockedClues,
      gameStatus,
      gpsPenaltyDefault,
    };

    return jsonWithEtag(req, payload, {
      fingerprintSource: isCompleted
        ? payload
        : { ...payload, stats: { ...payload.stats, total_elapsed_ms: null } },
    });
  } catch {
    return NextResponse.json(
      { error: "Impossible de charger le détail de l'équipe." },
      { status: 500 }
    );
  }
}

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  if (!isSameOriginRequest(req)) {
    return NextResponse.json({ error: 'Requête cross-origin refusée.' }, { status: 403 });
  }
  if (!isAdminAuthorized(req)) {
    return NextResponse.json({ error: 'Session admin requise.' }, { status: 401 });
  }

  const { id } = await context.params;
  const teamId = typeof id === 'string' ? id.trim() : '';
  if (!teamId || !UUID_REGEX.test(teamId)) {
    return NextResponse.json({ error: "ID d'équipe invalide." }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Corps JSON invalide.' }, { status: 400 });
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'Corps de requête invalide.' }, { status: 400 });
  }

  const payload = body as Record<string, unknown>;
  if (payload.action !== 'reset_password') {
    return NextResponse.json({ error: 'Action invalide.' }, { status: 400 });
  }
  if (typeof payload.newPassword !== 'string' || payload.newPassword.length < 4) {
    return NextResponse.json(
      { error: 'Le nouveau mot de passe doit contenir au moins 4 caractères.' },
      { status: 400 }
    );
  }

  try {
    const { data: team, error } = await getServiceSupabase()
      .from('teams')
      .update({ password: hashPassword(payload.newPassword) })
      .eq('id', teamId)
      .select('id')
      .maybeSingle();

    if (error) throw error;
    if (!team) {
      return NextResponse.json({ error: 'Équipe introuvable.' }, { status: 404 });
    }

    return NextResponse.json({ success: true });
  } catch (err) {
    console.error('PATCH /api/admin/teams/[id] error:', err);
    return NextResponse.json(
      { error: 'Erreur lors de la réinitialisation du mot de passe.' },
      { status: 500 }
    );
  }
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  if (!isSameOriginRequest(req)) {
    return NextResponse.json({ error: 'Requête cross-origin refusée.' }, { status: 403 });
  }
  if (!hasValidAdminSessionCookie(req)) {
    return NextResponse.json({ error: 'Session admin requise.' }, { status: 401 });
  }

  const { id } = await context.params;
  const teamId = typeof id === 'string' ? id.trim() : '';
  if (!teamId || !UUID_REGEX.test(teamId)) {
    return NextResponse.json({ error: "ID d'équipe invalide." }, { status: 400 });
  }

  try {
    const supabase = getServiceSupabase();

    const { data: rpcData, error: rpcErr } = await supabase.rpc('delete_team_cascade', {
      p_team_id: teamId,
    });

    if (rpcErr || !rpcData) {
      console.error('delete_team_cascade RPC error:', rpcErr);
      return NextResponse.json(
        { error: "Erreur lors de la suppression atomique de l'équipe." },
        { status: 500 }
      );
    }

    const result = rpcData as DeleteTeamRpcResult;
    if (result.status && result.status !== 200) {
      return NextResponse.json(
        { error: result.error || 'Suppression impossible.' },
        { status: result.status }
      );
    }
    return NextResponse.json({
      success: true,
      teamId: result.teamId ?? teamId,
      teamName: result.teamName ?? '',
      deletedScans: result.deletedScans ?? 0,
    });
  } catch (err) {
    console.error('DELETE /api/admin/teams/[id] error:', err);
    return NextResponse.json(
      { error: "Erreur lors de la suppression de l'équipe." },
      { status: 500 }
    );
  }
}
