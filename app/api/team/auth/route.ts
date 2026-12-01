import { NextResponse } from 'next/server';
import {
  TEAM_COOKIE_NAME,
  createTeamSessionToken,
  getServiceSupabase,
  hashPassword,
  verifyPassword,
} from '@/lib/server-supabase';

function setSessionCookie(res: NextResponse, teamId: string) {
  res.cookies.set(TEAM_COOKIE_NAME, createTeamSessionToken(teamId), {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 60 * 60 * 24 * 7,
  });
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const mode = body.mode === 'register' ? 'register' : 'login';
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (name.length < 2) {
      return NextResponse.json(
        { error: "Le nom d'équipe doit contenir au moins 2 caractères." },
        { status: 400 }
      );
    }

    if (mode === 'register' && password.length < 4) {
      return NextResponse.json(
        { error: 'Le mot de passe doit contenir au moins 4 caractères.' },
        { status: 400 }
      );
    }

    if (mode === 'login' && password.length < 2) {
      return NextResponse.json(
        { error: 'Mot de passe invalide.' },
        { status: 400 }
      );
    }

    const supabase = getServiceSupabase();

    if (mode === 'register') {
      const { data: existing } = await supabase
        .from('teams')
        .select('id')
        .ilike('name', name)
        .maybeSingle();

      if (existing) {
        return NextResponse.json(
          { error: "Ce nom d'équipe existe déjà. Choisis un autre nom ou connecte-toi." },
          { status: 409 }
        );
      }

      const { data: created, error: insertErr } = await supabase
        .from('teams')
        .insert({
          name,
          password: hashPassword(password),
          current_step: 0,
          beacon_order: [],
        })
        .select('id, name')
        .single();

      if (insertErr || !created) {
        if (insertErr?.code === '23505') {
          return NextResponse.json(
            { error: "Ce nom d'équipe est déjà pris." },
            { status: 409 }
          );
        }
        return NextResponse.json(
          { error: insertErr?.message || "Impossible de créer l'équipe." },
          { status: 500 }
        );
      }

      const res = NextResponse.json({ team: created }, { status: 201 });
      setSessionCookie(res, created.id);
      return res;
    }

    // Mode login
    const { data: team, error: fetchErr } = await supabase
      .from('teams')
      .select('id, name, password')
      .ilike('name', name)
      .maybeSingle();

    if (fetchErr || !team || !verifyPassword(password, team.password)) {
      return NextResponse.json(
        { error: "Nom d'équipe ou mot de passe incorrect." },
        { status: 401 }
      );
    }

    const res = NextResponse.json({ team: { id: team.id, name: team.name } });
    setSessionCookie(res, team.id);
    return res;
  } catch {
    return NextResponse.json({ error: 'Erreur serveur lors de la connexion.' }, { status: 500 });
  }
}

export async function DELETE() {
  const res = NextResponse.json({ success: true });
  res.cookies.delete(TEAM_COOKIE_NAME);
  return res;
}
