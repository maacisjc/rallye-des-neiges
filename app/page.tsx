'use client';

import { useCallback, useEffect, useState, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import dynamic from 'next/dynamic';
import type { TeamStateResponse } from '@/lib/types';

const SkiMap = dynamic(() => import('@/components/SkiMap'), { ssr: false });

type OfflineScanItem = {
  token: string;
  scannedAt: string;
};

function HomeContent() {
  const searchParams = useSearchParams();
  const router = useRouter();

  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [teamName, setTeamName] = useState('');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState('');
  const [submittingAuth, setSubmittingAuth] = useState(false);

  const [loading, setLoading] = useState(true);
  const [teamState, setTeamState] = useState<TeamStateResponse | null>(null);
  const [pendingOfflineCount, setPendingOfflineCount] = useState(0);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);

  // Accès Admin discret
  const [showAdminForm, setShowAdminForm] = useState(false);
  const [adminPassword, setAdminPassword] = useState('');
  const [adminError, setAdminError] = useState('');
  const [checkingAdmin, setCheckingAdmin] = useState(false);

  const loadTeamState = useCallback(async () => {
    try {
      const res = await fetch('/api/team/state', { cache: 'no-store' });
      if (!res.ok) {
        if (res.status === 401 || res.status === 404) {
          setTeamState(null);
        }
        return;
      }
      const data = (await res.json()) as TeamStateResponse;
      setTeamState(data);
    } finally {
      setLoading(false);
    }
  }, []);

  const syncOfflineScans = useCallback(async () => {
    const raw = localStorage.getItem('rallye_offline_scans');
    if (!raw) {
      setPendingOfflineCount(0);
      return;
    }

    let queue: OfflineScanItem[] = [];
    try {
      queue = JSON.parse(raw) as OfflineScanItem[];
    } catch {
      localStorage.removeItem('rallye_offline_scans');
      setPendingOfflineCount(0);
      return;
    }

    if (queue.length === 0) {
      setPendingOfflineCount(0);
      return;
    }

    const remaining: OfflineScanItem[] = [];
    let syncedCount = 0;

    for (const item of queue) {
      try {
        const res = await fetch('/api/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: item.token, scannedAt: item.scannedAt }),
        });
        if (res.ok) {
          syncedCount++;
        } else if (res.status >= 500 || res.status === 401) {
          remaining.push(item);
        }
      } catch {
        remaining.push(item);
      }
    }

    localStorage.setItem('rallye_offline_scans', JSON.stringify(remaining));
    setPendingOfflineCount(remaining.length);
    if (syncedCount > 0) {
      setSyncMsg(`📶 ${syncedCount} scan(s) hors-ligne synchronisé(s) !`);
      await loadTeamState();
    }
  }, [loadTeamState]);

  useEffect(() => {
    let active = true;
    (async () => {
      await Promise.resolve();
      if (!active) return;
      await loadTeamState();
      await syncOfflineScans();
    })();

    const onOnline = () => {
      void syncOfflineScans();
    };
    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        void loadTeamState();
      }
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);

    return () => {
      active = false;
      window.removeEventListener('online', onOnline);
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, [loadTeamState, syncOfflineScans]);

  const handleTeamAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    setSubmittingAuth(true);

    try {
      const res = await fetch('/api/team/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: authMode,
          name: teamName.trim(),
          password,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAuthError(data.error || 'Connexion impossible.');
        return;
      }

      const redirect = searchParams.get('redirect');
      if (redirect && redirect.startsWith('/')) {
        router.push(redirect);
        return;
      }

      setLoading(true);
      await loadTeamState();
      await syncOfflineScans();
    } catch {
      setAuthError('Erreur réseau. Réessaie.');
    } finally {
      setSubmittingAuth(false);
    }
  };

  const handleLogout = async () => {
    await fetch('/api/team/auth', { method: 'DELETE' });
    setTeamState(null);
    setTeamName('');
    setPassword('');
  };

  const handleAdminLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAdminError('');
    setCheckingAdmin(true);

    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'login', password: adminPassword }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setAdminError(data.error || 'Mot de passe admin incorrect.');
        return;
      }

      router.push('/admin');
    } catch {
      setAdminError('Erreur réseau lors de la connexion admin.');
    } finally {
      setCheckingAdmin(false);
    }
  };

  const AdminAccessSection = (
    <section className="mt-8 pt-6 border-t border-slate-800/70">
      {!showAdminForm ? (
        <div className="text-center">
          <button
            type="button"
            onClick={() => setShowAdminForm(true)}
            className="text-xs text-slate-500 hover:text-slate-300 transition"
          >
            Accès Admin
          </button>
        </div>
      ) : (
        <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Accès Admin
            </h2>
            <button
              type="button"
              onClick={() => {
                setShowAdminForm(false);
                setAdminError('');
              }}
              className="text-xs text-slate-500 hover:text-white"
            >
              ✕
            </button>
          </div>
          <form onSubmit={handleAdminLogin} className="flex gap-2">
            <input
              type="password"
              required
              value={adminPassword}
              onChange={(e) => setAdminPassword(e.target.value)}
              placeholder="Mot de passe admin"
              className="flex-1 px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm focus:border-blue-500 outline-none"
            />
            <button
              type="submit"
              disabled={checkingAdmin}
              className="px-4 py-2 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 rounded-xl text-xs font-semibold transition"
            >
              {checkingAdmin ? '...' : 'Connexion Admin'}
            </button>
          </form>
          {adminError && <p className="text-xs text-red-400">{adminError}</p>}
        </div>
      )}
    </section>
  );

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex items-center justify-center">
        Chargement...
      </div>
    );
  }

  // ÉCRAN CONNEXION / INSCRIPTION ÉQUIPE
  if (!teamState) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex flex-col justify-center p-6">
        <div className="max-w-sm w-full mx-auto">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-xl">
            <div className="text-center mb-6">
              <span className="text-3xl">🎿🍺</span>
              <h1 className="text-2xl font-bold mt-2">Rallye des Neiges</h1>
              <p className="text-slate-400 text-sm">San Sicario — Chasse au Fût CSE</p>
            </div>

            <div className="grid grid-cols-2 gap-1.5 bg-slate-950 p-1 rounded-xl border border-slate-800 mb-5">
              <button
                type="button"
                onClick={() => {
                  setAuthMode('login');
                  setAuthError('');
                }}
                className={`py-2 rounded-lg text-xs font-semibold transition ${
                  authMode === 'login'
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                Se connecter
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthMode('register');
                  setAuthError('');
                }}
                className={`py-2 rounded-lg text-xs font-semibold transition ${
                  authMode === 'register'
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                Créer une équipe
              </button>
            </div>

            <form onSubmit={handleTeamAuth} className="space-y-4">
              <div>
                <label className="block text-xs uppercase text-slate-400 mb-1">
                  Nom d&apos;équipe
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  value={teamName}
                  onChange={(e) => setTeamName(e.target.value)}
                  placeholder="Ex: Les Bronzés"
                  className="w-full px-4 py-3 rounded-xl bg-slate-950 border border-slate-800 focus:border-blue-500 outline-none"
                />
              </div>
              <div>
                <label className="block text-xs uppercase text-slate-400 mb-1">
                  Mot de passe {authMode === 'register' ? '(4 caractères min.)' : ''}
                </label>
                <input
                  type="password"
                  required
                  minLength={authMode === 'register' ? 4 : 2}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full px-4 py-3 rounded-xl bg-slate-950 border border-slate-800 focus:border-blue-500 outline-none"
                />
              </div>

              {authError && <p className="text-red-400 text-sm">{authError}</p>}

              <button
                type="submit"
                disabled={submittingAuth}
                className={`w-full py-3 rounded-xl font-bold transition disabled:opacity-50 ${
                  authMode === 'register'
                    ? 'bg-emerald-600 hover:bg-emerald-500'
                    : 'bg-blue-600 hover:bg-blue-500'
                }`}
              >
                {submittingAuth
                  ? 'Chargement...'
                  : authMode === 'register'
                    ? 'Créer et rejoindre la course'
                    : 'Rejoindre la course'}
              </button>
            </form>
          </div>

          {AdminAccessSection}
        </div>
      </div>
    );
  }

  const { team, activeBeacon, validatedBeacons, unlockedClues, isCompleted } = teamState;
  const activeHasCoords =
    activeBeacon &&
    typeof activeBeacon.latitude === 'number' &&
    typeof activeBeacon.longitude === 'number';

  return (
    <div className="min-h-screen bg-slate-950 text-white pb-12">
      <header className="bg-slate-900 border-b border-slate-800 px-5 py-4 flex justify-between items-center sticky top-0 z-20">
        <div>
          <h1 className="font-bold text-lg leading-tight">{team.name}</h1>
          <p className="text-xs text-slate-400">
            Progression : {team.current_step} / {team.total_steps} balise(s)
          </p>
        </div>
        <div className="bg-blue-500/15 border border-blue-500/40 px-3 py-1.5 rounded-xl text-blue-300 text-sm font-bold">
          {team.total_steps > 0
            ? `${Math.round((team.current_step / team.total_steps) * 100)}%`
            : 'En attente'}
        </div>
      </header>

      <main className="max-w-md mx-auto p-4 space-y-6">
        {syncMsg && (
          <div className="bg-emerald-500/15 border border-emerald-500/40 rounded-2xl p-3 text-xs text-emerald-200 flex justify-between items-center">
            <span>{syncMsg}</span>
            <button type="button" onClick={() => setSyncMsg(null)} className="text-emerald-400">
              ✕
            </button>
          </div>
        )}

        {pendingOfflineCount > 0 && (
          <div className="bg-amber-500/15 border border-amber-500/40 rounded-2xl p-3 text-xs text-amber-200 flex items-center justify-between gap-2">
            <span>📶 {pendingOfflineCount} scan(s) en attente de réseau 4G...</span>
            <button
              type="button"
              onClick={() => void syncOfflineScans()}
              className="px-2.5 py-1 bg-amber-500/25 rounded-lg font-semibold"
            >
              Synchroniser
            </button>
          </div>
        )}

        {/* Objectif actuel */}
        <section>
          {team.total_steps === 0 ? (
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 text-sm text-slate-300">
              ⏳ <strong>Parcours en attente :</strong> l&apos;organisateur n&apos;a pas encore
              généré les parcours des équipes.
            </div>
          ) : isCompleted ? (
            <div className="bg-emerald-500/15 border border-emerald-500/40 rounded-2xl p-4 text-sm text-emerald-200">
              🏁 <strong>Parcours terminé !</strong> Vous avez validé toutes les balises (
              {team.total_steps}/{team.total_steps}). Utilisez vos indices ci-dessous pour trouver
              le fût !
            </div>
          ) : activeBeacon ? (
            <div className="bg-orange-500/15 border border-orange-500/40 rounded-2xl p-4 space-y-1">
              <p className="text-xs uppercase tracking-wider text-orange-300 font-semibold">
                🎯 Objectif actuel (Étape {team.current_step + 1} / {team.total_steps})
              </p>
              <p className="text-base font-bold text-white">{activeBeacon.name}</p>
              {activeHasCoords ? (
                <p className="text-xs font-mono text-orange-200">
                  GPS : {activeBeacon.latitude!.toFixed(5)}, {activeBeacon.longitude!.toFixed(5)}
                </p>
              ) : (
                <p className="text-xs text-amber-200">
                  ⏳ Coordonnées GPS en attente — approche ton téléphone de la puce NFC ou scanne le
                  QR Code sur place.
                </p>
              )}
            </div>
          ) : null}
        </section>

        {/* Carte Interactive */}
        <section>
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-xs uppercase tracking-wider text-slate-400 font-semibold">
              Carte du domaine (San Sicario)
            </h2>
            <button
              type="button"
              onClick={() => void loadTeamState()}
              className="text-xs text-blue-400 hover:text-blue-300"
            >
              🔄 Actualiser
            </button>
          </div>
          <SkiMap activeBeacon={activeBeacon} validatedBeacons={validatedBeacons} />
        </section>

        {/* Indices débloqués par étape */}
        <section className="space-y-3">
          <h2 className="text-xs uppercase tracking-wider text-slate-400 font-semibold">
            Indices débloqués ({unlockedClues.length})
          </h2>
          {unlockedClues.length === 0 ? (
            <div className="bg-slate-900/50 border border-slate-800/80 rounded-2xl p-5 text-center text-sm text-slate-400">
              Scanne ta 1ère balise (puce NFC ou QR Code) pour débloquer l&apos;Indice n°1 et
              révéler la balise suivante !
            </div>
          ) : (
            unlockedClues.map((clue) => (
              <div
                key={clue.step_number}
                className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-1"
              >
                <p className="text-xs font-semibold text-amber-400 uppercase tracking-wider">
                  Indice n°{clue.step_number}
                </p>
                <p className="text-sm text-slate-100">{clue.content}</p>
              </div>
            ))
          )}
        </section>

        {/* Balises validées */}
        {validatedBeacons.length > 0 && (
          <section className="space-y-2">
            <h2 className="text-xs uppercase tracking-wider text-slate-400 font-semibold">
              Balises validées ({validatedBeacons.length})
            </h2>
            <div className="bg-slate-900 border border-slate-800 rounded-2xl divide-y divide-slate-800">
              {validatedBeacons.map((b) => (
                <div key={b.id} className="px-4 py-2.5 flex items-center justify-between text-xs">
                  <span className="text-emerald-300 font-medium">
                    ✅ Étape {b.step_number} — {b.name}
                  </span>
                  {b.scanned_at && (
                    <span className="text-slate-500">
                      {new Date(b.scanned_at).toLocaleTimeString('fr-FR', {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}

        <div className="pt-2 text-center">
          <button
            type="button"
            onClick={handleLogout}
            className="text-xs text-slate-500 underline hover:text-slate-300"
          >
            Changer d&apos;équipe / Déconnexion
          </button>
        </div>

        {AdminAccessSection}
      </main>
    </div>
  );
}

export default function HomePage() {
  return (
    <Suspense
      fallback={<div className="min-h-screen bg-slate-950 text-white p-6">Chargement...</div>}
    >
      <HomeContent />
    </Suspense>
  );
}
