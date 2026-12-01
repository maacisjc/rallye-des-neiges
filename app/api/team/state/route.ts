import { NextResponse } from 'next/server';
import {
  TEAM_COOKIE_NAME,
  getAuthenticatedTeamId,
  getServiceSupabase,
} from '@/lib/server-supabase';
import type { PublicBeacon, UnlockedClue, ValidatedBeacon } from '@/lib/types';

export async function GET(req: Request) {
  // Sécurité anti-IDOR : on lit UNIQUEMENT le cookie HttpOnly signé HMAC, jamais un query param client
  const teamId = getAuthenticatedTeamId(req);

  if (!teamId) {
    return NextResponse.json({ error: 'Aucune équipe connectée.' }, { status: 401 });
  }

  try {
    const supabase = getServiceSupabase();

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

    // Seule la balise correspondant à l'étape courante (current_step) est exposée
    let activeBeacon: PublicBeacon | null = null;
    if (currentStep < totalSteps) {
      const activeId = beaconOrder[currentStep];
      activeBeacon = beaconMap.get(activeId) || null;
    }

    // Balises déjà validées (étapes 1..currentStep)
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

    // Indices débloqués : strictement ceux dont step_number <= currentStep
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
    });
  } catch {
    return NextResponse.json(
      { error: "Impossible de charger l'état de l'équipe." },
      { status: 500 }
    );
  }
}
