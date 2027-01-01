import { NextResponse } from 'next/server';
import { jsonWithEtag } from '@/lib/http-cache';
import {
  ADMIN_COOKIE_NAME,
  checkAdminPassword,
  checkLoginRateLimit,
  claimInitialAdminPassword,
  createAdminSessionToken,
  getAdminAuthStatus,
  getClientIp,
  getServiceSupabase,
  getSessionCookieOptions,
  hasValidAdminSessionCookie,
  isAdminAuthorized,
  isAdminPasswordMissingInProduction,
  isSameOriginRequest,
  resetLoginRateLimit,
} from '@/lib/server-supabase';
import {
  buildAvailableFlows,
  pickLeastUsedFlow,
  sortCourseBeacons,
  type LoopBeaconInput,
} from '@/lib/routes';
import type {
  AdminBeacon,
  AdminClue,
  AdminGpsAlert,
  AdminTeam,
  ClueCategory,
  GamePhase,
  GameSettings,
  GameState,
  GameStatus,
} from '@/lib/types';

const VALID_GAME_STATUSES: GameStatus[] = ['waiting', 'running', 'finished'];
const VALID_GAME_PHASES: GamePhase[] = ['preparation', 'lobby', 'running', 'finished'];
const VALID_CLUE_CATEGORIES: ClueCategory[] = ['detail', 'zone'];

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizePhase(
  raw: string | null | undefined,
  isStarted: boolean,
  registrationsOpen: boolean,
  fallbackStatus: GameStatus
): GamePhase {
  if (raw && VALID_GAME_PHASES.includes(raw as GamePhase)) {
    return raw as GamePhase;
  }
  if (fallbackStatus === 'finished') return 'finished';
  if (isStarted) return 'running';
  return registrationsOpen ? 'lobby' : 'preparation';
}

function normalizeGameSettings(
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
  } | null,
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

function deriveGameState(
  row: {
    status?: string | null;
    is_frozen?: boolean | null;
    is_final_unlocked?: boolean | null;
    started_at?: string | null;
    updated_at?: string | null;
  } | null
): GameState {
  if (!row) {
    return { status: 'waiting', started_at: null, updated_at: null };
  }
  if (row.status && VALID_GAME_STATUSES.includes(row.status as GameStatus)) {
    return {
      status: row.status as GameStatus,
      started_at: row.started_at ?? null,
      updated_at: row.updated_at ?? null,
    };
  }
  if (row.is_final_unlocked) {
    return { status: 'finished', started_at: row.started_at ?? null, updated_at: row.updated_at ?? null };
  }
  if (row.is_frozen) {
    return { status: 'waiting', started_at: row.started_at ?? null, updated_at: row.updated_at ?? null };
  }
  return { status: 'running', started_at: row.started_at ?? null, updated_at: row.updated_at ?? null };
}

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
      beaconsRes,
      cluesRes,
      teamsRes,
      scansRes,
      gameStateRes,
      gameSettingsRes,
    ] = await Promise.all([
      supabase
        .from('beacons')
        .select('id, name, token, latitude, longitude, altitude, loop_order, is_start_point, is_arrival, created_at')
        .order('created_at', { ascending: true }),
      supabase
        .from('clues')
        .select('id, step_number, content, category')
        .order('step_number', { ascending: true }),
      supabase
        .from('teams')
        .select('id, name, current_step, beacon_order, is_test, finished_at, created_at')
        .order('name', { ascending: true }),
      supabase
        .from('scans')
        .select(
          'id, team_id, beacon_id, step_number, is_arrival_scan, scanned_at, validated_by_admin, distance_meters, scan_accuracy, gps_alert, gps_alert_reason, gps_alert_confirmed, penalty_minutes'
        )
        .order('scanned_at', { ascending: true }),
      supabase.from('game_state').select('*').eq('id', 1).maybeSingle(),
      supabase.from('game_settings').select('*').eq('id', 1).maybeSingle(),
    ]);

    // Fallbacks gracieux si la migration v2 n'est pas encore appliquée
    let beaconsRaw: AdminBeacon[] = [];
    if (beaconsRes.error) {
      if (beaconsRes.error.code === '42703' || beaconsRes.error.code === 'PGRST204') {
        const fb = await supabase
          .from('beacons')
          .select('id, name, token, latitude, longitude, created_at')
          .order('created_at', { ascending: true });
        if (fb.error) throw fb.error;
        beaconsRaw = (fb.data || []) as AdminBeacon[];
      } else {
        throw beaconsRes.error;
      }
    } else {
      beaconsRaw = (beaconsRes.data || []) as AdminBeacon[];
    }

    // Tri canonique : balises de boucle par loop_order, puis balise Arrivée
    const orderedCourse = sortCourseBeacons(beaconsRaw);
    const arrivalBeacons = beaconsRaw.filter((b) => b.is_arrival);
    const beacons: AdminBeacon[] = [...orderedCourse, ...arrivalBeacons];

    let clues: AdminClue[] = [];
    if (cluesRes.error) {
      if (cluesRes.error.code === '42703' || cluesRes.error.code === 'PGRST204') {
        const fb = await supabase
          .from('clues')
          .select('id, step_number, content')
          .order('step_number', { ascending: true });
        if (fb.error) throw fb.error;
        clues = ((fb.data || []) as AdminClue[]).map((c) => ({ ...c, category: 'detail' }));
      } else {
        throw cluesRes.error;
      }
    } else {
      clues = ((cluesRes.data || []) as AdminClue[]).map((c) => ({
        ...c,
        category: c.category === 'zone' ? 'zone' : 'detail',
      }));
    }

    let teamsRaw: Array<Record<string, unknown>> = [];
    if (teamsRes.error) {
      if (teamsRes.error.code === '42703' || teamsRes.error.code === 'PGRST204') {
        const fb = await supabase
          .from('teams')
          .select('id, name, current_step, beacon_order, created_at')
          .order('name', { ascending: true });
        if (fb.error) throw fb.error;
        teamsRaw = (fb.data || []) as Array<Record<string, unknown>>;
      } else {
        throw teamsRes.error;
      }
    } else {
      teamsRaw = (teamsRes.data || []) as Array<Record<string, unknown>>;
    }

    let scans: Array<{
      id: string;
      team_id: string;
      beacon_id: string | null;
      step_number: number | null;
      is_arrival_scan?: boolean | null;
      scanned_at: string;
      validated_by_admin?: boolean | null;
      distance_meters?: number | null;
      scan_accuracy?: number | null;
      gps_alert?: boolean | null;
      gps_alert_reason?: string | null;
      gps_alert_confirmed?: boolean | null;
      penalty_minutes?: number | null;
    }> = [];

    if (scansRes.error) {
      if (scansRes.error.code === '42703' || scansRes.error.code === 'PGRST204') {
        const fb = await supabase
          .from('scans')
          .select('id, team_id, beacon_id, step_number, scanned_at, validated_by_admin, distance_meters, scan_accuracy, gps_alert, gps_alert_reason')
          .order('scanned_at', { ascending: true });
        if (fb.error) {
          const basic = await supabase
            .from('scans')
            .select('id, team_id, beacon_id, step_number, scanned_at')
            .order('scanned_at', { ascending: true });
          if (basic.error) throw basic.error;
          scans = basic.data || [];
        } else {
          scans = fb.data || [];
        }
      } else {
        throw scansRes.error;
      }
    } else {
      scans = scansRes.data || [];
    }

    const teamNameMap = new Map<string, string>(
      teamsRaw.map((t) => [t.id as string, t.name as string])
    );
    const beaconNameMap = new Map<string, string>(
      beacons.map((b) => [b.id, b.name])
    );

    const gpsAlerts: AdminGpsAlert[] = scans
      .filter((s) => Boolean(s.gps_alert))
      .slice()
      .reverse()
      .map((s) => ({
        id: s.id,
        team_id: s.team_id,
        team_name: teamNameMap.get(s.team_id) || 'Équipe',
        beacon_id: s.beacon_id ?? null,
        beacon_name: s.beacon_id ? beaconNameMap.get(s.beacon_id) || 'Balise' : 'Balise',
        step_number: s.step_number ?? null,
        scanned_at: s.scanned_at,
        distance_meters: s.distance_meters ?? null,
        scan_accuracy: s.scan_accuracy ?? null,
        gps_alert_reason: s.gps_alert_reason ?? null,
        gps_alert_confirmed: Boolean(s.gps_alert_confirmed),
        penalty_minutes: typeof s.penalty_minutes === 'number' ? s.penalty_minutes : 0,
      }));

    const gameState = gameStateRes.error
      ? { status: 'waiting' as GameStatus, started_at: null, updated_at: null }
      : deriveGameState(
          (gameStateRes.data as {
            status?: string | null;
            is_frozen?: boolean | null;
            is_final_unlocked?: boolean | null;
            started_at?: string | null;
            updated_at?: string | null;
          } | null) ?? null
        );

    const gameSettings = gameSettingsRes.error
      ? normalizeGameSettings(null, gameState.status)
      : normalizeGameSettings(
          (gameSettingsRes.data as Record<string, unknown> | null) as Parameters<
            typeof normalizeGameSettings
          >[0],
          gameState.status
        );

    const teamScanStats = new Map<
      string,
      {
        started_at: string;
        last_scan_at: string;
        last_beacon_name: string | null;
        last_beacon_validated_by_admin: boolean;
        scans_count: number;
        penalty_minutes: number;
      }
    >();

    for (const sc of scans) {
      const prev = teamScanStats.get(sc.team_id);
      const beaconName = sc.beacon_id
        ? (beaconNameMap.get(sc.beacon_id) ?? 'Balise supprimée')
        : null;
      const pen = sc.gps_alert_confirmed && typeof sc.penalty_minutes === 'number' ? sc.penalty_minutes : 0;

      if (!prev) {
        teamScanStats.set(sc.team_id, {
          started_at: sc.scanned_at,
          last_scan_at: sc.scanned_at,
          last_beacon_name: beaconName,
          last_beacon_validated_by_admin: Boolean(sc.validated_by_admin),
          scans_count: 1,
          penalty_minutes: pen,
        });
      } else {
        prev.scans_count += 1;
        prev.penalty_minutes += pen;
        if (new Date(sc.scanned_at).getTime() >= new Date(prev.last_scan_at).getTime()) {
          prev.last_scan_at = sc.scanned_at;
          prev.last_beacon_name = beaconName;
          prev.last_beacon_validated_by_admin = Boolean(sc.validated_by_admin);
        }
      }
    }

    const gameStartMs = gameState.started_at ? new Date(gameState.started_at).getTime() : null;
    const nowMs = Date.now();

    const enrichedTeams: AdminTeam[] = teamsRaw.map((t) => {
      const id = t.id as string;
      const st = teamScanStats.get(id);
      const finishedAt = typeof t.finished_at === 'string' ? t.finished_at : null;
      const penaltyMinutes = st?.penalty_minutes ?? 0;

      const refStartMs =
        gameStartMs !== null && Number.isFinite(gameStartMs)
          ? gameStartMs
          : st?.started_at
            ? new Date(st.started_at).getTime()
            : null;

      let rawElapsedMs: number | null = null;
      let netElapsedMs: number | null = null;

      if (refStartMs !== null && Number.isFinite(refStartMs)) {
        if (finishedAt) {
          const finMs = new Date(finishedAt).getTime();
          if (Number.isFinite(finMs)) {
            rawElapsedMs = Math.max(0, finMs - refStartMs);
            netElapsedMs = rawElapsedMs + penaltyMinutes * 60_000;
          }
        } else if (gameState.status === 'running') {
          rawElapsedMs = Math.max(0, nowMs - refStartMs);
          netElapsedMs = rawElapsedMs + penaltyMinutes * 60_000;
        }
      }

      return {
        id,
        name: t.name as string,
        current_step: Number(t.current_step || 0),
        beacon_order: Array.isArray(t.beacon_order) ? (t.beacon_order as string[]) : [],
        created_at: t.created_at as string,
        is_test: Boolean(t.is_test),
        finished_at: finishedAt,
        penalty_minutes: penaltyMinutes,
        raw_elapsed_ms: rawElapsedMs,
        net_elapsed_ms: netElapsedMs,
        started_at: gameState.started_at ?? st?.started_at ?? null,
        last_scan_at: st?.last_scan_at ?? null,
        last_beacon_name: st?.last_beacon_name ?? null,
        last_beacon_validated_by_admin: st?.last_beacon_validated_by_admin ?? false,
        scans_count: st?.scans_count ?? 0,
      };
    });

    // Classement officiel v2 :
    // 1) Équipes ayant validé l'Arrivée (finished_at != null), triées par temps total net (pénalités incluses)
    // 2) Autres équipes : par nombre de balises validées (DESC), puis heure du dernier scan (ASC)
    enrichedTeams.sort((a, b) => {
      const aArrived = Boolean(a.finished_at);
      const bArrived = Boolean(b.finished_at);
      if (aArrived !== bArrived) {
        return aArrived ? -1 : 1;
      }
      if (aArrived && bArrived) {
        const aNet =
          a.net_elapsed_ms ??
          (a.finished_at
            ? new Date(a.finished_at).getTime() + (a.penalty_minutes ?? 0) * 60_000
            : Number.POSITIVE_INFINITY);
        const bNet =
          b.net_elapsed_ms ??
          (b.finished_at
            ? new Date(b.finished_at).getTime() + (b.penalty_minutes ?? 0) * 60_000
            : Number.POSITIVE_INFINITY);
        if (aNet !== bNet) return aNet - bNet;
        if (b.current_step !== a.current_step) return b.current_step - a.current_step;
        return a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' });
      }

      if (b.current_step !== a.current_step) {
        return b.current_step - a.current_step;
      }
      const aBase = a.last_scan_at ? new Date(a.last_scan_at).getTime() : Number.POSITIVE_INFINITY;
      const bBase = b.last_scan_at ? new Date(b.last_scan_at).getTime() : Number.POSITIVE_INFINITY;
      const aTime = Number.isFinite(aBase) ? aBase + (a.penalty_minutes ?? 0) * 60_000 : aBase;
      const bTime = Number.isFinite(bBase) ? bBase + (b.penalty_minutes ?? 0) * 60_000 : bBase;
      if (aTime !== bTime) {
        return aTime - bTime;
      }
      return a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' });
    });

    const testTeamIds = new Set<string>(
      enrichedTeams.filter((t) => t.is_test).map((t) => t.id)
    );
    const gameScansCount = scans.filter((s) => !testTeamIds.has(s.team_id)).length;
    const testScansCount = scans.length - gameScansCount;

    const payload = {
      beacons,
      clues,
      teams: enrichedTeams,
      gpsAlerts,
      gameState,
      gameSettings,
      scansCount: gameScansCount,
      testScansCount,
    };

    // Empreinte stable pour 304 Not Modified : on ignore raw_elapsed_ms / net_elapsed_ms
    // calculés sur Date.now() pour les équipes qui n'ont pas encore validé l'Arrivée.
    const fingerprintSource = {
      beacons,
      clues,
      teams: enrichedTeams.map((t) =>
        t.finished_at
          ? t
          : { ...t, raw_elapsed_ms: null, net_elapsed_ms: null }
      ),
      gpsAlerts,
      gameState,
      gameSettings,
      scansCount: gameScansCount,
      testScansCount,
    };

    return jsonWithEtag(req, payload, {
      fingerprintSource,
      cacheControl: 'private, no-cache',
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

    if (body.action === 'setup') {
      if (isAdminPasswordMissingInProduction()) {
        return NextResponse.json(
          {
            error:
              'Configuration admin manquante : la variable ADMIN_PASSWORD doit être définie en production.',
          },
          { status: 503 }
        );
      }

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
          {
            error:
              process.env.NODE_ENV === 'production'
                ? 'Configure la variable ADMIN_PASSWORD dans Vercel.'
                : 'Le mot de passe admin est déjà configuré.',
          },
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

    if (body.action === 'login') {
      if (isAdminPasswordMissingInProduction()) {
        return NextResponse.json(
          {
            error:
              'Configuration admin manquante : la variable ADMIN_PASSWORD doit être définie en production.',
          },
          { status: 503 }
        );
      }

      const ip = getClientIp(req);
      const limit = checkLoginRateLimit(`admin:${ip}`, 8, 5 * 60 * 1000);
      if (!limit.allowed) {
        return NextResponse.json(
          { error: 'Trop de tentatives admin. Réessaie dans quelques minutes.' },
          { status: 429, headers: { 'Retry-After': String(limit.retryAfterSec) } }
        );
      }

      const password = typeof body.password === 'string' ? body.password : '';
      const passwordCheck = checkAdminPassword(password);
      if (passwordCheck === 'missing_in_production') {
        return NextResponse.json(
          {
            error:
              'Configuration admin manquante : la variable ADMIN_PASSWORD doit être définie en production.',
          },
          { status: 503 }
        );
      }
      if (passwordCheck === 'needs_setup') {
        return NextResponse.json(
          { error: 'Mot de passe admin non configuré.', needsSetup: true },
          { status: 401 }
        );
      }
      if (passwordCheck !== 'ok') {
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

    if (body.action === 'revert_last_step') {
      if (!hasValidAdminSessionCookie(req)) {
        return NextResponse.json({ error: 'Cookie de session admin requis.' }, { status: 401 });
      }
      const teamId = typeof body.teamId === 'string' ? body.teamId.trim() : '';
      if (!teamId || !UUID_REGEX.test(teamId)) {
        return NextResponse.json({ error: "ID d'équipe invalide." }, { status: 400 });
      }

      const { data: rpcData, error: rpcErr } = await supabase.rpc('revert_last_step', {
        p_team_id: teamId,
      });

      if (rpcErr || !rpcData) {
        console.error('revert_last_step RPC error:', rpcErr);
        return NextResponse.json(
          { error: "Erreur serveur lors de l'annulation de la dernière étape." },
          { status: 500 }
        );
      }

      const result = rpcData as {
        status?: number;
        error?: string;
        teamId?: string;
        teamName?: string;
        revertedStep?: number;
        revertedArrival?: boolean;
        currentStep?: number;
        deletedScans?: number;
      };
      if (result.status !== 200) {
        const status =
          result.status && result.status >= 400 && result.status < 600 ? result.status : 500;
        return NextResponse.json(
          { error: result.error || "Annulation de la dernière étape refusée." },
          { status }
        );
      }

      return NextResponse.json({
        success: true,
        teamId: result.teamId,
        teamName: result.teamName,
        revertedStep: result.revertedStep,
        revertedArrival: Boolean(result.revertedArrival),
        currentStep: result.currentStep,
        deletedScans: result.deletedScans,
      });
    }

    if (body.action === 'skip_current_beacon') {
      if (!hasValidAdminSessionCookie(req)) {
        return NextResponse.json({ error: 'Cookie de session admin requis.' }, { status: 401 });
      }
      const teamId = typeof body.teamId === 'string' ? body.teamId.trim() : '';
      if (!teamId || !UUID_REGEX.test(teamId)) {
        return NextResponse.json({ error: "ID d'équipe invalide." }, { status: 400 });
      }

      const { data: rpcData, error: rpcErr } = await supabase.rpc('skip_current_beacon', {
        p_team_id: teamId,
      });

      if (rpcErr || !rpcData) {
        console.error('skip_current_beacon RPC error:', rpcErr);
        return NextResponse.json(
          { error: 'Erreur serveur (vérifie que la migration SQL v2 est appliquée).' },
          { status: 500 }
        );
      }

      const result = rpcData as {
        status?: number;
        error?: string;
        teamId?: string;
        teamName?: string;
        skippedBeaconName?: string;
        nextBeaconName?: string;
      };
      if (result.status !== 200) {
        return NextResponse.json(
          { error: result.error || 'Déplacement de la balise impossible.' },
          { status: result.status && result.status >= 400 ? result.status : 500 }
        );
      }

      return NextResponse.json({
        success: true,
        teamId: result.teamId,
        teamName: result.teamName,
        skippedBeaconName: result.skippedBeaconName,
        nextBeaconName: result.nextBeaconName,
      });
    }

    if (body.action === 'confirm_gps_alert') {
      if (!hasValidAdminSessionCookie(req)) {
        return NextResponse.json({ error: 'Cookie de session admin requis.' }, { status: 401 });
      }
      const scanId = typeof body.scanId === 'string' ? body.scanId.trim() : '';
      if (!scanId || !UUID_REGEX.test(scanId)) {
        return NextResponse.json({ error: 'ID de scan invalide.' }, { status: 400 });
      }
      if (typeof body.confirmed !== 'boolean') {
        return NextResponse.json({ error: 'Statut de confirmation invalide.' }, { status: 400 });
      }
      const penaltyMinutes =
        body.penaltyMinutes !== undefined && body.penaltyMinutes !== null && body.penaltyMinutes !== ''
          ? Number(body.penaltyMinutes)
          : null;
      if (
        penaltyMinutes !== null &&
        (!Number.isInteger(penaltyMinutes) || penaltyMinutes < 0 || penaltyMinutes > 180)
      ) {
        return NextResponse.json(
          { error: 'Pénalité invalide (entier entre 0 et 180 min).' },
          { status: 400 }
        );
      }

      const { data: rpcData, error: rpcErr } = await supabase.rpc('confirm_gps_alert', {
        p_scan_id: scanId,
        p_confirmed: body.confirmed,
        p_penalty_minutes: penaltyMinutes,
      });

      if (rpcErr || !rpcData) {
        console.error('confirm_gps_alert RPC error:', rpcErr);
        return NextResponse.json(
          { error: 'Erreur serveur (vérifie que la migration SQL v2 est appliquée).' },
          { status: 500 }
        );
      }

      const result = rpcData as {
        status?: number;
        error?: string;
        confirmed?: boolean;
        penaltyMinutes?: number;
        teamTotalPenaltyMinutes?: number;
      };
      if (result.status !== 200) {
        return NextResponse.json(
          { error: result.error || 'Action pénalité GPS refusée.' },
          { status: result.status && result.status >= 400 ? result.status : 500 }
        );
      }

      return NextResponse.json({
        success: true,
        confirmed: Boolean(result.confirmed),
        penaltyMinutes: result.penaltyMinutes ?? 0,
        teamTotalPenaltyMinutes: result.teamTotalPenaltyMinutes ?? 0,
      });
    }

    if (body.action === 'create_beacon') {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name || name.length > 80) {
        return NextResponse.json(
          { error: 'Le nom de la balise est requis (80 caractères max).' },
          { status: 400 }
        );
      }

      const isArrival = body.isArrival === true;
      const isStartPoint = !isArrival && body.isStartPoint === true;

      const lat =
        body.latitude !== undefined && body.latitude !== null && body.latitude !== ''
          ? Number(body.latitude)
          : null;
      const lng =
        body.longitude !== undefined && body.longitude !== null && body.longitude !== ''
          ? Number(body.longitude)
          : null;
      const alt =
        body.altitude !== undefined && body.altitude !== null && body.altitude !== ''
          ? Number(body.altitude)
          : null;

      if (
        (lat !== null && (!Number.isFinite(lat) || lat < -90 || lat > 90)) ||
        (lng !== null && (!Number.isFinite(lng) || lng < -180 || lng > 180)) ||
        (alt !== null && (!Number.isFinite(alt) || alt < -500 || alt > 9000))
      ) {
        return NextResponse.json({ error: 'Coordonnées GPS ou altitude invalides.' }, { status: 400 });
      }

      let nextLoopOrder: number | null = null;
      if (!isArrival) {
        const { data: maxRows } = await supabase
          .from('beacons')
          .select('loop_order')
          .eq('is_arrival', false)
          .order('loop_order', { ascending: false })
          .limit(1);
        const currentMax =
          maxRows && maxRows.length > 0 && typeof maxRows[0].loop_order === 'number'
            ? maxRows[0].loop_order
            : 0;
        nextLoopOrder = currentMax + 1;

        if (isStartPoint) {
          const { data: starts } = await supabase
            .from('beacons')
            .select('id')
            .eq('is_start_point', true);
          if ((starts || []).length >= 4) {
            return NextResponse.json(
              { error: 'Maximum 4 points de départ autorisés sur la boucle.' },
              { status: 400 }
            );
          }
        }
      }

      let insertRes = await supabase
        .from('beacons')
        .insert({
          name,
          latitude: lat,
          longitude: lng,
          altitude: alt,
          loop_order: nextLoopOrder,
          is_start_point: isStartPoint,
          is_arrival: isArrival,
        })
        .select('id, name, token, latitude, longitude, altitude, loop_order, is_start_point, is_arrival, created_at')
        .single();

      if (
        insertRes.error &&
        (insertRes.error.code === '42703' || insertRes.error.code === 'PGRST204')
      ) {
        insertRes = (await supabase
          .from('beacons')
          .insert({ name, latitude: lat, longitude: lng })
          .select('id, name, token, latitude, longitude, created_at')
          .single()) as typeof insertRes;
      }

      if (insertRes.error) {
        if (insertRes.error.code === '23505' && isArrival) {
          return NextResponse.json(
            { error: 'Une balise Arrivée existe déjà.' },
            { status: 409 }
          );
        }
        throw insertRes.error;
      }
      return NextResponse.json({ beacon: insertRes.data }, { status: 201 });
    }

    if (body.action === 'create_clue') {
      const content = typeof body.content === 'string' ? body.content.trim() : '';
      if (!content || content.length > 600) {
        return NextResponse.json(
          { error: "Le texte de l'indice est requis (600 caractères max)." },
          { status: 400 }
        );
      }
      const category: ClueCategory =
        body.category === 'zone' ? 'zone' : 'detail';

      const { data: existingClues, error: listErr } = await supabase
        .from('clues')
        .select('step_number')
        .order('step_number', { ascending: false })
        .limit(1);

      if (listErr) throw listErr;
      const nextStep =
        existingClues && existingClues.length > 0 ? existingClues[0].step_number + 1 : 1;

      let insertRes = await supabase
        .from('clues')
        .insert({ step_number: nextStep, content, category })
        .select('id, step_number, content, category')
        .single();

      if (
        insertRes.error &&
        (insertRes.error.code === '42703' || insertRes.error.code === 'PGRST204')
      ) {
        insertRes = (await supabase
          .from('clues')
          .insert({ step_number: nextStep, content })
          .select('id, step_number, content')
          .single()) as typeof insertRes;
      }

      if (insertRes.error) throw insertRes.error;
      return NextResponse.json({ clue: insertRes.data }, { status: 201 });
    }

    if (body.action === 'generate_routes') {
      const forceReset = body.forceReset === true;

      const [
        beaconsRes,
        teamsRes,
        scansRes,
        { data: gameStateRow, error: gsErr },
        gameSettingsRes,
      ] = await Promise.all([
        supabase
          .from('beacons')
          .select('id, loop_order, is_start_point, is_arrival, created_at'),
        supabase.from('teams').select('id, is_test'),
        supabase.from('scans').select('team_id'),
        supabase.from('game_state').select('*').eq('id', 1).maybeSingle(),
        supabase.from('game_settings').select('allow_reverse').eq('id', 1).maybeSingle(),
      ]);

      let beaconsData: LoopBeaconInput[] = [];
      if (beaconsRes.error) {
        if (beaconsRes.error.code === '42703' || beaconsRes.error.code === 'PGRST204') {
          const fb = await supabase.from('beacons').select('id, created_at');
          if (fb.error) throw fb.error;
          beaconsData = (fb.data || []) as LoopBeaconInput[];
        } else {
          throw beaconsRes.error;
        }
      } else {
        beaconsData = (beaconsRes.data || []) as LoopBeaconInput[];
      }

      let teamsData: Array<{ id: string; is_test?: boolean | null }> = [];
      if (teamsRes.error) {
        if (teamsRes.error.code === '42703' || teamsRes.error.code === 'PGRST204') {
          const fallbackTeamsRes = await supabase.from('teams').select('id');
          if (fallbackTeamsRes.error) throw fallbackTeamsRes.error;
          teamsData = (fallbackTeamsRes.data || []) as Array<{ id: string }>;
        } else {
          throw teamsRes.error;
        }
      } else {
        teamsData = (teamsRes.data || []) as Array<{ id: string; is_test?: boolean | null }>;
      }

      if (scansRes.error) throw scansRes.error;
      if (gsErr) throw gsErr;

      const gameTeams = teamsData.filter((t) => !t.is_test);
      const testTeamIdSet = new Set<string>(
        teamsData.filter((t) => Boolean(t.is_test)).map((t) => t.id)
      );
      const existingGameScansCount = (scansRes.data || []).filter(
        (s) => !testTeamIdSet.has(s.team_id as string)
      ).length;

      const currentGameState = deriveGameState(
        (gameStateRow as {
          status?: string | null;
          is_frozen?: boolean | null;
          is_final_unlocked?: boolean | null;
          updated_at?: string | null;
        } | null) ?? null
      );

      if (!forceReset && currentGameState.status === 'running') {
        return NextResponse.json(
          { error: 'Impossible de régénérer les parcours pendant une partie en cours.' },
          { status: 409 }
        );
      }

      if (!forceReset && existingGameScansCount > 0) {
        return NextResponse.json(
          {
            error: `Impossible de régénérer les parcours : ${existingGameScansCount} scan(s) d'équipes du jeu déjà enregistré(s).`,
          },
          { status: 409 }
        );
      }

      const allowReverse =
        typeof body.allowReverse === 'boolean'
          ? body.allowReverse
          : !gameSettingsRes.error &&
              gameSettingsRes.data &&
              typeof (gameSettingsRes.data as { allow_reverse?: boolean }).allow_reverse === 'boolean'
            ? Boolean((gameSettingsRes.data as { allow_reverse: boolean }).allow_reverse)
            : true;

      const courseBeacons = sortCourseBeacons(beaconsData);
      const teamIds = gameTeams.map((t) => t.id);

      if (courseBeacons.length === 0) {
        return NextResponse.json(
          { error: 'Ajoute au moins une balise de parcours avant de générer les parcours.' },
          { status: 400 }
        );
      }
      if (teamIds.length === 0) {
        return NextResponse.json(
          { error: 'Aucune équipe du jeu inscrite (les équipes de test sont gérées séparément).' },
          { status: 400 }
        );
      }

      // Boucle unique ordonnée + répartition équitable sur les 4 points de départ × 2 sens (8 flux max)
      const flows = buildAvailableFlows(courseBeacons, allowReverse);
      const shuffledTeams = shuffleArray(teamIds);
      const updates = shuffledTeams.map((teamId, idx) => {
        const flow = flows[idx % flows.length];
        return {
          teamId,
          beaconOrder: flow.beaconOrder,
        };
      });

      const { error: rpcErr } = await supabase.rpc('assign_team_routes', {
        p_routes: updates,
        p_force_reset: forceReset,
      });
      if (rpcErr) {
        console.error('assign_team_routes RPC error:', rpcErr);
        const msg =
          typeof rpcErr.message === 'string' && rpcErr.message.includes('scan(s) déjà enregistré(s)')
            ? 'Des scans d’équipes de test bloquent encore l’ancienne fonction SQL. Réinitialise l’équipe de test ou applique la migration SQL.'
            : rpcErr.message || 'Erreur atomique lors de la génération des parcours.';
        return NextResponse.json({ error: msg }, { status: 500 });
      }

      return NextResponse.json({
        success: true,
        teamsCount: teamIds.length,
        beaconsCount: courseBeacons.length,
        flowsCount: flows.length,
        allowReverse,
      });
    }

    if (body.action === 'assign_single_team_route') {
      const teamId = typeof body.teamId === 'string' ? body.teamId.trim() : '';
      if (!teamId || !UUID_REGEX.test(teamId)) {
        return NextResponse.json({ error: "ID d'équipe invalide." }, { status: 400 });
      }

      const [
        { data: targetTeam, error: targetErr },
        beaconsRes,
        { data: allTeams, error: allTeamsErr },
        gameSettingsRes,
      ] = await Promise.all([
        supabase
          .from('teams')
          .select('id, name, beacon_order, finished_at')
          .eq('id', teamId)
          .maybeSingle(),
        supabase
          .from('beacons')
          .select('id, loop_order, is_start_point, is_arrival, created_at'),
        supabase.from('teams').select('id, beacon_order, is_test'),
        supabase.from('game_settings').select('allow_reverse').eq('id', 1).maybeSingle(),
      ]);

      if (targetErr) throw targetErr;
      if (allTeamsErr) throw allTeamsErr;

      let beaconsData: LoopBeaconInput[] = [];
      if (beaconsRes.error) {
        if (beaconsRes.error.code === '42703' || beaconsRes.error.code === 'PGRST204') {
          const fb = await supabase.from('beacons').select('id, created_at');
          if (fb.error) throw fb.error;
          beaconsData = (fb.data || []) as LoopBeaconInput[];
        } else {
          throw beaconsRes.error;
        }
      } else {
        beaconsData = (beaconsRes.data || []) as LoopBeaconInput[];
      }

      if (!targetTeam) {
        return NextResponse.json({ error: 'Équipe introuvable.' }, { status: 404 });
      }

      if ((targetTeam as { finished_at?: string | null }).finished_at) {
        return NextResponse.json(
          { error: 'Cette équipe a déjà validé son Arrivée.' },
          { status: 409 }
        );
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

      const allowReverse =
        !gameSettingsRes.error &&
        gameSettingsRes.data &&
        typeof (gameSettingsRes.data as { allow_reverse?: boolean }).allow_reverse === 'boolean'
          ? Boolean((gameSettingsRes.data as { allow_reverse: boolean }).allow_reverse)
          : true;

      const courseBeacons = sortCourseBeacons(beaconsData);
      if (courseBeacons.length === 0) {
        return NextResponse.json(
          { error: 'Ajoute au moins une balise de parcours avant de générer un parcours.' },
          { status: 400 }
        );
      }

      const flows = buildAvailableFlows(courseBeacons, allowReverse);
      const existingOrders = (allTeams || [])
        .filter((t) => !(t as { is_test?: boolean }).is_test)
        .map((t) => (Array.isArray(t.beacon_order) ? (t.beacon_order as string[]) : []));

      const bestFlow = pickLeastUsedFlow(
        flows,
        existingOrders,
        courseBeacons.map((b) => b.id)
      );

      // Garde atomique anti-race condition : n'assigne le parcours que si
      // beacon_order est encore vide ('{}') et finished_at est NULL au moment de l'UPDATE.
      const { data: updatedRows, error: updErr } = await supabase
        .from('teams')
        .update({ beacon_order: bestFlow.beaconOrder, current_step: 0 })
        .eq('id', targetTeam.id)
        .eq('beacon_order', '{}')
        .is('finished_at', null)
        .select('id');

      if (updErr) throw updErr;
      if (!updatedRows || updatedRows.length === 0) {
        return NextResponse.json(
          { error: 'Cette équipe possède déjà un parcours ou a déjà validé son Arrivée.' },
          { status: 409 }
        );
      }

      return NextResponse.json({
        success: true,
        teamId: targetTeam.id,
        teamName: targetTeam.name,
        beaconsCount: bestFlow.beaconOrder.length,
        direction: bestFlow.direction,
      });
    }

    if (body.action === 'force_advance_step') {
      const teamId = typeof body.teamId === 'string' ? body.teamId.trim() : '';
      const note =
        typeof body.note === 'string' && body.note.trim()
          ? body.note.trim().slice(0, 200)
          : 'Validation manuelle admin';

      if (!teamId || !UUID_REGEX.test(teamId)) {
        return NextResponse.json({ error: "ID d'équipe invalide." }, { status: 400 });
      }

      const { data: rpcData, error: rpcErr } = await supabase.rpc('force_advance_step', {
        p_team_id: teamId,
        p_admin_note: note,
      });

      if (rpcErr || !rpcData) {
        console.error('force_advance_step RPC error:', rpcErr);
        return NextResponse.json(
          { error: "Erreur serveur lors de la validation atomique de l'étape." },
          { status: 500 }
        );
      }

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

    if (body.action === 'force_validate_arrival') {
      if (!hasValidAdminSessionCookie(req)) {
        return NextResponse.json({ error: 'Cookie de session admin requis.' }, { status: 401 });
      }
      const teamId = typeof body.teamId === 'string' ? body.teamId.trim() : '';
      const note =
        typeof body.note === 'string' && body.note.trim()
          ? body.note.trim().slice(0, 200)
          : 'Validation manuelle Arrivée (admin)';

      if (!teamId || !UUID_REGEX.test(teamId)) {
        return NextResponse.json({ error: "ID d'équipe invalide." }, { status: 400 });
      }

      const { data: rpcData, error: rpcErr } = await supabase.rpc('force_validate_arrival', {
        p_team_id: teamId,
        p_admin_note: note,
      });

      if (rpcErr || !rpcData) {
        console.error('force_validate_arrival RPC error:', rpcErr);
        return NextResponse.json(
          {
            error:
              "Erreur serveur lors de la validation manuelle de l'Arrivée (vérifie que la migration SQL P0 est appliquée).",
          },
          { status: 500 }
        );
      }

      const result = rpcData as {
        status?: number;
        error?: string;
        teamId?: string;
        teamName?: string;
        beaconName?: string;
        finishedAt?: string;
        stepNumber?: number;
        totalSteps?: number;
      };
      if (result.status && result.status !== 200) {
        const status =
          typeof result.status === 'number' && result.status >= 400 && result.status < 600
            ? result.status
            : 500;
        return NextResponse.json(
          { error: result.error || "Validation manuelle de l'Arrivée refusée." },
          { status }
        );
      }

      return NextResponse.json({
        success: true,
        teamId: result.teamId,
        teamName: result.teamName,
        beaconName: result.beaconName,
        finishedAt: result.finishedAt,
        stepNumber: result.stepNumber,
        totalSteps: result.totalSteps,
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

      if (rpcErr || !rpcData) {
        console.error('reset_team_progress RPC error:', rpcErr);
        return NextResponse.json(
          { error: "Erreur serveur lors de la réinitialisation atomique de l'équipe." },
          { status: 500 }
        );
      }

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

    if (body.action === 'reset_game') {
      if (!hasValidAdminSessionCookie(req)) {
        return NextResponse.json({ error: 'Cookie de session admin requis.' }, { status: 401 });
      }

      const { data: rpcData, error: rpcErr } = await supabase.rpc('reset_all_teams_progress');

      if (rpcErr || !rpcData) {
        console.error('reset_all_teams_progress RPC error:', rpcErr);
        return NextResponse.json(
          { error: 'Erreur serveur lors de la réinitialisation atomique de la partie.' },
          { status: 500 }
        );
      }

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
        gameState: { status: result.gameStatus ?? 'waiting', started_at: null, updated_at: new Date().toISOString() },
      });
    }

    if (body.action === 'set_game_phase') {
      if (!hasValidAdminSessionCookie(req)) {
        return NextResponse.json({ error: 'Cookie de session admin requis.' }, { status: 401 });
      }
      const nextPhase = typeof body.phase === 'string' ? body.phase.trim() : '';
      if (!VALID_GAME_PHASES.includes(nextPhase as GamePhase)) {
        return NextResponse.json({ error: 'Phase de partie invalide.' }, { status: 400 });
      }

      const { data: rpcData, error: rpcErr } = await supabase.rpc('set_game_phase', {
        p_phase: nextPhase,
      });

      if (!rpcErr && rpcData) {
        const result = rpcData as {
          status?: number;
          error?: string;
          gameState?: GameState;
          gameSettings?: GameSettings;
        };
        if (result.status && result.status !== 200) {
          return NextResponse.json(
            { error: result.error || 'Changement de phase refusé.' },
            { status: result.status }
          );
        }
        return NextResponse.json({
          success: true,
          gameState: result.gameState,
          gameSettings: result.gameSettings,
        });
      }

      // Fallback si set_game_phase n'est pas encore déployée
      const mappedStatus: GameStatus =
        nextPhase === 'running' ? 'running' : nextPhase === 'finished' ? 'finished' : 'waiting';
      await supabase.rpc('set_game_status', { p_status: mappedStatus });
      const regOpen = nextPhase === 'lobby';
      await supabase
        .from('game_settings')
        .update({ is_started: nextPhase === 'running', registrations_open: regOpen })
        .eq('id', 1);

      const nowIso = new Date().toISOString();
      return NextResponse.json({
        success: true,
        gameState: { status: mappedStatus, updated_at: nowIso },
        gameSettings: {
          phase: nextPhase as GamePhase,
          is_started: nextPhase === 'running',
          registrations_open: regOpen,
          updated_at: nowIso,
        },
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

      if (rpcErr || !rpcData) {
        console.error('set_game_status RPC error:', rpcErr);
        return NextResponse.json(
          { error: "Erreur serveur lors du changement d'état de la partie." },
          { status: 500 }
        );
      }

      const result = rpcData as {
        status?: number;
        error?: string;
        gameState?: GameState;
        isStarted?: boolean;
      };
      if (result.status && result.status !== 200) {
        return NextResponse.json(
          { error: result.error || "Impossible de modifier l'état de la partie." },
          { status: result.status }
        );
      }

      const { data: settingsRow } = await supabase
        .from('game_settings')
        .select('registrations_open')
        .eq('id', 1)
        .maybeSingle();

      return NextResponse.json({
        success: true,
        gameState: result.gameState ?? { status: nextStatus, updated_at: new Date().toISOString() },
        isStarted:
          typeof result.isStarted === 'boolean'
            ? result.isStarted
            : nextStatus === 'running',
        registrationsOpen:
          settingsRow &&
          typeof (settingsRow as { registrations_open?: boolean }).registrations_open === 'boolean'
            ? (settingsRow as { registrations_open: boolean }).registrations_open
            : nextStatus === 'running'
              ? false
              : undefined,
      });
    }

    if (body.action === 'update_game_settings') {
      if (!hasValidAdminSessionCookie(req)) {
        return NextResponse.json({ error: 'Cookie de session admin requis.' }, { status: 401 });
      }

      const hasIsStarted = typeof body.isStarted === 'boolean';
      const hasRegistrationsOpen = typeof body.registrationsOpen === 'boolean';
      const hasPlannedStartTime = 'plannedStartTime' in body;
      const hasPlannedEndTime = 'plannedEndTime' in body;
      const hasAllowReverse = typeof body.allowReverse === 'boolean';
      const hasBroadcastMessage = 'broadcastMessage' in body;
      const hasGpsPenaltyMinutes = 'gpsPenaltyMinutes' in body;
      const hasPhase = typeof body.phase === 'string';

      if (
        !hasIsStarted &&
        !hasRegistrationsOpen &&
        !hasPlannedStartTime &&
        !hasPlannedEndTime &&
        !hasAllowReverse &&
        !hasBroadcastMessage &&
        !hasGpsPenaltyMinutes &&
        !hasPhase
      ) {
        return NextResponse.json(
          { error: 'Aucun paramètre de partie fourni.' },
          { status: 400 }
        );
      }

      let plannedStartIso: string | null = null;
      let clearPlannedStart = false;
      if (hasPlannedStartTime) {
        if (body.plannedStartTime === null || body.plannedStartTime === '') {
          clearPlannedStart = true;
        } else if (typeof body.plannedStartTime === 'string') {
          const parsed = new Date(body.plannedStartTime);
          if (Number.isNaN(parsed.getTime())) {
            return NextResponse.json(
              { error: 'Date/heure de départ prévue invalide.' },
              { status: 400 }
            );
          }
          plannedStartIso = parsed.toISOString();
        } else {
          return NextResponse.json(
            { error: 'Date/heure de départ prévue invalide.' },
            { status: 400 }
          );
        }
      }

      let plannedEndIso: string | null = null;
      let clearPlannedEnd = false;
      if (hasPlannedEndTime) {
        if (body.plannedEndTime === null || body.plannedEndTime === '') {
          clearPlannedEnd = true;
        } else if (typeof body.plannedEndTime === 'string') {
          const parsed = new Date(body.plannedEndTime);
          if (Number.isNaN(parsed.getTime())) {
            return NextResponse.json(
              { error: 'Date/heure de fin prévue invalide.' },
              { status: 400 }
            );
          }
          plannedEndIso = parsed.toISOString();
        } else {
          return NextResponse.json(
            { error: 'Date/heure de fin prévue invalide.' },
            { status: 400 }
          );
        }
      }

      let broadcastText: string | null = null;
      let clearBroadcast = false;
      if (hasBroadcastMessage) {
        if (body.broadcastMessage === null || (typeof body.broadcastMessage === 'string' && !body.broadcastMessage.trim())) {
          clearBroadcast = true;
        } else if (typeof body.broadcastMessage === 'string') {
          broadcastText = body.broadcastMessage.trim().slice(0, 280);
        }
      }

      let gpsPenaltyMinutes: number | null = null;
      if (hasGpsPenaltyMinutes) {
        const parsed = Number(body.gpsPenaltyMinutes);
        if (!Number.isInteger(parsed) || parsed < 0 || parsed > 180) {
          return NextResponse.json(
            { error: 'Durée de pénalité GPS invalide (0 à 180 min).' },
            { status: 400 }
          );
        }
        gpsPenaltyMinutes = parsed;
      }

      const phaseVal =
        hasPhase && VALID_GAME_PHASES.includes(body.phase as GamePhase)
          ? (body.phase as GamePhase)
          : null;

      const { data: rpcData, error: rpcErr } = await supabase.rpc('set_game_settings', {
        p_is_started: hasIsStarted ? body.isStarted : null,
        p_planned_start_time: plannedStartIso,
        p_clear_planned_start: clearPlannedStart,
        p_registrations_open: hasRegistrationsOpen ? body.registrationsOpen : null,
        p_allow_reverse: hasAllowReverse ? body.allowReverse : null,
        p_planned_end_time: plannedEndIso,
        p_clear_planned_end: clearPlannedEnd,
        p_broadcast_message: broadcastText,
        p_clear_broadcast: clearBroadcast,
        p_gps_penalty_minutes: gpsPenaltyMinutes,
        p_phase: phaseVal,
      });

      if (!rpcErr && rpcData) {
        const result = rpcData as {
          status?: number;
          error?: string;
          gameSettings?: GameSettings;
          gameState?: GameState;
        };
        if (result.status && result.status !== 200) {
          return NextResponse.json(
            { error: result.error || 'Mise à jour refusée.' },
            { status: result.status }
          );
        }
        return NextResponse.json({
          success: true,
          gameSettings: result.gameSettings,
          gameState: result.gameState,
        });
      }

      if (rpcErr && rpcErr.code !== 'PGRST202' && rpcErr.code !== '42883') {
        console.error('set_game_settings RPC error:', rpcErr);
        return NextResponse.json(
          { error: 'Erreur serveur lors de la mise à jour des paramètres.' },
          { status: 500 }
        );
      }

      // Fallback direct sur la table si l'ancienne signature RPC est encore en place
      const nowIso = new Date().toISOString();
      const patch: Record<string, unknown> = { updated_at: nowIso };
      if (hasIsStarted) patch.is_started = body.isStarted;
      if (hasRegistrationsOpen) patch.registrations_open = body.registrationsOpen;
      if (hasPlannedStartTime) patch.planned_start_time = clearPlannedStart ? null : plannedStartIso;
      if (hasPlannedEndTime) patch.planned_end_time = clearPlannedEnd ? null : plannedEndIso;
      if (hasAllowReverse) patch.allow_reverse = body.allowReverse;
      if (hasBroadcastMessage) {
        patch.broadcast_message = clearBroadcast ? null : broadcastText;
        patch.broadcast_updated_at = clearBroadcast ? null : nowIso;
      }
      if (hasGpsPenaltyMinutes) patch.gps_penalty_minutes = gpsPenaltyMinutes;
      if (phaseVal) patch.phase = phaseVal;

      const { data: updated, error: updErr } = await supabase
        .from('game_settings')
        .update(patch)
        .eq('id', 1)
        .select('*')
        .single();

      if (updErr) {
        return NextResponse.json(
          {
            error:
              'Migration SQL v2 requise dans Supabase pour enregistrer ces nouveaux paramètres.',
          },
          { status: 500 }
        );
      }

      let nextGameState: GameState | undefined;
      if (hasIsStarted) {
        const nextStatus: GameStatus = body.isStarted ? 'running' : 'waiting';
        await supabase.rpc('set_game_status', { p_status: nextStatus });
        nextGameState = { status: nextStatus, updated_at: nowIso };
      }

      return NextResponse.json({
        success: true,
        gameSettings: normalizeGameSettings(
          updated as Record<string, unknown> as Parameters<typeof normalizeGameSettings>[0],
          body.isStarted ? 'running' : 'waiting'
        ),
        gameState: nextGameState,
      });
    }

    if (body.action === 'set_team_is_test') {
      if (!hasValidAdminSessionCookie(req)) {
        return NextResponse.json({ error: 'Cookie de session admin requis.' }, { status: 401 });
      }
      const teamId = typeof body.teamId === 'string' ? body.teamId.trim() : '';
      if (!teamId || !UUID_REGEX.test(teamId)) {
        return NextResponse.json({ error: "ID d'équipe invalide." }, { status: 400 });
      }
      if (typeof body.isTest !== 'boolean') {
        return NextResponse.json({ error: 'Valeur isTest invalide.' }, { status: 400 });
      }

      const { data: rpcData, error: rpcErr } = await supabase.rpc('set_team_is_test', {
        p_team_id: teamId,
        p_is_test: body.isTest,
      });

      if (!rpcErr && rpcData) {
        const result = rpcData as {
          status?: number;
          error?: string;
          team?: { id: string; name: string; is_test: boolean };
        };
        if (result.status && result.status !== 200) {
          return NextResponse.json(
            { error: result.error || 'Modification refusée.' },
            { status: result.status }
          );
        }
        return NextResponse.json({ success: true, team: result.team });
      }

      const { data: updated, error: updErr } = await supabase
        .from('teams')
        .update({ is_test: body.isTest })
        .eq('id', teamId)
        .select('id, name, is_test')
        .single();

      if (updErr || !updated) {
        return NextResponse.json(
          { error: 'Impossible de modifier le statut test.' },
          { status: 500 }
        );
      }

      return NextResponse.json({ success: true, team: updated });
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
      const id = typeof body.id === 'string' ? body.id.trim() : '';
      if (!id || !UUID_REGEX.test(id)) {
        return NextResponse.json({ error: 'ID de balise invalide.' }, { status: 400 });
      }

      const updates: Record<string, unknown> = {};
      if (typeof body.name === 'string' && body.name.trim()) {
        const trimmedName = body.name.trim();
        if (trimmedName.length > 80) {
          return NextResponse.json(
            { error: 'Le nom de la balise ne peut pas dépasser 80 caractères.' },
            { status: 400 }
          );
        }
        updates.name = trimmedName;
      }
      if ('latitude' in body) {
        const lat =
          body.latitude === null || body.latitude === '' ? null : Number(body.latitude);
        if (lat !== null && (!Number.isFinite(lat) || lat < -90 || lat > 90)) {
          return NextResponse.json({ error: 'Latitude GPS invalide.' }, { status: 400 });
        }
        updates.latitude = lat;
      }
      if ('longitude' in body) {
        const lng =
          body.longitude === null || body.longitude === '' ? null : Number(body.longitude);
        if (lng !== null && (!Number.isFinite(lng) || lng < -180 || lng > 180)) {
          return NextResponse.json({ error: 'Longitude GPS invalide.' }, { status: 400 });
        }
        updates.longitude = lng;
      }
      if ('altitude' in body) {
        const alt =
          body.altitude === null || body.altitude === '' ? null : Number(body.altitude);
        if (alt !== null && (!Number.isFinite(alt) || alt < -500 || alt > 9000)) {
          return NextResponse.json({ error: 'Altitude invalide.' }, { status: 400 });
        }
        updates.altitude = alt;
      }
      if (typeof body.isStartPoint === 'boolean') {
        if (body.isStartPoint) {
          const { data: starts, error: startsErr } = await supabase
            .from('beacons')
            .select('id')
            .eq('is_start_point', true);
          if (startsErr) throw startsErr;
          const otherStarts = (starts || []).filter((r) => r.id !== id);
          if (otherStarts.length >= 4) {
            return NextResponse.json(
              { error: 'Maximum 4 points de départ autorisés sur la boucle. Retire-en un d’abord.' },
              { status: 400 }
            );
          }
        }
        updates.is_start_point = body.isStartPoint;
      }
      if (typeof body.isArrival === 'boolean') {
        if (body.isArrival) {
          const { data: allTeams, error: teamsErr } = await supabase
            .from('teams')
            .select('id, beacon_order');
          if (teamsErr) throw teamsErr;
          const usedInRoute = (allTeams || []).some(
            (t) => Array.isArray(t.beacon_order) && (t.beacon_order as string[]).includes(id)
          );
          if (usedInRoute) {
            return NextResponse.json(
              {
                error:
                  "Impossible de définir cette balise comme Arrivée : elle fait partie du parcours d'une ou plusieurs équipes. Réinitialisez d'abord les parcours.",
              },
              { status: 409 }
            );
          }
          updates.is_start_point = false;
          updates.loop_order = null;
        }
        updates.is_arrival = body.isArrival;
      }

      if (Object.keys(updates).length === 0) {
        return NextResponse.json(
          { error: 'Aucun champ modifiable fourni.' },
          { status: 400 }
        );
      }

      const { data: beacon, error } = await supabase
        .from('beacons')
        .update(updates)
        .eq('id', id)
        .select('id, name, token, latitude, longitude, altitude, loop_order, is_start_point, is_arrival, created_at')
        .single();

      if (error) {
        if (error.code === '23505') {
          return NextResponse.json({ error: 'Une seule balise Arrivée est autorisée.' }, { status: 409 });
        }
        throw error;
      }
      return NextResponse.json({ beacon });
    }

    if (body.action === 'reorder_beacon') {
      const id = typeof body.id === 'string' ? body.id.trim() : '';
      const direction = body.direction;
      if (!id || !UUID_REGEX.test(id) || (direction !== 'up' && direction !== 'down')) {
        return NextResponse.json(
          { error: 'Paramètres de réordonnancement de boucle invalides.' },
          { status: 400 }
        );
      }

      const { data: allBeacons, error: listErr } = await supabase
        .from('beacons')
        .select('id, loop_order, is_arrival, created_at');
      if (listErr) throw listErr;

      const courseList = sortCourseBeacons((allBeacons || []) as LoopBeaconInput[]);
      const idx = courseList.findIndex((b) => b.id === id);
      const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (idx === -1 || swapIdx < 0 || swapIdx >= courseList.length) {
        return NextResponse.json({ error: 'Déplacement impossible.' }, { status: 400 });
      }

      const { data: rpcData, error: rpcErr } = await supabase.rpc('reorder_beacon_loop', {
        p_beacon_a: courseList[idx].id,
        p_beacon_b: courseList[swapIdx].id,
      });

      if (rpcErr || !rpcData) {
        console.error('reorder_beacon_loop RPC error:', rpcErr);
        return NextResponse.json(
          { error: 'Erreur lors du réordonnancement de la boucle (applique la migration SQL v2).' },
          { status: 500 }
        );
      }

      return NextResponse.json({ success: true });
    }

    if (body.action === 'update_clue') {
      const id = typeof body.id === 'string' ? body.id.trim() : '';
      if (!id || !UUID_REGEX.test(id)) {
        return NextResponse.json(
          { error: "ID d'indice invalide." },
          { status: 400 }
        );
      }
      const content = typeof body.content === 'string' ? body.content.trim() : '';
      if (!content || content.length > 600) {
        return NextResponse.json(
          { error: "Texte d'indice invalide (600 caractères max)." },
          { status: 400 }
        );
      }

      const patch: Record<string, unknown> = { content };
      if (typeof body.category === 'string' && VALID_CLUE_CATEGORIES.includes(body.category as ClueCategory)) {
        patch.category = body.category;
      }

      let res = await supabase
        .from('clues')
        .update(patch)
        .eq('id', id)
        .select('id, step_number, content, category')
        .single();

      if (res.error && (res.error.code === '42703' || res.error.code === 'PGRST204')) {
        res = (await supabase
          .from('clues')
          .update({ content })
          .eq('id', id)
          .select('id, step_number, content')
          .single()) as typeof res;
      }

      if (res.error) throw res.error;
      return NextResponse.json({ clue: res.data });
    }

    if (body.action === 'reorder_clue') {
      const id = typeof body.id === 'string' ? body.id.trim() : '';
      const direction = body.direction;
      if (!id || !UUID_REGEX.test(id) || (direction !== 'up' && direction !== 'down')) {
        return NextResponse.json(
          { error: 'Paramètres de réordonnancement invalides.' },
          { status: 400 }
        );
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
        console.error('swap_clue_steps RPC error:', rpcErr);
        return NextResponse.json(
          { error: 'Erreur serveur lors du réordonnancement atomique des indices.' },
          { status: 500 }
        );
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

      if (rpcErr || !rpcData) {
        console.error('delete_beacon_cleanly RPC error:', rpcErr);
        return NextResponse.json(
          { error: 'Erreur serveur lors de la suppression atomique de la balise.' },
          { status: 500 }
        );
      }

      const result = rpcData as { status?: number; error?: string };
      if (result.status && result.status !== 200) {
        return NextResponse.json(
          { error: result.error || 'Suppression impossible.' },
          { status: result.status }
        );
      }
      return NextResponse.json({ success: true });
    }

    if (type === 'clue') {
      if (!UUID_REGEX.test(id)) {
        return NextResponse.json({ error: "ID d'indice invalide." }, { status: 400 });
      }

      const { data: rpcData, error: rpcErr } = await supabase.rpc('delete_clue_cleanly', {
        p_clue_id: id,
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

      // Fallback si delete_clue_cleanly n'est pas encore déployée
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

      if (rpcErr || !rpcData) {
        console.error('delete_team_cascade RPC error:', rpcErr);
        return NextResponse.json(
          { error: "Erreur lors de la suppression atomique de l'équipe." },
          { status: 500 }
        );
      }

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

    return NextResponse.json({ error: 'Type non supporté.' }, { status: 400 });
  } catch {
    return NextResponse.json({ error: 'Erreur lors de la suppression.' }, { status: 500 });
  }
}
