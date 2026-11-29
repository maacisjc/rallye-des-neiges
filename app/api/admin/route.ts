import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

function isAuthorized(req: Request): boolean {
  const expectedPin = process.env.NEXT_PUBLIC_ADMIN_PIN;
  if (!expectedPin) return false;
  const providedPin = req.headers.get('x-admin-pin');
  return providedPin === expectedPin;
}

export async function GET(req: Request) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: 'Code PIN administrateur invalide.' }, { status: 401 });
  }

  try {
    const [
      { data: checkpoints, error: cpErr },
      { data: teams, error: teamErr },
      { data: scans, error: scanErr },
      { data: gameState, error: gsErr },
    ] = await Promise.all([
      supabase.from('checkpoints').select('*').order('is_final', { ascending: true }).order('name'),
      supabase.from('teams').select('*').order('score', { ascending: false }).order('name'),
      supabase
        .from('scans')
        .select('id, scanned_at, distance_meters, team_id, checkpoint_id, teams(name), checkpoints(name, points)')
        .order('scanned_at', { ascending: false })
        .limit(25),
      supabase.from('game_state').select('*').limit(1).maybeSingle(),
    ]);

    if (cpErr) throw cpErr;
    if (teamErr) throw teamErr;
    if (scanErr) throw scanErr;

    return NextResponse.json({
      checkpoints: checkpoints || [],
      teams: teams || [],
      recentScans: scans || [],
      gameState: gameState || { id: 1, is_frozen: false, sprint_final: false },
      gameStateTableMissing: Boolean(gsErr),
    });
  } catch {
    return NextResponse.json({ error: 'Erreur lors du chargement des données admin.' }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: 'Code PIN administrateur invalide.' }, { status: 401 });
  }

  try {
    const body = await req.json();

    if (body.action === 'calibrate') {
      const { checkpointId, lat, lng } = body;
      if (!checkpointId || lat == null || lng == null) {
        return NextResponse.json({ error: 'Paramètres de calibrage manquants.' }, { status: 400 });
      }

      const { data, error } = await supabase
        .from('checkpoints')
        .update({ lat, lng })
        .eq('id', checkpointId)
        .select()
        .single();

      if (error) throw error;
      return NextResponse.json({ success: true, checkpoint: data });
    }

    if (body.action === 'toggle_game_state') {
      const updates: { is_frozen?: boolean; sprint_final?: boolean; updated_at: string } = {
        updated_at: new Date().toISOString(),
      };
      if (typeof body.is_frozen === 'boolean') updates.is_frozen = body.is_frozen;
      if (typeof body.sprint_final === 'boolean') updates.sprint_final = body.sprint_final;

      const { data: existing } = await supabase
        .from('game_state')
        .select('id')
        .limit(1)
        .maybeSingle();

      const targetId = existing?.id ?? 1;
      const { data, error } = await supabase
        .from('game_state')
        .upsert({ id: targetId, ...updates })
        .select()
        .single();

      if (error) {
        return NextResponse.json(
          { error: 'Table game_state absente ou inaccessible dans Supabase.' },
          { status: 500 }
        );
      }

      return NextResponse.json({ success: true, gameState: data });
    }

    return NextResponse.json({ error: 'Action non reconnue.' }, { status: 400 });
  } catch {
    return NextResponse.json({ error: 'Erreur serveur lors de la mise à jour.' }, { status: 500 });
  }
}
