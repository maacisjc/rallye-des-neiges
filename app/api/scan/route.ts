import { NextResponse } from 'next/server';
import {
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
  idempotent?: boolean;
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

    const rawClientId =
      typeof body.client_id === 'string' ? body.client_id.trim() : '';
    const clientId = rawClientId && UUID_REGEX.test(rawClientId) ? rawClientId : null;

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

    // Validation atomique uniquement via la RPC PostgreSQL (idempotence + FOR UPDATE + anti-antidatage)
    const { data: rpcData, error: rpcErr } = await supabase.rpc('validate_beacon_scan', {
      p_team_id: teamId,
      p_token: token,
      p_scanned_at: scannedAtIso,
      p_scan_lat: scanLat,
      p_scan_lng: scanLng,
      p_scan_accuracy: scanAccuracy,
      p_gps_status: gpsStatus,
      p_client_id: clientId,
    });

    if (rpcErr || !rpcData) {
      console.error('validate_beacon_scan RPC error:', rpcErr);
      return NextResponse.json(
        { error: 'Erreur serveur lors de la validation atomique de la balise.' },
        { status: 500 }
      );
    }

    const result = rpcData as RpcScanResult;
    if (result.status && result.status !== 200) {
      return NextResponse.json(
        { error: result.error || 'Validation refusée.', requireAuth: Boolean(result.requireAuth) },
        { status: result.status }
      );
    }

    return NextResponse.json(
      {
        success: true,
        idempotent: Boolean(result.idempotent),
        stepNumber: result.stepNumber,
        totalSteps: result.totalSteps,
        beaconName: result.beaconName,
        clue: result.clue ?? null,
        nextBeacon: result.nextBeacon ?? null,
        isCompleted: Boolean(result.isCompleted),
      },
      { status: 200 }
    );
  } catch (err) {
    console.error('POST /api/scan error:', err);
    return NextResponse.json(
      { error: 'Erreur serveur lors de la validation de la balise.' },
      { status: 500 }
    );
  }
}
