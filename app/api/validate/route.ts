import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { getDistanceMeters } from '@/lib/geo';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

const MAX_RADIUS_METERS = 75;

export async function POST(req: Request) {
  try {
    const { teamId, checkpointId, token, backupCode, lat, lng, offlineTimestamp } = await req.json();

    if (!teamId || lat == null || lng == null) {
      return NextResponse.json({ error: 'Données manquantes ou GPS désactivé.' }, { status: 400 });
    }

    // Vérifier le Freeze de midi
    const { data: gameState } = await supabase
      .from('game_state')
      .select('is_frozen')
      .limit(1)
      .maybeSingle();

    if (gameState?.is_frozen) {
      return NextResponse.json(
        { error: '⏸️ Freeze de midi en cours ! Les validations sont temporairement suspendues.' },
        { status: 423 }
      );
    }

    let query = supabase.from('checkpoints').select('*');
    if (backupCode) {
      query = query.eq('backup_code', backupCode.toUpperCase().trim());
    } else {
      query = query.eq('id', checkpointId).eq('secret_token', token);
    }

    const { data: checkpoint, error: cpError } = await query.single();
    if (cpError || !checkpoint) {
      return NextResponse.json({ error: 'Balise invalide ou lien corrompu.' }, { status: 403 });
    }

    const distance = getDistanceMeters(lat, lng, checkpoint.lat, checkpoint.lng);
    if (distance > MAX_RADIUS_METERS) {
      return NextResponse.json(
        {
          error: `Trop loin de la balise (${distance}m). Rapproche-toi à moins de ${MAX_RADIUS_METERS}m !`,
        },
        { status: 403 }
      );
    }

    const { error: insertError } = await supabase.from('scans').insert({
      team_id: teamId,
      checkpoint_id: checkpoint.id,
      client_lat: lat,
      client_lng: lng,
      distance_meters: distance,
      scanned_at: offlineTimestamp || new Date().toISOString(),
    });

    if (insertError) {
      if (insertError.code === '23505') {
        return NextResponse.json({ error: 'Balise déjà validée par ton équipe !' }, { status: 409 });
      }
      throw insertError;
    }

    await supabase.rpc('increment_score', { row_id: teamId, x: checkpoint.points });

    let revealedCheckpoint: {
      id: string;
      name: string;
      lat: number;
      lng: number;
      points: number;
      is_final: boolean;
    } | null = null;

    if (checkpoint.reveals_checkpoint_id) {
      const { data: targetCp } = await supabase
        .from('checkpoints')
        .select('id, name, lat, lng, points, is_final')
        .eq('id', checkpoint.reveals_checkpoint_id)
        .maybeSingle();

      if (targetCp) {
        revealedCheckpoint = targetCp;
      }
    }

    return NextResponse.json({
      success: true,
      checkpointName: checkpoint.name,
      points: checkpoint.points,
      clue: checkpoint.clue_text,
      isFinal: checkpoint.is_final,
      revealedCheckpoint,
    });
  } catch {
    return NextResponse.json({ error: 'Erreur serveur lors de la validation.' }, { status: 500 });
  }
}