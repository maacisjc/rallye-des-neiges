import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { ADMIN_COOKIE_NAME, verifyAdminSessionToken } from '@/lib/server-supabase';

export function proxy(request: NextRequest) {
  const token = request.cookies.get(ADMIN_COOKIE_NAME)?.value ?? null;
  if (verifyAdminSessionToken(token)) {
    return NextResponse.next();
  }

  const accept = request.headers.get('accept') || '';
  if (accept.includes('application/json') && !accept.includes('text/html')) {
    return NextResponse.json(
      { error: 'Session admin requise.' },
      { status: 401 }
    );
  }

  const html = `<!DOCTYPE html>
<html lang="fr">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Accès refusé — Admin Rallye des Neiges</title>
    <style>
      body {
        margin: 0;
        min-height: 100vh;
        background: #020617;
        color: #f8fafc;
        font-family: system-ui, -apple-system, sans-serif;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 1.5rem;
      }
      .card {
        max-width: 26rem;
        width: 100%;
        background: #0f172a;
        border: 1px solid #1e293b;
        border-radius: 1rem;
        padding: 1.75rem;
        text-align: center;
      }
      h1 { font-size: 1.25rem; margin: 0 0 0.5rem; }
      p { color: #94a3b8; font-size: 0.9rem; margin: 0 0 1.25rem; line-height: 1.5; }
      a {
        display: inline-block;
        padding: 0.625rem 1.25rem;
        background: #2563eb;
        color: #fff;
        text-decoration: none;
        border-radius: 0.75rem;
        font-size: 0.875rem;
        font-weight: 600;
      }
      a:hover { background: #3b82f6; }
    </style>
  </head>
  <body>
    <main class="card">
      <h1>🔒 Accès refusé (401)</h1>
      <p>Cette fiche équipe est réservée aux organisateurs connectés avec une session admin valide.</p>
      <a href="/">Retour à l'accueil</a>
    </main>
  </body>
</html>`;

  return new NextResponse(html, {
    status: 401,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export const config = {
  matcher: ['/admin/teams/:path*'],
};
