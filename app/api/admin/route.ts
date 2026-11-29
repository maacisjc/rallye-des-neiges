import { NextResponse } from 'next/server';
import { randomBytes } from 'node:crypto';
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

function generateToken(): string {
  return randomBytes(5).toString('hex');
}

function generateBackupCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

function generateCheckpointId(): string {
  return `CP_${randomBytes(3).toString('hex').toUpperCase()}`;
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
      { error: visColErr },
    ] = await Promise.all([
      supabase.from('checkpoints').select('*').order('is_final', { ascending: true }).order('name'),
      supabase.from('teams').select('*').order('score', { ascending: false }).order('name'),
      supabase
        .from('scans')
        .select('id, scanned_at, distance_meters, team_id, checkpoint_id, teams(name), checkpoints(name, points)')
        .order('scanned_at', { ascending: false })
        .limit(25),
      supabase.from('game_state').select('*').limit(1).maybeSingle(),
      supabase.from('checkpoints').select('is_public, reveals_checkpoint_id').limit(1),
    ]);

    if (cpErr) throw cpErr;
    if (teamErr) throw teamErr;
    if (scanErr) throw scanErr;

    return NextResponse.json({
      checkpoints: checkpoints || [],
      teams: teams || [],
      recentScans: scans || [],
      gameState: {
        id: gameState?.id ?? 1,
        is_frozen: Boolean(gameState?.is_frozen),
        is_final_unlocked: Boolean(gameState?.is_final_unlocked ?? gameState?.sprint_final),
      },
      gameStateTableMissing: Boolean(gsErr),
      visibilityColumnsMissing: Boolean(visColErr),
    });
  } catch {
    return NextResponse.json({ error: 'Erreur lors du chargement des données admin.' }, { status: 500 });
  }
}

export async function POST(req: Request) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: 'Code PIN administrateur invalide.' }, { status: 401 });
  }

  try {
    const body = await req.json();
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const lat = Number(body.lat);
    const lng = Number(body.lng);
    const points = Number(body.points ?? 100);

    if (!name || Number.isNaN(lat) || Number.isNaN(lng)) {
      return NextResponse.json(
        { error: 'Nom, latitude et longitude valides requis.' },
        { status: 400 }
      );
    }

    const id = (typeof body.id === 'string' && body.id.trim()) || generateCheckpointId();
    const secret_token =
      (typeof body.secret_token === 'string' && body.secret_token.trim()) || generateToken();
    const backup_code =
      (typeof body.backup_code === 'string' && body.backup_code.trim().toUpperCase()) ||
      generateBackupCode();

    const payload: Record<string, unknown> = {
      id,
      name,
      lat,
      lng,
      points: Number.isNaN(points) ? 100 : points,
      secret_token,
      backup_code,
      clue_text: typeof body.clue_text === 'string' ? body.clue_text.trim() : '',
      is_final: Boolean(body.is_final),
      is_public: Boolean(body.is_public),
      reveals_checkpoint_id:
        typeof body.reveals_checkpoint_id === 'string' && body.reveals_checkpoint_id.trim()
          ? body.reveals_checkpoint_id.trim()
          : null,
    };

    const { data, error } = await supabase
      .from('checkpoints')
      .insert(payload)
      .select()
      .single();

    if (error) {
      if (error.code === '42703' || error.code === 'PGRST204') {
        return NextResponse.json(
          {
            error:
              'Colonnes is_public / reveals_checkpoint_id absentes dans Supabase. Exécute le SQL de migration affiché en haut de la page.',
          },
          { status: 400 }
        );
      }
      if (error.code === '23505') {
        return NextResponse.json(
          { error: 'Une balise avec cet ID ou code existe déjà.' },
          { status: 409 }
        );
      }
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    return NextResponse.json({ success: true, checkpoint: data }, { status: 201 });
  } catch {
    return NextResponse.json({ error: 'Erreur lors de la création de la balise.' }, { status: 500 });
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

    if (body.action === 'update_checkpoint') {
      const { checkpointId } = body;
      if (!checkpointId) {
        return NextResponse.json({ error: 'checkpointId manquant.' }, { status: 400 });
      }

      if (body.reveals_checkpoint_id && body.reveals_checkpoint_id === checkpointId) {
        return NextResponse.json(
          { error: 'Une balise ne peut pas se révéler elle-même.' },
          { status: 400 }
        );
      }

      const updates: Record<string, unknown> = {};
      if (typeof body.name === 'string') updates.name = body.name.trim();
      if (body.lat != null && !Number.isNaN(Number(body.lat))) updates.lat = Number(body.lat);
      if (body.lng != null && !Number.isNaN(Number(body.lng))) updates.lng = Number(body.lng);
      if (body.points != null && !Number.isNaN(Number(body.points))) updates.points = Number(body.points);
      if (typeof body.clue_text === 'string') updates.clue_text = body.clue_text.trim();
      if (typeof body.backup_code === 'string') updates.backup_code = body.backup_code.trim().toUpperCase();
      if (typeof body.is_final === 'boolean') updates.is_final = body.is_final;
      if (typeof body.is_public === 'boolean') updates.is_public = body.is_public;
      if ('reveals_checkpoint_id' in body) {
        updates.reveals_checkpoint_id =
          typeof body.reveals_checkpoint_id === 'string' && body.reveals_checkpoint_id.trim()
            ? body.reveals_checkpoint_id.trim()
            : null;
      }

      const { data, error } = await supabase
        .from('checkpoints')
        .update(updates)
        .eq('id', checkpointId)
        .select()
        .single();

      if (error) {
        if (error.code === '42703' || error.code === 'PGRST204') {
          return NextResponse.json(
            {
              error:
                'Colonnes is_public / reveals_checkpoint_id absentes dans Supabase. Exécute le SQL de migration affiché en haut de la page.',
            },
            { status: 400 }
          );
        }
        return NextResponse.json({ error: error.message }, { status: 400 });
      }

      return NextResponse.json({ success: true, checkpoint: data });
    }

    if (body.action === 'toggle_game_state') {
      const updates: { is_frozen?: boolean; is_final_unlocked?: boolean; updated_at: string } = {
        updated_at: new Date().toISOString(),
      };
      if (typeof body.is_frozen === 'boolean') updates.is_frozen = body.is_frozen;
      if (typeof body.is_final_unlocked === 'boolean') {
        updates.is_final_unlocked = body.is_final_unlocked;
      }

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
          { error: 'Impossible de mettre à jour game_state dans Supabase.' },
          { status: 500 }
        );
      }

      return NextResponse.json({
        success: true,
        gameState: {
          id: data.id,
          is_frozen: Boolean(data.is_frozen),
          is_final_unlocked: Boolean(data.is_final_unlocked ?? data.sprint_final),
        },
      });
    }

    return NextResponse.json({ error: 'Action non reconnue.' }, { status: 400 });
  } catch {
    return NextResponse.json({ error: 'Erreur serveur lors de la mise à jour.' }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: 'Code PIN administrateur invalide.' }, { status: 401 });
  }

  try {
    const { searchParams } = new URL(req.url);
    const checkpointId = searchParams.get('id');
    if (!checkpointId) {
      return NextResponse.json({ error: 'ID de balise manquant.' }, { status: 400 });
    }

    // Détacher d'éventuelles balises pointant vers celle-ci (sans échouer si la colonne n'existe pas)
    await supabase
      .from('checkpoints')
      .update({ reveals_checkpoint_id: null })
      .eq('reveals_checkpoint_id', checkpointId);

    const { error } = await supabase.from('checkpoints').delete().eq('id', checkpointId);
    if (error) {
      return NextResponse.json(
        { error: `Suppression impossible (${error.message}).` },
        { status: 400 }
      );
    }

    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json({ error: 'Erreur lors de la suppression.' }, { status: 500 });
  }
}
