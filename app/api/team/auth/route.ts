import { NextResponse } from 'next/server';
import {
  TEAM_COOKIE_NAME,
  checkLoginRateLimit,
  createTeamSessionToken,
  escapeLikePattern,
  getClientIp,
  getServiceSupabase,
  getSessionCookieOptions,
  hashPassword,
  isSameOriginRequest,
  resetLoginRateLimit,
  verifyPassword,
} from '@/lib/server-supabase';

function setSessionCookie(req: Request, res: NextResponse, teamId: string) {
  res.cookies.set(
    TEAM_COOKIE_NAME,
    createTeamSessionToken(teamId),
    getSessionCookieOptions(req, 60 * 60 * 24 * 7)
  );
}

export async function POST(req: Request) {
  if (!isSameOriginRequest(req)) {
    return NextResponse.json({ error: 'Requête cross-origin refusée.' }, { status: 403 });
  }

  try {
    const body = await req.json();
    const mode = body.mode === 'register' ? 'register' : 'login';
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (name.length < 2 || name.length > 40) {
      return NextResponse.json(
        { error: "Le nom d'équipe doit contenir entre 2 et 40 caractères." },
        { status: 400 }
      );
    }

    if (password.length > 128) {
      return NextResponse.json(
        { error: 'Le mot de passe ne peut pas dépasser 128 caractères.' },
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

    const ip = getClientIp(req);
    const ipLimit = checkLoginRateLimit(`team-ip:${ip}`, 25, 5 * 60 * 1000);
    if (!ipLimit.allowed) {
      return NextResponse.json(
        { error: 'Trop de tentatives. Réessaie dans quelques minutes.' },
        { status: 429, headers: { 'Retry-After': String(ipLimit.retryAfterSec) } }
      );
    }

    const accountRateKey = `team:${ip}:${name.toLowerCase()}`;
    const accountLimit = checkLoginRateLimit(accountRateKey, 10, 5 * 60 * 1000);
    if (!accountLimit.allowed) {
      return NextResponse.json(
        { error: 'Trop de tentatives pour cette équipe. Réessaie plus tard.' },
        { status: 429, headers: { 'Retry-After': String(accountLimit.retryAfterSec) } }
      );
    }

    const supabase = getServiceSupabase();

    if (mode === 'register') {
      // Vérification côté serveur de l'ouverture des inscriptions (en complément de la policy RLS)
      const { data: settingsRow, error: settingsErr } = await supabase
        .from('game_settings')
        .select('registrations_open')
        .eq('id', 1)
        .maybeSingle();

      if (
        !settingsErr &&
        settingsRow &&
        (settingsRow as { registrations_open?: boolean }).registrations_open === false
      ) {
        return NextResponse.json(
          { error: "Les inscriptions sont actuellement fermées par l'organisation." },
          { status: 403 }
        );
      }

      const escapedName = escapeLikePattern(name);
      const { data: existing } = await supabase
        .from('teams')
        .select('id')
        .ilike('name', escapedName)
        .maybeSingle();

      if (existing) {
        return NextResponse.json(
          { error: "Ce nom d'équipe existe déjà. Choisis un autre nom ou connecte-toi." },
          { status: 409 }
        );
      }

      const passwordHash = hashPassword(password);
      let insertRes = await supabase
        .from('teams')
        .insert({
          name,
          password: passwordHash,
          current_step: 0,
          beacon_order: [],
          is_test: false,
        })
        .select('id, name')
        .single();

      // Compatibilité si la colonne is_test n'est pas encore ajoutée dans Supabase
      if (
        insertRes.error &&
        (insertRes.error.code === '42703' || insertRes.error.code === 'PGRST204')
      ) {
        insertRes = await supabase
          .from('teams')
          .insert({
            name,
            password: passwordHash,
            current_step: 0,
            beacon_order: [],
          })
          .select('id, name')
          .single();
      }

      const { data: created, error: insertErr } = insertRes;

      if (insertErr || !created) {
        if (insertErr?.code === '23505') {
          return NextResponse.json(
            { error: "Ce nom d'équipe est déjà pris." },
            { status: 409 }
          );
        }
        if (insertErr?.code === '42501') {
          return NextResponse.json(
            { error: "Les inscriptions sont actuellement fermées par l'organisation." },
            { status: 403 }
          );
        }
        return NextResponse.json(
          { error: insertErr?.message || "Impossible de créer l'équipe." },
          { status: 500 }
        );
      }

      resetLoginRateLimit(accountRateKey);
      const res = NextResponse.json({ team: created }, { status: 201 });
      setSessionCookie(req, res, created.id);
      return res;
    }

    // Mode login
    const escapedName = escapeLikePattern(name);
    const { data: team, error: fetchErr } = await supabase
      .from('teams')
      .select('id, name, password')
      .ilike('name', escapedName)
      .maybeSingle();

    if (fetchErr || !team || !verifyPassword(password, team.password)) {
      return NextResponse.json(
        { error: "Nom d'équipe ou mot de passe incorrect." },
        { status: 401 }
      );
    }

    resetLoginRateLimit(accountRateKey);
    const res = NextResponse.json({ team: { id: team.id, name: team.name } });
    setSessionCookie(req, res, team.id);
    return res;
  } catch {
    return NextResponse.json({ error: 'Erreur serveur lors de la connexion.' }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  if (!isSameOriginRequest(req)) {
    return NextResponse.json({ error: 'Requête cross-origin refusée.' }, { status: 403 });
  }
  const res = NextResponse.json({ success: true });
  res.cookies.delete(TEAM_COOKIE_NAME);
  return res;
}
