import { NextResponse } from 'next/server';
import { getServiceSupabase, readCookieValue } from '@/lib/server-supabase';
import type { PublicBeacon } from '@/lib/types';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    const teamId =
      (typeof body.teamId === 'string' && body.teamId.trim()) ||
      readCookieValue(req, 'rallye_team_id');

    if (!teamId) {
      return NextResponse.json(
        { error: "Connecte-toi à ton équipe avant de scanner une balise.", requireAuth: true },
        { status: 401 }
      );
    }

    if (!token || !UUID_REGEX.test(token)) {
      return NextResponse.json(
        { error: 'Token de balise invalide ou corrompu.' },
        { status: 400 }
      );
    }

    const supabase = getServiceSupabase();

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
        {
          error:
            "Aucun parcours n'a encore été généré pour ton équipe. Patiente jusqu'au lancement par l'organisateur.",
        },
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

    // Vérification stricte de l'ordre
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

    const nextStep = currentStep + 1;

    // Mise à jour atomique pour éviter les doubles validations concurrentes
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
      scanned_at: new Date().toISOString(),
    });

    if (scanInsertErr && scanInsertErr.code !== '23505') {
      throw scanInsertErr;
    }

    // Récupérer l'indice global correspondant au rang nextStep (indépendant de la balise)
    const { data: clue } = await supabase
      .from('clues')
      .select('step_number, content')
      .eq('step_number', nextStep)
      .maybeSingle();

    // Révéler la balise suivante s'il reste des étapes
    let nextBeacon: PublicBeacon | null = null;
    const isCompleted = nextStep >= beaconOrder.length;
    if (!isCompleted) {
      const nextId = beaconOrder[nextStep];
      const { data: nb } = await supabase
        .from('beacons')
        .select('id, name, latitude, longitude')
        .eq('id', nextId)
        .maybeSingle();
      if (nb) {
        nextBeacon = nb as PublicBeacon;
      }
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
