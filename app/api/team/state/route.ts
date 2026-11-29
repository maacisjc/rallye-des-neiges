import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { getFinalZoneRadius, type MapCheckpoint } from '@/lib/geo';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

type RawCheckpoint = MapCheckpoint & {
  clue_text?: string | null;
  reveals_checkpoint_id?: string | null;
};

function resolveAssignedCheckpoint(
  orderEntry: string | number,
  checkpointMap: Map<string, RawCheckpoint>
): RawCheckpoint | undefined {
  if (typeof orderEntry === 'string') {
    return checkpointMap.get(orderEntry);
  }
  const paddedId = `CP${String(orderEntry).padStart(2, '0')}`;
  return checkpointMap.get(paddedId) || checkpointMap.get(String(orderEntry));
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const teamId = searchParams.get('teamId');

  if (!teamId) {
    return NextResponse.json({ error: 'teamId manquant.' }, { status: 400 });
  }

  try {
    const [
      { data: team, error: teamErr },
      { data: scansData, error: scansErr },
      { data: checkpointsData, error: cpErr },
      { data: gameStateData },
    ] = await Promise.all([
      supabase
        .from('teams')
        .select('id, name, score, assigned_order')
        .eq('id', teamId)
        .single(),
      supabase
        .from('scans')
        .select('id, checkpoint_id, scanned_at')
        .eq('team_id', teamId)
        .order('scanned_at', { ascending: false }),
      supabase.from('checkpoints').select('*'),
      supabase.from('game_state').select('*').limit(1).maybeSingle(),
    ]);

    if (teamErr || !team) {
      return NextResponse.json({ error: 'Équipe introuvable.' }, { status: 404 });
    }
    if (scansErr) throw scansErr;
    if (cpErr) throw cpErr;

    const allCheckpoints = (checkpointsData || []) as RawCheckpoint[];
    const checkpointMap = new Map(allCheckpoints.map((cp) => [cp.id, cp]));

    const validatedIds = new Set((scansData || []).map((s) => s.checkpoint_id));
    const revealedIds = new Set<string>();

    const validatedScans = (scansData || []).map((scan) => {
      const cp = checkpointMap.get(scan.checkpoint_id) || null;
      if (cp?.reveals_checkpoint_id) {
        revealedIds.add(cp.reveals_checkpoint_id);
      }
      return {
        id: scan.id,
        checkpoint_id: scan.checkpoint_id,
        scanned_at: scan.scanned_at,
        checkpoints: cp
          ? {
              id: cp.id,
              name: cp.name,
              lat: cp.lat,
              lng: cp.lng,
              points: cp.points,
              is_final: Boolean(cp.is_final),
              is_public: cp.is_public,
              clue_text: cp.clue_text ?? null,
            }
          : null,
      };
    });

    const sanitize = (cp: RawCheckpoint): MapCheckpoint => ({
      id: cp.id,
      name: cp.name,
      lat: cp.lat,
      lng: cp.lng,
      points: cp.points,
      is_final: Boolean(cp.is_final),
      is_public: cp.is_public,
    });

    // Balises publiques non encore validées (visibles dès le départ)
    const publicCheckpoints = allCheckpoints
      .filter((cp) => cp.is_public === true && !validatedIds.has(cp.id))
      .map(sanitize);

    // Balises privées débloquées via scan d'un QR/NFC lié, non encore validées
    const revealedCheckpoints = allCheckpoints
      .filter(
        (cp) =>
          cp.is_public !== true &&
          revealedIds.has(cp.id) &&
          !validatedIds.has(cp.id)
      )
      .map(sanitize);

    // Prochaine cible indicative (assigned_order), uniquement si visible (publique, déjà révélée, ou colonne is_public absente)
    let nextTarget: { lat: number; lng: number; name?: string } | null = null;
    for (const entry of (team.assigned_order as Array<string | number> | null) || []) {
      const candidate = resolveAssignedCheckpoint(entry, checkpointMap);
      if (!candidate || validatedIds.has(candidate.id) || candidate.is_final) continue;
      const isVisibleToTeam =
        candidate.is_public === undefined ||
        candidate.is_public === true ||
        revealedIds.has(candidate.id);
      if (isVisibleToTeam) {
        nextTarget = { lat: candidate.lat, lng: candidate.lng, name: candidate.name };
        break;
      }
    }

    const isFrozen = Boolean(gameStateData?.is_frozen);
    const isFinalUnlocked = Boolean(
      gameStateData?.is_final_unlocked ?? gameStateData?.sprint_final
    );

    const finalCheckpoint = allCheckpoints.find((cp) => cp.is_final);
    const regularValidatedCount = validatedScans.filter(
      (s) => s.checkpoints && !s.checkpoints.is_final
    ).length;

    const finalZone =
      isFinalUnlocked && finalCheckpoint
        ? {
            lat: finalCheckpoint.lat,
            lng: finalCheckpoint.lng,
            radius: getFinalZoneRadius(regularValidatedCount),
          }
        : null;

    return NextResponse.json({
      team,
      validatedScans,
      publicCheckpoints,
      revealedCheckpoints,
      nextTarget,
      finalZone,
      gameState: {
        is_frozen: isFrozen,
        is_final_unlocked: isFinalUnlocked,
      },
    });
  } catch {
    return NextResponse.json(
      { error: 'Erreur lors du chargement de la session équipe.' },
      { status: 500 }
    );
  }
}
