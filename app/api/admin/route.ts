import { NextResponse } from 'next/server';
import { getServiceSupabase, isAdminAuthorized } from '@/lib/server-supabase';

function shuffleArray<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export async function GET(req: Request) {
  if (!isAdminAuthorized(req)) {
    return NextResponse.json({ error: 'Mot de passe admin invalide.' }, { status: 401 });
  }

  try {
    const supabase = getServiceSupabase();

    const [
      { data: beacons, error: bErr },
      { data: clues, error: cErr },
      { data: teams, error: tErr },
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
        .order('current_step', { ascending: false })
        .order('name', { ascending: true }),
    ]);

    if (bErr) throw bErr;
    if (cErr) throw cErr;
    if (tErr) throw tErr;

    return NextResponse.json({
      beacons: beacons || [],
      clues: clues || [],
      teams: teams || [],
    });
  } catch {
    return NextResponse.json(
      { error: 'Erreur lors du chargement des données admin (vérifie le schéma Supabase).' },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  if (!isAdminAuthorized(req)) {
    return NextResponse.json({ error: 'Mot de passe admin invalide.' }, { status: 401 });
  }

  try {
    const body = await req.json();
    const supabase = getServiceSupabase();

    if (body.action === 'verify_auth') {
      return NextResponse.json({ ok: true });
    }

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

      // Répartition uniforme au départ : cycles mélangés des X balises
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

      // Réinitialiser les scans et sauvegarder chaque parcours unique
      await supabase.from('scans').delete().in('team_id', teamIds);

      for (const item of updates) {
        const { error: updErr } = await supabase
          .from('teams')
          .update({
            beacon_order: item.beaconOrder,
            current_step: 0,
          })
          .eq('id', item.teamId);
        if (updErr) throw updErr;
      }

      return NextResponse.json({
        success: true,
        teamsCount: teamIds.length,
        beaconsCount: beaconIds.length,
      });
    }

    return NextResponse.json({ error: 'Action non reconnue.' }, { status: 400 });
  } catch {
    return NextResponse.json({ error: 'Erreur serveur admin.' }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  if (!isAdminAuthorized(req)) {
    return NextResponse.json({ error: 'Mot de passe admin invalide.' }, { status: 401 });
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
      const tempStep = 999999;

      // Échange atomique en 3 étapes pour respecter UNIQUE(step_number) et CHECK (>= 1)
      const { error: e1 } = await supabase
        .from('clues')
        .update({ step_number: tempStep })
        .eq('id', current.id);
      if (e1) throw e1;

      const { error: e2 } = await supabase
        .from('clues')
        .update({ step_number: current.step_number })
        .eq('id', neighbor.id);
      if (e2) throw e2;

      const { error: e3 } = await supabase
        .from('clues')
        .update({ step_number: neighbor.step_number })
        .eq('id', current.id);
      if (e3) throw e3;

      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: 'Action PATCH non reconnue.' }, { status: 400 });
  } catch {
    return NextResponse.json({ error: 'Erreur lors de la mise à jour.' }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  if (!isAdminAuthorized(req)) {
    return NextResponse.json({ error: 'Mot de passe admin invalide.' }, { status: 401 });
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
      const { error } = await supabase.from('beacons').delete().eq('id', id);
      if (error) throw error;

      // Retirer la balise supprimée des beacon_order existants et ajuster current_step
      const { data: teams } = await supabase
        .from('teams')
        .select('id, current_step, beacon_order');

      for (const t of teams || []) {
        const order = (t.beacon_order as string[]) || [];
        const removedIndex = order.indexOf(id);
        if (removedIndex !== -1) {
          const nextOrder = order.filter((bid) => bid !== id);
          const nextStep =
            removedIndex < Number(t.current_step || 0)
              ? Math.max(0, Number(t.current_step) - 1)
              : Math.min(Number(t.current_step || 0), nextOrder.length);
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

      // Ré-indexer les indices restants de 1 à N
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
      const { error } = await supabase.from('teams').delete().eq('id', id);
      if (error) throw error;
      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: 'Type non supporté.' }, { status: 400 });
  } catch {
    return NextResponse.json({ error: 'Erreur lors de la suppression.' }, { status: 500 });
  }
}
