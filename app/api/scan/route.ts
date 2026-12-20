import { NextResponse } from 'next/server';
import {
  evaluateScanGps,
  getAuthenticatedTeamId,
  getServiceSupabase,
  isSameOriginRequest,
} from '@/lib/server-supabase';
import type { PublicBeacon } from '@/lib/types';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type RpcScanResult = {
  status: number;
  error?: string;
  requireAuth?: boolean;
  success?: boolean;
  stepNumber?: number;
  totalSteps?: number;
  beaconName?: string;
  clue?: string | null;
  nextBeacon?: PublicBeacon | null;
  isCompleted?: boolean;
};

function parseFiniteNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  return null;
}

function resolveGameStatus(
  row: {
    status?: string | null;
    is_frozen?: boolean | null;
    is_final_unlocked?: boolean | null;
  } | null
): 'waiting' | 'running' | 'finished' {
  if (!row) return 'running';
  if (row.status === 'waiting' || row.status === 'running' || row.status === 'finished') {
    return row.status;
  }
  if (row.is_final_unlocked) return 'finished';
  if (row.is_frozen) return 'waiting';
  return 'running';
}

export async function POST(req: Request) {
  if (!isSameOriginRequest(req)) {
    return NextResponse.json({ error: 'Requête cross-origin refusée.' }, { status: 403 });
  }

  try {
    // Sécurité anti-IDOR : on identifie l'équipe UNIQUEMENT via le cookie HttpOnly signé HMAC
    const teamId = getAuthenticatedTeamId(req);
    if (!teamId) {
      return NextResponse.json(
        { error: "Connecte-toi à ton équipe avant de scanner une balise.", requireAuth: true },
        { status: 401 }
      );
    }

    const body = await req.json();
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    if (!token || !UUID_REGEX.test(token)) {
      return NextResponse.json(
        { error: 'Token de balise invalide ou corrompu.' },
        { status: 400 }
      );
    }

    const parsedDate =
      typeof body.scannedAt === 'string' ? new Date(body.scannedAt) : new Date();
    const scannedAtIso = Number.isNaN(parsedDate.getTime())
      ? new Date().toISOString()
      : parsedDate.toISOString();

    const geoInput =
      body.geo && typeof body.geo === 'object' ? (body.geo as Record<string, unknown>) : null;
    const scanLat = geoInput ? parseFiniteNumber(geoInput.latitude) : null;
    const scanLng = geoInput ? parseFiniteNumber(geoInput.longitude) : null;
    const scanAccuracy = geoInput ? parseFiniteNumber(geoInput.accuracy) : null;
    const gpsStatus =
      geoInput && typeof geoInput.status === 'string' ? geoInput.status.slice(0, 32) : null;

    const supabase = getServiceSupabase();

    // 0. Contrôle global de l'état de la partie avant toute validation de balise
    const { data: gameStateRow, error: gsErr } = await supabase
      .from('game_state')
      .select('*')
      .eq('id', 1)
      .maybeSingle();

    if (!gsErr && gameStateRow) {
      const gameStatus = resolveGameStatus(
        gameStateRow as {
          status?: string | null;
          is_frozen?: boolean | null;
          is_final_unlocked?: boolean | null;
        }
      );

      if (gameStatus === 'waiting') {
        return NextResponse.json(
          { error: 'Le rallye n’a pas encore commencé.' },
          { status: 423 }
        );
      }

      if (gameStatus === 'finished') {
        return NextResponse.json(
          { error: 'Le rallye est terminé.' },
          { status: 423 }
        );
      }
    }

    // 1. Chemin principal : RPC PostgreSQL atomique (transaction + FOR UPDATE)
    const { data: rpcData, error: rpcErr } = await supabase.rpc('validate_beacon_scan', {
      p_team_id: teamId,
      p_token: token,
      p_scanned_at: scannedAtIso,
      p_scan_lat: scanLat,
      p_scan_lng: scanLng,
      p_scan_accuracy: scanAccuracy,
      p_gps_status: gpsStatus,
    });

    if (!rpcErr && rpcData) {
      const result = rpcData as RpcScanResult;
      if (result.status && result.status !== 200) {
        return NextResponse.json(
          { error: result.error || 'Validation refusée.', requireAuth: Boolean(result.requireAuth) },
          { status: result.status }
        );
      }
      return NextResponse.json({
        success: true,
        stepNumber: result.stepNumber,
        totalSteps: result.totalSteps,
        beaconName: result.beaconName,
        clue: result.clue ?? null,
        nextBeacon: result.nextBeacon ?? null,
        isCompleted: Boolean(result.isCompleted),
      });
    }

    // 2. Fallback si la RPC n'est pas encore déployée dans Supabase
    if (rpcErr && rpcErr.code !== 'PGRST202' && rpcErr.code !== '42883') {
      throw rpcErr;
    }

    const [{ data: team, error: teamErr }, { data: beacon, error: beaconErr }] =
      await Promise.all([
        supabase
          .from('teams')
          .select('id, name, current_step, beacon_order')
          .eq('id', teamId)
          .maybeSingle(),
        supabase
          .from('beacons')
          .select('id, name, latitude, longitude')
          .eq('token', token)
          .maybeSingle(),
      ]);

    if (teamErr) throw teamErr;
    if (!team) {
      return NextResponse.json(
        { error: "Équipe introuvable. Reconnecte-toi à ton équipe.", requireAuth: true },
        { status: 401 }
      );
    }

    if (beaconErr) throw beaconErr;
    if (!beacon) {
      return NextResponse.json(
        { error: 'Balise inconnue ou puce NFC non reconnue.' },
        { status: 404 }
      );
    }

    const beaconOrder = Array.isArray(team.beacon_order)
      ? (team.beacon_order as string[])
      : [];
    const currentStep = Number(team.current_step || 0);

    if (beaconOrder.length === 0) {
      return NextResponse.json(
        { error: "Aucun parcours n'a encore été généré pour ton équipe." },
        { status: 400 }
      );
    }

    if (currentStep >= beaconOrder.length) {
      return NextResponse.json(
        { error: 'Parcours déjà terminé ! Toutes vos balises ont été validées.' },
        { status: 409 }
      );
    }

    const expectedBeaconId = beaconOrder[currentStep];
    if (beacon.id !== expectedBeaconId) {
      const alreadyValidated = beaconOrder.slice(0, currentStep).includes(beacon.id);
      return NextResponse.json(
        {
          error: alreadyValidated
            ? 'Balise déjà validée ! Cherche ta prochaine balise sur la carte.'
            : 'Mauvaise balise ! Cette balise ne correspond pas à votre objectif actuel.',
        },
        { status: alreadyValidated ? 409 : 403 }
      );
    }

    const geoEval = evaluateScanGps({
      beaconLat: typeof beacon.latitude === 'number' ? beacon.latitude : null,
      beaconLng: typeof beacon.longitude === 'number' ? beacon.longitude : null,
      scanLat,
      scanLng,
      scanAccuracy,
      gpsStatus,
    });

    const nextStep = currentStep + 1;

    const { data: updatedTeam, error: updateErr } = await supabase
      .from('teams')
      .update({ current_step: nextStep })
      .eq('id', team.id)
      .eq('current_step', currentStep)
      .select('id')
      .maybeSingle();

    if (updateErr) throw updateErr;
    if (!updatedTeam) {
      return NextResponse.json(
        { error: 'Ce scan vient déjà d’être validé par un coéquipier.' },
        { status: 409 }
      );
    }

    const { error: scanInsertErr } = await supabase.from('scans').insert({
      team_id: team.id,
      beacon_id: beacon.id,
      step_number: nextStep,
      scanned_at: scannedAtIso,
      scan_latitude: scanLat,
      scan_longitude: scanLng,
      scan_accuracy: scanAccuracy,
      distance_meters: geoEval.distanceMeters,
      gps_alert: geoEval.gpsAlert,
      gps_alert_reason: geoEval.gpsAlertReason,
    });

    if (scanInsertErr && (scanInsertErr.code === '42703' || scanInsertErr.code === 'PGRST204')) {
      const { error: legacyErr } = await supabase.from('scans').insert({
        team_id: team.id,
        beacon_id: beacon.id,
        step_number: nextStep,
        scanned_at: scannedAtIso,
      });
      if (legacyErr && legacyErr.code !== '23505') {
        throw legacyErr;
      }
    } else if (scanInsertErr && scanInsertErr.code !== '23505') {
      throw scanInsertErr;
    }

    const { data: clue } = await supabase
      .from('clues')
      .select('step_number, content')
      .eq('step_number', nextStep)
      .maybeSingle();

    let nextBeacon: PublicBeacon | null = null;
    const isCompleted = nextStep >= beaconOrder.length;
    if (!isCompleted) {
      const nextId = beaconOrder[nextStep];
      const { data: nb } = await supabase
        .from('beacons')
        .select('id, name, latitude, longitude')
        .eq('id', nextId)
        .maybeSingle();
      if (nb) nextBeacon = nb as PublicBeacon;
    }

    return NextResponse.json({
      success: true,
      stepNumber: nextStep,
      totalSteps: beaconOrder.length,
      beaconName: beacon.name,
      clue: clue?.content || null,
      nextBeacon,
      isCompleted,
    });
  } catch {
    return NextResponse.json(
      { error: 'Erreur serveur lors de la validation de la balise.' },
      { status: 500 }
    );
  }
}
