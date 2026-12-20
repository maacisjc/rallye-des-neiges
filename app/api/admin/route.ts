import { NextResponse } from 'next/server';
import {
  ADMIN_COOKIE_NAME,
  checkLoginRateLimit,
  claimInitialAdminPassword,
  createAdminSessionToken,
  getAdminAuthStatus,
  getClientIp,
  getServiceSupabase,
  getSessionCookieOptions,
  hasValidAdminSessionCookie,
  isAdminAuthorized,
  isSameOriginRequest,
  resetLoginRateLimit,
  verifyAdminPassword,
} from '@/lib/server-supabase';
import type { AdminGpsAlert, AdminTeam, GameState, GameStatus } from '@/lib/types';

const VALID_GAME_STATUSES: GameStatus[] = ['waiting', 'running', 'finished'];

function deriveGameState(
  row: {
    status?: string | null;
    is_frozen?: boolean | null;
    is_final_unlocked?: boolean | null;
    updated_at?: string | null;
  } | null
): GameState {
  if (!row) {
    return { status: 'running', updated_at: null };
  }
  if (row.status && VALID_GAME_STATUSES.includes(row.status as GameStatus)) {
    return {
      status: row.status as GameStatus,
      updated_at: row.updated_at ?? null,
    };
  }
  if (row.is_final_unlocked) {
    return { status: 'finished', updated_at: row.updated_at ?? null };
  }
  if (row.is_frozen) {
    return { status: 'waiting', updated_at: row.updated_at ?? null };
  }
  return { status: 'running', updated_at: row.updated_at ?? null };
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function shuffleArray<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  if (searchParams.get('status') === '1') {
    return NextResponse.json(getAdminAuthStatus());
  }

  if (!isAdminAuthorized(req)) {
    return NextResponse.json(
      { error: 'Mot de passe admin invalide.', ...getAdminAuthStatus() },
      { status: 401 }
    );
  }

  try {
    const supabase = getServiceSupabase();

    const [
      { data: beacons, error: bErr },
      { data: clues, error: cErr },
      { data: teamsRaw, error: tErr },
      scansRes,
      alertScansRes,
      gameStateRes,
    ] = await Promise.all([
      supabase
        .from('beacons')
        .select('id, name, token, latitude, longitude, created_at')
        .order('created_at', { ascending: true }),
      supabase
        .from('clues')
        .select('id, step_number, content')
        .order('step_number', { ascending: true }),
      supabase
        .from('teams')
        .select('id, name, current_step, beacon_order, created_at')
        .order('name', { ascending: true }),
      supabase
        .from('scans')
        .select('team_id, beacon_id, step_number, scanned_at, validated_by_admin')
        .order('scanned_at', { ascending: true }),
      supabase
        .from('scans')
        .select(
          'id, team_id, beacon_id, step_number, scanned_at, distance_meters, scan_accuracy, gps_alert_reason'
        )
        .eq('gps_alert', true)
        .order('scanned_at', { ascending: false }),
      supabase.from('game_state').select('*').eq('id', 1).maybeSingle(),
    ]);

    if (bErr) throw bErr;
    if (cErr) throw cErr;
    if (tErr) throw tErr;
    if (
      alertScansRes.error &&
      alertScansRes.error.code !== '42703' &&
      alertScansRes.error.code !== 'PGRST204'
    ) {
      throw alertScansRes.error;
    }

    const teamNameMap = new Map<string, string>(
      (teamsRaw || []).map((t) => [t.id as string, t.name as string])
    );
    const beaconNameMap = new Map<string, string>(
      (beacons || []).map((b) => [b.id as string, b.name as string])
    );

    const gpsAlerts: AdminGpsAlert[] = (alertScansRes.data || []).map((s) => ({
      id: s.id as string,
      team_id: s.team_id as string,
      team_name: teamNameMap.get(s.team_id as string) || 'Équipe',
      beacon_id: (s.beacon_id as string | null) ?? null,
      beacon_name: s.beacon_id
        ? beaconNameMap.get(s.beacon_id as string) || 'Balise'
        : 'Balise',
      step_number: (s.step_number as number | null) ?? null,
      scanned_at: s.scanned_at as string,
      distance_meters: (s.distance_meters as number | null) ?? null,
      scan_accuracy: (s.scan_accuracy as number | null) ?? null,
      gps_alert_reason: (s.gps_alert_reason as string | null) ?? null,
    }));

    let scans: Array<{
      team_id: string;
      beacon_id: string | null;
      step_number: number | null;
      scanned_at: string;
      validated_by_admin?: boolean | null;
    }> = [];

    if (scansRes.error) {
      if (scansRes.error.code === '42703' || scansRes.error.code === 'PGRST204') {
        const { data: basicScans, error: basicErr } = await supabase
          .from('scans')
          .select('team_id, beacon_id, step_number, scanned_at')
          .order('scanned_at', { ascending: true });
        if (basicErr) throw basicErr;
        scans = basicScans || [];
      } else {
        throw scansRes.error;
      }
    } else {
      scans = scansRes.data || [];
    }

    const teamScanStats = new Map<
      string,
      {
        started_at: string;
        last_scan_at: string;
        last_beacon_name: string | null;
        last_beacon_validated_by_admin: boolean;
        scans_count: number;
      }
    >();

    for (const sc of scans) {
      const prev = teamScanStats.get(sc.team_id);
      const beaconName = sc.beacon_id ? (beaconNameMap.get(sc.beacon_id) ?? 'Balise supprimée') : null;
      if (!prev) {
        teamScanStats.set(sc.team_id, {
          started_at: sc.scanned_at,
          last_scan_at: sc.scanned_at,
          last_beacon_name: beaconName,
          last_beacon_validated_by_admin: Boolean(sc.validated_by_admin),
          scans_count: 1,
        });
      } else {
        prev.scans_count += 1;
        if (new Date(sc.scanned_at).getTime() >= new Date(prev.last_scan_at).getTime()) {
          prev.last_scan_at = sc.scanned_at;
          prev.last_beacon_name = beaconName;
          prev.last_beacon_validated_by_admin = Boolean(sc.validated_by_admin);
        }
      }
    }

    const enrichedTeams: AdminTeam[] = (teamsRaw || []).map((t) => {
      const st = teamScanStats.get(t.id as string);
      return {
        id: t.id as string,
        name: t.name as string,
        current_step: Number(t.current_step || 0),
        beacon_order: Array.isArray(t.beacon_order) ? (t.beacon_order as string[]) : [],
        created_at: t.created_at as string,
        started_at: st?.started_at ?? null,
        last_scan_at: st?.last_scan_at ?? null,
        last_beacon_name: st?.last_beacon_name ?? null,
        last_beacon_validated_by_admin: st?.last_beacon_validated_by_admin ?? false,
        scans_count: st?.scans_count ?? 0,
      };
    });

    // Tri automatique : les plus avancées en haut ; en cas d'égalité, l'équipe ayant validé sa dernière étape le plus tôt passe devant.
    enrichedTeams.sort((a, b) => {
      if (b.current_step !== a.current_step) {
        return b.current_step - a.current_step;
      }
      const aTime = a.last_scan_at ? new Date(a.last_scan_at).getTime() : Number.POSITIVE_INFINITY;
      const bTime = b.last_scan_at ? new Date(b.last_scan_at).getTime() : Number.POSITIVE_INFINITY;
      if (aTime !== bTime) {
        return aTime - bTime;
      }
      return a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' });
    });

    const gameState = gameStateRes.error
      ? { status: 'running' as GameStatus, updated_at: null }
      : deriveGameState(
          (gameStateRes.data as {
            status?: string | null;
            is_frozen?: boolean | null;
            is_final_unlocked?: boolean | null;
            updated_at?: string | null;
          } | null) ?? null
        );

    return NextResponse.json({
      beacons: beacons || [],
      clues: clues || [],
      teams: enrichedTeams,
      gpsAlerts,
      gameState,
    });
  } catch {
    return NextResponse.json(
      { error: 'Erreur lors du chargement des données admin (vérifie le schéma Supabase).' },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  if (!isSameOriginRequest(req)) {
    return NextResponse.json({ error: 'Requête cross-origin refusée.' }, { status: 403 });
  }

  try {
    const body = await req.json();

    // Configuration initiale si ADMIN_PASSWORD n'est pas encore défini dans l'environnement
    if (body.action === 'setup') {
      const ip = getClientIp(req);
      const limit = checkLoginRateLimit(`admin:${ip}`, 8, 5 * 60 * 1000);
      if (!limit.allowed) {
        return NextResponse.json(
          { error: 'Trop de tentatives. Réessaie dans quelques minutes.' },
          { status: 429, headers: { 'Retry-After': String(limit.retryAfterSec) } }
        );
      }

      const password = typeof body.password === 'string' ? body.password.trim() : '';
      if (password.length < 6) {
        return NextResponse.json(
          { error: 'Le mot de passe admin doit contenir au moins 6 caractères.' },
          { status: 400 }
        );
      }

      if (!claimInitialAdminPassword(password)) {
        return NextResponse.json(
          { error: 'Le mot de passe admin est déjà configuré.' },
          { status: 409 }
        );
      }

      resetLoginRateLimit(`admin:${ip}`);
      const res = NextResponse.json({ ok: true });
      res.cookies.set(
        ADMIN_COOKIE_NAME,
        createAdminSessionToken(),
        getSessionCookieOptions(req, 60 * 60 * 24)
      );
      return res;
    }

    // Connexion Admin : vérifie le mot de passe côté serveur et pose un cookie HttpOnly signé
    if (body.action === 'login') {
      const ip = getClientIp(req);
      const limit = checkLoginRateLimit(`admin:${ip}`, 8, 5 * 60 * 1000);
      if (!limit.allowed) {
        return NextResponse.json(
          { error: 'Trop de tentatives admin. Réessaie dans quelques minutes.' },
          { status: 429, headers: { 'Retry-After': String(limit.retryAfterSec) } }
        );
      }

      const authStatus = getAdminAuthStatus();
      if (authStatus.needsSetup) {
        return NextResponse.json(
          { error: 'Mot de passe admin non configuré.', needsSetup: true },
          { status: 401 }
        );
      }

      const password = typeof body.password === 'string' ? body.password : '';
      if (!verifyAdminPassword(password)) {
        return NextResponse.json({ error: 'Mot de passe admin incorrect.' }, { status: 401 });
      }

      resetLoginRateLimit(`admin:${ip}`);
      const res = NextResponse.json({ ok: true });
      res.cookies.set(
        ADMIN_COOKIE_NAME,
        createAdminSessionToken(),
        getSessionCookieOptions(req, 60 * 60 * 24)
      );
      return res;
    }

    if (body.action === 'logout') {
      const res = NextResponse.json({ ok: true });
      res.cookies.delete(ADMIN_COOKIE_NAME);
      return res;
    }

    if (!isAdminAuthorized(req)) {
      return NextResponse.json({ error: 'Session admin requise.' }, { status: 401 });
    }

    const supabase = getServiceSupabase();

    if (body.action === 'create_beacon') {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name) {
        return NextResponse.json({ error: 'Le nom de la balise est requis.' }, { status: 400 });
      }

      const lat =
        body.latitude !== undefined && body.latitude !== null && body.latitude !== ''
          ? Number(body.latitude)
          : null;
      const lng =
        body.longitude !== undefined && body.longitude !== null && body.longitude !== ''
          ? Number(body.longitude)
          : null;

      if ((lat !== null && Number.isNaN(lat)) || (lng !== null && Number.isNaN(lng))) {
        return NextResponse.json({ error: 'Coordonnées GPS invalides.' }, { status: 400 });
      }

      const { data: beacon, error } = await supabase
        .from('beacons')
        .insert({ name, latitude: lat, longitude: lng })
        .select('id, name, token, latitude, longitude, created_at')
        .single();

      if (error) throw error;
      return NextResponse.json({ beacon }, { status: 201 });
    }

    if (body.action === 'create_clue') {
      const content = typeof body.content === 'string' ? body.content.trim() : '';
      if (!content) {
        return NextResponse.json({ error: "Le texte de l'indice est requis." }, { status: 400 });
      }

      const { data: existingClues, error: listErr } = await supabase
        .from('clues')
        .select('step_number')
        .order('step_number', { ascending: false })
        .limit(1);

      if (listErr) throw listErr;
      const nextStep = existingClues && existingClues.length > 0 ? existingClues[0].step_number + 1 : 1;

      const { data: clue, error } = await supabase
        .from('clues')
        .insert({ step_number: nextStep, content })
        .select('id, step_number, content')
        .single();

      if (error) throw error;
      return NextResponse.json({ clue }, { status: 201 });
    }

    if (body.action === 'generate_routes') {
      const [{ data: beacons, error: bErr }, { data: teams, error: tErr }] = await Promise.all([
        supabase.from('beacons').select('id'),
        supabase.from('teams').select('id'),
      ]);

      if (bErr) throw bErr;
      if (tErr) throw tErr;

      const beaconIds = (beacons || []).map((b) => b.id as string);
      const teamIds = (teams || []).map((t) => t.id as string);

      if (beaconIds.length === 0) {
        return NextResponse.json(
          { error: 'Ajoute au moins une balise avant de générer les parcours.' },
          { status: 400 }
        );
      }
      if (teamIds.length === 0) {
        return NextResponse.json(
          { error: 'Aucune équipe inscrite pour le moment.' },
          { status: 400 }
        );
      }

      const startPool: string[] = [];
      while (startPool.length < teamIds.length) {
        startPool.push(...shuffleArray(beaconIds));
      }

      const shuffledTeams = shuffleArray(teamIds);
      const updates = shuffledTeams.map((teamId, idx) => {
        const startBeacon = startPool[idx];
        const remaining = shuffleArray(beaconIds.filter((id) => id !== startBeacon));
        return {
          teamId,
          beaconOrder: [startBeacon, ...remaining],
        };
      });

      const { error: rpcErr } = await supabase.rpc('assign_team_routes', { p_routes: updates });
      if (rpcErr) {
        if (rpcErr.code !== 'PGRST202' && rpcErr.code !== '42883' && rpcErr.code !== '21000') {
          throw rpcErr;
        }
        // Fallback si la RPC n'est pas encore déployée ou bloquée par safeupdate
        await supabase.from('scans').delete().in('team_id', teamIds);
        for (const item of updates) {
          const { error: updErr } = await supabase
            .from('teams')
            .update({ beacon_order: item.beaconOrder, current_step: 0 })
            .eq('id', item.teamId);
          if (updErr) throw updErr;
        }
      }

      return NextResponse.json({
        success: true,
        teamsCount: teamIds.length,
        beaconsCount: beaconIds.length,
      });
    }

    if (body.action === 'assign_single_team_route') {
      const teamId = typeof body.teamId === 'string' ? body.teamId.trim() : '';
      if (!teamId || !UUID_REGEX.test(teamId)) {
        return NextResponse.json({ error: "ID d'équipe invalide." }, { status: 400 });
      }

      const [
        { data: targetTeam, error: targetErr },
        { data: beacons, error: bErr },
        { data: allTeams, error: allTeamsErr },
      ] = await Promise.all([
        supabase
          .from('teams')
          .select('id, name, beacon_order')
          .eq('id', teamId)
          .maybeSingle(),
        supabase.from('beacons').select('id'),
        supabase.from('teams').select('id, beacon_order'),
      ]);

      if (targetErr) throw targetErr;
      if (bErr) throw bErr;
      if (allTeamsErr) throw allTeamsErr;

      if (!targetTeam) {
        return NextResponse.json({ error: 'Équipe introuvable.' }, { status: 404 });
      }

      const existingOrder = Array.isArray(targetTeam.beacon_order)
        ? (targetTeam.beacon_order as string[])
        : [];
      if (existingOrder.length > 0) {
        return NextResponse.json(
          { error: 'Cette équipe possède déjà un parcours.' },
          { status: 409 }
        );
      }

      const beaconIds = (beacons || []).map((b) => b.id as string);
      if (beaconIds.length === 0) {
        return NextResponse.json(
          { error: 'Ajoute au moins une balise avant de générer un parcours.' },
          { status: 400 }
        );
      }

      const startCounts = new Map<string, number>(beaconIds.map((id) => [id, 0]));
      for (const t of allTeams || []) {
        const ord = Array.isArray(t.beacon_order) ? (t.beacon_order as string[]) : [];
        if (ord.length > 0 && startCounts.has(ord[0])) {
          startCounts.set(ord[0], (startCounts.get(ord[0]) ?? 0) + 1);
        }
      }

      const minCount = Math.min(...startCounts.values());
      const leastUsedStarts = beaconIds.filter((id) => (startCounts.get(id) ?? 0) === minCount);
      const startBeacon = shuffleArray(leastUsedStarts)[0];
      const remaining = shuffleArray(beaconIds.filter((id) => id !== startBeacon));
      const beaconOrder = [startBeacon, ...remaining];

      const { error: updErr } = await supabase
        .from('teams')
        .update({ beacon_order: beaconOrder, current_step: 0 })
        .eq('id', targetTeam.id);

      if (updErr) throw updErr;

      return NextResponse.json({
        success: true,
        teamId: targetTeam.id,
        teamName: targetTeam.name,
        beaconsCount: beaconOrder.length,
      });
    }

    if (body.action === 'force_advance_step') {
      const teamId = typeof body.teamId === 'string' ? body.teamId.trim() : '';
      const note =
        typeof body.note === 'string' && body.note.trim()
          ? body.note.trim()
          : 'Validation manuelle admin';

      if (!teamId || !UUID_REGEX.test(teamId)) {
        return NextResponse.json({ error: "ID d'équipe invalide." }, { status: 400 });
      }

      const { data: rpcData, error: rpcErr } = await supabase.rpc('force_advance_step', {
        p_team_id: teamId,
        p_admin_note: note,
      });

      if (!rpcErr && rpcData) {
        const result = rpcData as {
          status?: number;
          error?: string;
          teamId?: string;
          teamName?: string;
          stepNumber?: number;
          totalSteps?: number;
          beaconName?: string;
          clue?: string | null;
          isCompleted?: boolean;
        };
        if (result.status && result.status !== 200) {
          return NextResponse.json(
            { error: result.error || 'Validation manuelle refusée.' },
            { status: result.status }
          );
        }
        return NextResponse.json({
          success: true,
          teamId: result.teamId,
          teamName: result.teamName,
          stepNumber: result.stepNumber,
          totalSteps: result.totalSteps,
          beaconName: result.beaconName,
          clue: result.clue ?? null,
          isCompleted: Boolean(result.isCompleted),
        });
      }

      // Fallback si la RPC force_advance_step n'est pas encore déployée
      if (rpcErr && rpcErr.code !== 'PGRST202' && rpcErr.code !== '42883') {
        throw rpcErr;
      }

      const { data: team, error: teamErr } = await supabase
        .from('teams')
        .select('id, name, current_step, beacon_order')
        .eq('id', teamId)
        .maybeSingle();

      if (teamErr) throw teamErr;
      if (!team) {
        return NextResponse.json({ error: 'Équipe introuvable.' }, { status: 404 });
      }

      const beaconOrder = Array.isArray(team.beacon_order)
        ? (team.beacon_order as string[])
        : [];
      const currentStep = Number(team.current_step || 0);

      if (beaconOrder.length === 0) {
        return NextResponse.json(
          { error: 'Aucun parcours attribué à cette équipe.' },
          { status: 400 }
        );
      }

      if (currentStep >= beaconOrder.length) {
        return NextResponse.json(
          { error: 'Parcours déjà terminé pour cette équipe.' },
          { status: 409 }
        );
      }

      const expectedBeaconId = beaconOrder[currentStep];
      const nextStep = currentStep + 1;

      const { data: updatedTeam, error: updErr } = await supabase
        .from('teams')
        .update({ current_step: nextStep })
        .eq('id', team.id)
        .eq('current_step', currentStep)
        .select('id')
        .maybeSingle();

      if (updErr) throw updErr;
      if (!updatedTeam) {
        return NextResponse.json(
          { error: 'Conflit concurrent détecté, réessaie.' },
          { status: 409 }
        );
      }

      const { error: scanErr } = await supabase.from('scans').insert({
        team_id: team.id,
        beacon_id: expectedBeaconId,
        step_number: nextStep,
        scanned_at: new Date().toISOString(),
        validated_by_admin: true,
        admin_note: note,
      });

      if (scanErr && (scanErr.code === '42703' || scanErr.code === 'PGRST204')) {
        await supabase.from('scans').insert({
          team_id: team.id,
          beacon_id: expectedBeaconId,
          step_number: nextStep,
          scanned_at: new Date().toISOString(),
        });
      } else if (scanErr && scanErr.code !== '23505') {
        throw scanErr;
      }

      const [{ data: beaconRow }, { data: clueRow }] = await Promise.all([
        supabase.from('beacons').select('name').eq('id', expectedBeaconId).maybeSingle(),
        supabase.from('clues').select('content').eq('step_number', nextStep).maybeSingle(),
      ]);

      return NextResponse.json({
        success: true,
        teamId: team.id,
        teamName: team.name,
        stepNumber: nextStep,
        totalSteps: beaconOrder.length,
        beaconName: beaconRow?.name || 'Balise',
        clue: clueRow?.content ?? null,
        isCompleted: nextStep >= beaconOrder.length,
      });
    }

    if (body.action === 'reset_team') {
      if (!hasValidAdminSessionCookie(req)) {
        return NextResponse.json({ error: 'Cookie de session admin requis.' }, { status: 401 });
      }
      const teamId = typeof body.teamId === 'string' ? body.teamId.trim() : '';
      if (!teamId || !UUID_REGEX.test(teamId)) {
        return NextResponse.json({ error: "ID d'équipe invalide." }, { status: 400 });
      }

      const { data: rpcData, error: rpcErr } = await supabase.rpc('reset_team_progress', {
        p_team_id: teamId,
      });

      if (!rpcErr && rpcData) {
        const result = rpcData as {
          status?: number;
          error?: string;
          teamId?: string;
          teamName?: string;
          deletedScans?: number;
        };
        if (result.status && result.status !== 200) {
          return NextResponse.json(
            { error: result.error || 'Réinitialisation refusée.' },
            { status: result.status }
          );
        }
        return NextResponse.json({
          success: true,
          teamId: result.teamId ?? teamId,
          teamName: result.teamName ?? '',
          deletedScans: result.deletedScans ?? 0,
        });
      }

      if (rpcErr && rpcErr.code !== 'PGRST202' && rpcErr.code !== '42883') {
        throw rpcErr;
      }

      const { data: existingTeam, error: findErr } = await supabase
        .from('teams')
        .select('id, name')
        .eq('id', teamId)
        .maybeSingle();

      if (findErr) throw findErr;
      if (!existingTeam) {
        return NextResponse.json({ error: 'Équipe introuvable.' }, { status: 404 });
      }

      const { count: scansCount } = await supabase
        .from('scans')
        .select('id', { count: 'exact', head: true })
        .eq('team_id', teamId);

      const { error: delErr } = await supabase.from('scans').delete().eq('team_id', teamId);
      if (delErr) throw delErr;

      const { error: updErr } = await supabase
        .from('teams')
        .update({ current_step: 0 })
        .eq('id', teamId);
      if (updErr) throw updErr;

      return NextResponse.json({
        success: true,
        teamId: existingTeam.id,
        teamName: existingTeam.name,
        deletedScans: scansCount ?? 0,
      });
    }

    if (body.action === 'reset_game') {
      if (!hasValidAdminSessionCookie(req)) {
        return NextResponse.json({ error: 'Cookie de session admin requis.' }, { status: 401 });
      }

      const { data: rpcData, error: rpcErr } = await supabase.rpc('reset_all_teams_progress');

      if (!rpcErr && rpcData) {
        const result = rpcData as {
          status?: number;
          error?: string;
          resetTeams?: number;
          deletedScans?: number;
          gameStatus?: GameStatus;
        };
        if (result.status && result.status !== 200) {
          return NextResponse.json(
            { error: result.error || 'Réinitialisation globale refusée.' },
            { status: result.status }
          );
        }
        return NextResponse.json({
          success: true,
          resetTeams: result.resetTeams ?? 0,
          deletedScans: result.deletedScans ?? 0,
          gameState: { status: result.gameStatus ?? 'waiting', updated_at: new Date().toISOString() },
        });
      }

      if (rpcErr && rpcErr.code !== 'PGRST202' && rpcErr.code !== '42883' && rpcErr.code !== '21000') {
        throw rpcErr;
      }

      const { data: allTeams, error: listErr } = await supabase.from('teams').select('id');
      if (listErr) throw listErr;
      const teamIds = (allTeams || []).map((t) => t.id as string);

      let deletedScans = 0;
      if (teamIds.length > 0) {
        const { count } = await supabase
          .from('scans')
          .select('id', { count: 'exact', head: true })
          .in('team_id', teamIds);
        deletedScans = count ?? 0;

        const { error: delErr } = await supabase.from('scans').delete().in('team_id', teamIds);
        if (delErr) throw delErr;

        const { error: updErr } = await supabase
          .from('teams')
          .update({ current_step: 0 })
          .in('id', teamIds);
        if (updErr) throw updErr;
      }

      const nowIso = new Date().toISOString();
      const { error: gsErr } = await supabase
        .from('game_state')
        .upsert(
          {
            id: 1,
            status: 'waiting',
            is_frozen: true,
            is_final_unlocked: false,
            updated_at: nowIso,
          },
          { onConflict: 'id' }
        );
      if (gsErr && (gsErr.code === '42703' || gsErr.code === 'PGRST204')) {
        await supabase
          .from('game_state')
          .upsert(
            { id: 1, is_frozen: true, is_final_unlocked: false, updated_at: nowIso },
            { onConflict: 'id' }
          );
      }

      return NextResponse.json({
        success: true,
        resetTeams: teamIds.length,
        deletedScans,
        gameState: { status: 'waiting', updated_at: nowIso },
      });
    }

    if (body.action === 'set_game_status') {
      if (!hasValidAdminSessionCookie(req)) {
        return NextResponse.json({ error: 'Cookie de session admin requis.' }, { status: 401 });
      }
      const nextStatus = typeof body.status === 'string' ? body.status.trim() : '';
      if (!VALID_GAME_STATUSES.includes(nextStatus as GameStatus)) {
        return NextResponse.json({ error: 'État de partie invalide.' }, { status: 400 });
      }

      const { data: rpcData, error: rpcErr } = await supabase.rpc('set_game_status', {
        p_status: nextStatus,
      });

      if (!rpcErr && rpcData) {
        const result = rpcData as {
          status?: number;
          error?: string;
          gameState?: GameState;
        };
        if (result.status && result.status !== 200) {
          return NextResponse.json(
            { error: result.error || "Impossible de modifier l'état de la partie." },
            { status: result.status }
          );
        }
        return NextResponse.json({
          success: true,
          gameState: result.gameState ?? { status: nextStatus, updated_at: new Date().toISOString() },
        });
      }

      if (rpcErr && rpcErr.code !== 'PGRST202' && rpcErr.code !== '42883') {
        throw rpcErr;
      }

      const nowIso = new Date().toISOString();
      const isFrozen = nextStatus === 'waiting' || nextStatus === 'finished';
      const isFinalUnlocked = nextStatus === 'finished';

      const { error: gsErr } = await supabase
        .from('game_state')
        .upsert(
          {
            id: 1,
            status: nextStatus,
            is_frozen: isFrozen,
            is_final_unlocked: isFinalUnlocked,
            updated_at: nowIso,
          },
          { onConflict: 'id' }
        );

      if (gsErr) {
        if (gsErr.code === '42703' || gsErr.code === 'PGRST204') {
          const { error: legacyErr } = await supabase
            .from('game_state')
            .upsert(
              {
                id: 1,
                is_frozen: isFrozen,
                is_final_unlocked: isFinalUnlocked,
                updated_at: nowIso,
              },
              { onConflict: 'id' }
            );
          if (legacyErr) throw legacyErr;
        } else {
          throw gsErr;
        }
      }

      return NextResponse.json({
        success: true,
        gameState: { status: nextStatus as GameStatus, updated_at: nowIso },
      });
    }

    return NextResponse.json({ error: 'Action non reconnue.' }, { status: 400 });
  } catch {
    return NextResponse.json({ error: 'Erreur serveur admin.' }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  if (!isSameOriginRequest(req)) {
    return NextResponse.json({ error: 'Requête cross-origin refusée.' }, { status: 403 });
  }
  if (!isAdminAuthorized(req)) {
    return NextResponse.json({ error: 'Session admin requise.' }, { status: 401 });
  }

  try {
    const body = await req.json();
    const supabase = getServiceSupabase();

    if (body.action === 'update_beacon') {
      const { id } = body;
      if (!id) {
        return NextResponse.json({ error: 'ID de balise manquant.' }, { status: 400 });
      }

      const updates: Record<string, unknown> = {};
      if (typeof body.name === 'string' && body.name.trim()) {
        updates.name = body.name.trim();
      }
      if ('latitude' in body) {
        updates.latitude =
          body.latitude === null || body.latitude === '' ? null : Number(body.latitude);
      }
      if ('longitude' in body) {
        updates.longitude =
          body.longitude === null || body.longitude === '' ? null : Number(body.longitude);
      }

      const { data: beacon, error } = await supabase
        .from('beacons')
        .update(updates)
        .eq('id', id)
        .select('id, name, token, latitude, longitude, created_at')
        .single();

      if (error) throw error;
      return NextResponse.json({ beacon });
    }

    if (body.action === 'update_clue') {
      const { id, content } = body;
      if (!id || typeof content !== 'string' || !content.trim()) {
        return NextResponse.json({ error: "Texte d'indice invalide." }, { status: 400 });
      }

      const { data: clue, error } = await supabase
        .from('clues')
        .update({ content: content.trim() })
        .eq('id', id)
        .select('id, step_number, content')
        .single();

      if (error) throw error;
      return NextResponse.json({ clue });
    }

    if (body.action === 'reorder_clue') {
      const { id, direction } = body;
      if (!id || (direction !== 'up' && direction !== 'down')) {
        return NextResponse.json({ error: 'Paramètres de réordonnancement invalides.' }, { status: 400 });
      }

      const { data: clues, error: listErr } = await supabase
        .from('clues')
        .select('id, step_number, content')
        .order('step_number', { ascending: true });

      if (listErr) throw listErr;
      const list = clues || [];
      const idx = list.findIndex((c) => c.id === id);
      const swapIdx = direction === 'up' ? idx - 1 : idx + 1;

      if (idx === -1 || swapIdx < 0 || swapIdx >= list.length) {
        return NextResponse.json({ error: 'Déplacement impossible.' }, { status: 400 });
      }

      const current = list[idx];
      const neighbor = list[swapIdx];

      const { error: rpcErr } = await supabase.rpc('swap_clue_steps', {
        p_clue_a: current.id,
        p_clue_b: neighbor.id,
      });

      if (rpcErr) {
        if (rpcErr.code !== 'PGRST202' && rpcErr.code !== '42883') throw rpcErr;
        const tempStep = 999999;
        await supabase.from('clues').update({ step_number: tempStep }).eq('id', current.id);
        await supabase.from('clues').update({ step_number: current.step_number }).eq('id', neighbor.id);
        await supabase.from('clues').update({ step_number: neighbor.step_number }).eq('id', current.id);
      }

      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: 'Action PATCH non reconnue.' }, { status: 400 });
  } catch {
    return NextResponse.json({ error: 'Erreur lors de la mise à jour.' }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  if (!isSameOriginRequest(req)) {
    return NextResponse.json({ error: 'Requête cross-origin refusée.' }, { status: 403 });
  }
  if (!isAdminAuthorized(req)) {
    return NextResponse.json({ error: 'Session admin requise.' }, { status: 401 });
  }

  try {
    const { searchParams } = new URL(req.url);
    const type = searchParams.get('type');
    const id = searchParams.get('id');

    if (!type || !id) {
      return NextResponse.json({ error: 'Paramètres manquants.' }, { status: 400 });
    }

    const supabase = getServiceSupabase();

    if (type === 'beacon') {
      if (!UUID_REGEX.test(id)) {
        return NextResponse.json({ error: 'ID de balise invalide.' }, { status: 400 });
      }

      const { data: rpcData, error: rpcErr } = await supabase.rpc('delete_beacon_cleanly', {
        p_beacon_id: id,
      });

      if (!rpcErr && rpcData) {
        const result = rpcData as { status?: number; error?: string };
        if (result.status && result.status !== 200) {
          return NextResponse.json(
            { error: result.error || 'Suppression impossible.' },
            { status: result.status }
          );
        }
        return NextResponse.json({ success: true });
      }

      if (rpcErr && rpcErr.code !== 'PGRST202' && rpcErr.code !== '42883') {
        throw rpcErr;
      }

      // Fallback si la RPC delete_beacon_cleanly n'est pas encore déployée
      const { data: teams } = await supabase
        .from('teams')
        .select('id, current_step, beacon_order');

      const { error } = await supabase.from('beacons').delete().eq('id', id);
      if (error) throw error;

      for (const t of teams || []) {
        const order = (t.beacon_order as string[]) || [];
        const removedIndex = order.indexOf(id);
        if (removedIndex !== -1) {
          const removedPos = removedIndex + 1;
          const oldStep = Number(t.current_step || 0);
          const nextOrder = order.filter((bid) => bid !== id);
          const nextStep =
            removedPos <= oldStep
              ? Math.max(0, oldStep - 1)
              : Math.min(Math.max(oldStep, 0), nextOrder.length);

          if (removedPos <= oldStep) {
            const { data: teamScans } = await supabase
              .from('scans')
              .select('id, step_number')
              .eq('team_id', t.id)
              .order('step_number', { ascending: true });

            for (const s of teamScans || []) {
              const sStep = Number(s.step_number || 0);
              if (sStep === removedPos) {
                await supabase.from('scans').delete().eq('id', s.id);
              } else if (sStep > removedPos) {
                await supabase
                  .from('scans')
                  .update({ step_number: sStep - 1 })
                  .eq('id', s.id);
              }
            }
          }

          await supabase
            .from('teams')
            .update({ beacon_order: nextOrder, current_step: nextStep })
            .eq('id', t.id);
        }
      }

      return NextResponse.json({ success: true });
    }

    if (type === 'clue') {
      const { error } = await supabase.from('clues').delete().eq('id', id);
      if (error) throw error;

      const { data: remaining } = await supabase
        .from('clues')
        .select('id, step_number')
        .order('step_number', { ascending: true });

      const list = remaining || [];
      for (let i = 0; i < list.length; i++) {
        if (list[i].step_number !== i + 1) {
          await supabase
            .from('clues')
            .update({ step_number: i + 1 })
            .eq('id', list[i].id);
        }
      }

      return NextResponse.json({ success: true });
    }

    if (type === 'team') {
      if (!hasValidAdminSessionCookie(req)) {
        return NextResponse.json({ error: 'Cookie de session admin requis.' }, { status: 401 });
      }
      if (!UUID_REGEX.test(id)) {
        return NextResponse.json({ error: "ID d'équipe invalide." }, { status: 400 });
      }

      const { data: rpcData, error: rpcErr } = await supabase.rpc('delete_team_cascade', {
        p_team_id: id,
      });

      if (!rpcErr && rpcData) {
        const result = rpcData as {
          status?: number;
          error?: string;
          teamId?: string;
          teamName?: string;
          deletedScans?: number;
        };
        if (result.status && result.status !== 200) {
          return NextResponse.json(
            { error: result.error || 'Suppression refusée.' },
            { status: result.status }
          );
        }
        return NextResponse.json({
          success: true,
          teamId: result.teamId ?? id,
          teamName: result.teamName ?? '',
          deletedScans: result.deletedScans ?? 0,
        });
      }

      if (rpcErr && rpcErr.code !== 'PGRST202' && rpcErr.code !== '42883') {
        throw rpcErr;
      }

      const { data: existing, error: findErr } = await supabase
        .from('teams')
        .select('id, name')
        .eq('id', id)
        .maybeSingle();
      if (findErr) throw findErr;
      if (!existing) {
        return NextResponse.json({ error: 'Équipe introuvable.' }, { status: 404 });
      }

      const { count: scansCount } = await supabase
        .from('scans')
        .select('id', { count: 'exact', head: true })
        .eq('team_id', id);

      const { error: delScansErr } = await supabase.from('scans').delete().eq('team_id', id);
      if (delScansErr) throw delScansErr;

      const { error } = await supabase.from('teams').delete().eq('id', id);
      if (error) throw error;
      return NextResponse.json({
        success: true,
        teamId: existing.id,
        teamName: existing.name,
        deletedScans: scansCount ?? 0,
      });
    }

    return NextResponse.json({ error: 'Type non supporté.' }, { status: 400 });
  } catch {
    return NextResponse.json({ error: 'Erreur lors de la suppression.' }, { status: 500 });
  }
}
