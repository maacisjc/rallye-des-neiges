'use client';

import { useCallback, useEffect, useRef, useState, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import dynamic from 'next/dynamic';
import QrScannerModal from '@/components/QrScannerModal';
import { formatDistance, getDistanceMeters } from '@/lib/distance';
import type { TeamStateResponse } from '@/lib/types';

const SkiMap = dynamic(() => import('@/components/SkiMap'), { ssr: false });

type OfflineScanItem = {
  token: string;
  scannedAt: string;
  teamId?: string | null;
  geo?: {
    latitude: number | null;
    longitude: number | null;
    accuracy: number | null;
    status: string;
  };
};

const ACTIVE_TEAM_STORAGE_KEY = 'rallye_active_team_id';

function HomeContent() {
  const searchParams = useSearchParams();
  const router = useRouter();

  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [teamName, setTeamName] = useState('');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState('');
  const [submittingAuth, setSubmittingAuth] = useState(false);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [teamState, setTeamState] = useState<TeamStateResponse | null>(null);
  const [userPos, setUserPos] = useState<[number, number] | null>(null);
  const [pendingOfflineCount, setPendingOfflineCount] = useState(0);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const [showQrScanner, setShowQrScanner] = useState(false);

  const lastStateJsonRef = useRef<string | null>(null);
  const lastTeamStepRef = useRef<{ id: string; step: number } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Accès Admin discret
  const [showAdminForm, setShowAdminForm] = useState(false);
  const [adminNeedsSetup, setAdminNeedsSetup] = useState(false);
  const [adminPassword, setAdminPassword] = useState('');
  const [adminError, setAdminError] = useState('');
  const [checkingAdmin, setCheckingAdmin] = useState(false);

  const handlePositionChange = useCallback((pos: [number, number] | null) => {
    setUserPos(pos);
  }, []);

  const showTemporaryNotice = useCallback((msg: string) => {
    setSyncMsg(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setSyncMsg((current) => (current === msg ? null : current));
    }, 6000);
  }, []);

  const loadTeamState = useCallback(
    async (options?: { showSpinner?: boolean; notifyOnAdvance?: boolean }) => {
      const showSpinner = options?.showSpinner ?? false;
      const notifyOnAdvance = options?.notifyOnAdvance ?? false;
      if (showSpinner) setRefreshing(true);

      try {
        const res = await fetch('/api/team/state', {
          cache: 'no-store',
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) {
          if (res.status === 401 || res.status === 404) {
            lastStateJsonRef.current = null;
            lastTeamStepRef.current = null;
            try {
              localStorage.removeItem(ACTIVE_TEAM_STORAGE_KEY);
            } catch {
              // Ignore storage errors
            }
            setTeamState(null);
          }
          return;
        }

        const data = (await res.json()) as TeamStateResponse;
        try {
          localStorage.setItem(ACTIVE_TEAM_STORAGE_KEY, data.team.id);
        } catch {
          // Ignore storage errors
        }

        const nextJson = JSON.stringify(data);
        if (nextJson === lastStateJsonRef.current) {
          return;
        }

        const prev = lastTeamStepRef.current;
        if (
          notifyOnAdvance &&
          prev &&
          prev.id === data.team.id &&
          data.team.current_step > prev.step
        ) {
          showTemporaryNotice(
            `🎉 Étape ${data.team.current_step} validée par un coéquipier !`
          );
        }

        lastStateJsonRef.current = nextJson;
        lastTeamStepRef.current = { id: data.team.id, step: data.team.current_step };
        setTeamState(data);
      } catch {
        // Ignore transient network errors during background polling
      } finally {
        setLoading(false);
        if (showSpinner) setRefreshing(false);
      }
    },
    [showTemporaryNotice]
  );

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

    const activeTeamId =
      lastTeamStepRef.current?.id ?? localStorage.getItem(ACTIVE_TEAM_STORAGE_KEY);

    if (!activeTeamId) {
      setPendingOfflineCount(queue.filter((item) => !item.teamId).length);
      return;
    }

    const remaining: OfflineScanItem[] = [];
    let syncedCount = 0;
    const rejectedMessages: string[] = [];

    for (const item of queue) {
      if (item.teamId && item.teamId !== activeTeamId) {
        remaining.push(item);
        continue;
      }

      try {
        const res = await fetch('/api/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            token: item.token,
            scannedAt: item.scannedAt,
            geo: item.geo,
          }),
          signal: AbortSignal.timeout(8000),
        });
        if (res.ok) {
          syncedCount++;
        } else if (res.status >= 500 || res.status === 401) {
          remaining.push({ ...item, teamId: item.teamId ?? activeTeamId });
        } else {
          const errData = (await res.json().catch(() => ({}))) as { error?: string };
          if (errData.error) {
            rejectedMessages.push(errData.error);
          }
        }
      } catch {
        remaining.push({ ...item, teamId: item.teamId ?? activeTeamId });
      }
    }

    localStorage.setItem('rallye_offline_scans', JSON.stringify(remaining));
    const pendingForTeam = remaining.filter(
      (item) => !item.teamId || item.teamId === activeTeamId
    ).length;
    setPendingOfflineCount(pendingForTeam);

    if (syncedCount > 0) {
      showTemporaryNotice(`📶 ${syncedCount} scan(s) hors-ligne synchronisé(s) !`);
      await loadTeamState();
    } else if (rejectedMessages.length > 0) {
      showTemporaryNotice(`⚠️ Scan hors-ligne refusé : ${rejectedMessages[0]}`);
    }
  }, [loadTeamState, showTemporaryNotice]);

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
      if (!document.hidden) {
        void syncOfflineScans();
        void loadTeamState({ notifyOnAdvance: Boolean(lastTeamStepRef.current) });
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

  // Synchronisation automatique silencieuse toutes les 15s (inclut l'évolution de gameStatus)
  const activeTeamId = teamState?.team.id ?? null;
  const activeIsCompleted = teamState?.isCompleted ?? false;
  const activeGameStatus = teamState?.gameStatus ?? 'running';

  useEffect(() => {
    if (!activeTeamId || (activeIsCompleted && activeGameStatus === 'finished')) {
      return;
    }

    const intervalId = setInterval(() => {
      if (!document.hidden) {
        void loadTeamState({ notifyOnAdvance: true });
      }
    }, 15_000);

    return () => clearInterval(intervalId);
  }, [activeTeamId, activeIsCompleted, activeGameStatus, loadTeamState]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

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
      if (
        redirect &&
        redirect.startsWith('/') &&
        !redirect.startsWith('//') &&
        !redirect.startsWith('/\\')
      ) {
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
    lastStateJsonRef.current = null;
    lastTeamStepRef.current = null;
    try {
      localStorage.removeItem(ACTIVE_TEAM_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
    setSyncMsg(null);
    setTeamState(null);
    setTeamName('');
    setPassword('');
  };

  const openAdminForm = async () => {
    setShowAdminForm(true);
    setAdminError('');
    try {
      const res = await fetch('/api/admin?status=1', { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as { needsSetup?: boolean };
        setAdminNeedsSetup(Boolean(data.needsSetup));
      }
    } catch {
      // Ignore network errors
    }
  };

  const handleAdminLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAdminError('');
    setCheckingAdmin(true);

    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: adminNeedsSetup ? 'setup' : 'login',
          password: adminPassword,
        }),
      });

      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          needsSetup?: boolean;
        };
        if (typeof data.needsSetup === 'boolean') {
          setAdminNeedsSetup(data.needsSetup);
        }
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
    <section className="mt-8 pt-6 border-t-2 border-slate-200">
      {!showAdminForm ? (
        <div className="text-center">
          <button
            type="button"
            onClick={() => void openAdminForm()}
            className="text-xs font-semibold text-slate-500 hover:text-slate-900 py-2 px-4 transition"
          >
            Accès Admin
          </button>
        </div>
      ) : (
        <div className="bg-white border-2 border-slate-900 rounded-2xl p-4 space-y-3 shadow-sm">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
              {adminNeedsSetup ? 'Configuration initiale Admin' : 'Accès Admin'}
            </h2>
            <button
              type="button"
              onClick={() => {
                setShowAdminForm(false);
                setAdminError('');
              }}
              className="text-sm font-bold text-slate-500 hover:text-slate-950 px-2"
            >
              ✕
            </button>
          </div>
          {adminNeedsSetup && (
            <p className="text-xs font-semibold text-slate-600">
              Aucun mot de passe admin configuré en environnement : définis le mot de passe
              organisateur (6 caractères min.).
            </p>
          )}
          <form onSubmit={handleAdminLogin} className="flex flex-col sm:flex-row gap-2">
            <input
              type="password"
              required
              minLength={adminNeedsSetup ? 6 : 1}
              value={adminPassword}
              onChange={(e) => setAdminPassword(e.target.value)}
              placeholder={
                adminNeedsSetup
                  ? 'Définir mot de passe admin (6+ car.)'
                  : 'Mot de passe admin'
              }
              className="flex-1 min-h-[48px] px-3.5 py-2.5 rounded-xl bg-slate-50 border-2 border-slate-300 text-slate-950 text-base focus:border-blue-600 outline-none"
            />
            <button
              type="submit"
              disabled={checkingAdmin}
              className="min-h-[48px] px-5 py-2.5 bg-slate-950 hover:bg-slate-800 text-white disabled:opacity-50 rounded-xl text-sm font-extrabold transition"
            >
              {checkingAdmin
                ? '...'
                : adminNeedsSetup
                  ? 'Créer & Ouvrir'
                  : 'Connexion Admin'}
            </button>
          </form>
          {adminError && <p className="text-xs font-bold text-red-600">{adminError}</p>}
        </div>
      )}
    </section>
  );

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 text-slate-950 font-bold text-lg flex items-center justify-center">
        Chargement...
      </div>
    );
  }

  // ÉCRAN CONNEXION / INSCRIPTION ÉQUIPE (HAUTE VISIBILITÉ)
  if (!teamState) {
    return (
      <div className="min-h-screen bg-slate-50 text-slate-950 flex flex-col justify-center p-5">
        <div className="max-w-md w-full mx-auto">
          <div className="bg-white border-2 border-slate-900 rounded-3xl p-6 shadow-lg">
            <div className="text-center mb-6">
              <span className="text-4xl">🎿🍺</span>
              <h1 className="text-2xl font-black mt-2 text-slate-950">Rallye des Neiges</h1>
              <p className="text-slate-600 font-semibold text-sm">
                San Sicario — Chasse au Fût CSE
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2 bg-slate-100 p-1.5 rounded-2xl border-2 border-slate-200 mb-5">
              <button
                type="button"
                onClick={() => {
                  setAuthMode('login');
                  setAuthError('');
                }}
                className={`min-h-[48px] rounded-xl text-sm font-extrabold transition ${
                  authMode === 'login'
                    ? 'bg-blue-600 text-white shadow'
                    : 'text-slate-700 hover:text-slate-950'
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
                className={`min-h-[48px] rounded-xl text-sm font-extrabold transition ${
                  authMode === 'register'
                    ? 'bg-emerald-600 text-white shadow'
                    : 'text-slate-700 hover:text-slate-950'
                }`}
              >
                Créer une équipe
              </button>
            </div>

            <form onSubmit={handleTeamAuth} className="space-y-4">
              <div>
                <label className="block text-xs font-extrabold uppercase text-slate-700 mb-1.5">
                  Nom d&apos;équipe
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  value={teamName}
                  onChange={(e) => setTeamName(e.target.value)}
                  placeholder="Ex: Les Bronzés"
                  className="w-full min-h-[52px] px-4 py-3 rounded-2xl bg-slate-50 border-2 border-slate-300 text-slate-950 text-base font-semibold focus:border-blue-600 outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-extrabold uppercase text-slate-700 mb-1.5">
                  Mot de passe {authMode === 'register' ? '(4 caractères min.)' : ''}
                </label>
                <input
                  type="password"
                  required
                  minLength={authMode === 'register' ? 4 : 2}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full min-h-[52px] px-4 py-3 rounded-2xl bg-slate-50 border-2 border-slate-300 text-slate-950 text-base font-semibold focus:border-blue-600 outline-none"
                />
              </div>

              {authError && (
                <p className="text-red-700 bg-red-50 border-2 border-red-300 rounded-xl px-3 py-2 text-sm font-bold">
                  {authError}
                </p>
              )}

              <button
                type="submit"
                disabled={submittingAuth}
                className={`w-full min-h-[56px] py-3.5 rounded-2xl font-black text-base text-white border-2 border-slate-950 shadow-md transition active:scale-[0.98] disabled:opacity-50 ${
                  authMode === 'register'
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : 'bg-blue-600 hover:bg-blue-700'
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

  // TABLEAU DE BORD ÉQUIPE (MODE SOLEIL & GANTS)
  const { team, activeBeacon, validatedBeacons, unlockedClues, isCompleted, gameStatus } =
    teamState;
  const effectiveGameStatus = gameStatus ?? 'running';
  const activeHasCoords =
    activeBeacon &&
    typeof activeBeacon.latitude === 'number' &&
    typeof activeBeacon.longitude === 'number';

  const liveDistanceMeters =
    userPos && activeHasCoords
      ? getDistanceMeters(userPos[0], userPos[1], activeBeacon.latitude!, activeBeacon.longitude!)
      : null;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-950 pb-14">
      <header className="bg-white border-b-2 border-slate-900 px-4 py-3.5 flex justify-between items-center sticky top-0 z-20 shadow-sm">
        <div>
          <h1 className="font-black text-xl leading-tight text-slate-950">{team.name}</h1>
          <p className="text-xs font-bold text-slate-600">
            Étape {team.current_step} / {team.total_steps} balise(s)
          </p>
        </div>
        <div className="bg-slate-950 text-white px-3.5 py-2 rounded-2xl text-sm font-black">
          {team.total_steps > 0
            ? `${Math.round((team.current_step / team.total_steps) * 100)}%`
            : 'Attente'}
        </div>
      </header>

      <main className="max-w-md mx-auto p-4 space-y-5">
        {effectiveGameStatus === 'waiting' && (
          <div
            role="status"
            className="bg-amber-100 border-2 border-amber-700 rounded-2xl p-4 text-sm sm:text-base font-black text-amber-950 shadow-sm"
          >
            ⏳ En attente du départ — Les scans seront activés dès le lancement par l&apos;organisation.
          </div>
        )}

        {effectiveGameStatus === 'finished' && (
          <div
            role="status"
            className="bg-slate-900 border-2 border-red-500 rounded-2xl p-4 text-sm sm:text-base font-black text-white shadow-sm"
          >
            🏁 Rallye terminé — Les scans sont clôturés. Rendez-vous à l&apos;arrivée !
          </div>
        )}

        {syncMsg && (
          <div className="bg-emerald-100 border-2 border-emerald-700 rounded-2xl p-3.5 text-sm font-bold text-emerald-950 flex justify-between items-center">
            <span>{syncMsg}</span>
            <button
              type="button"
              onClick={() => setSyncMsg(null)}
              className="text-emerald-900 font-black px-2"
            >
              ✕
            </button>
          </div>
        )}

        {pendingOfflineCount > 0 && (
          <div className="bg-amber-100 border-2 border-amber-600 rounded-2xl p-3.5 text-sm font-bold text-slate-950 flex items-center justify-between gap-2">
            <span>📶 {pendingOfflineCount} scan(s) en attente de 4G</span>
            <button
              type="button"
              onClick={() => void syncOfflineScans()}
              className="min-h-[44px] px-4 py-2 bg-slate-950 text-white rounded-xl text-xs font-extrabold"
            >
              Synchroniser
            </button>
          </div>
        )}

        {/* Gros bloc Objectif Actuel + Distance en direct */}
        <section>
          {team.total_steps === 0 ? (
            <div className="bg-white border-2 border-slate-900 rounded-2xl p-5 text-base font-bold text-slate-800 shadow-sm">
              ⏳ Parcours en attente : l&apos;organisateur n&apos;a pas encore généré les parcours.
            </div>
          ) : isCompleted ? (
            <div className="bg-emerald-100 border-2 border-emerald-700 rounded-2xl p-5 space-y-1 shadow-sm">
              <p className="text-base font-black text-emerald-950">🏁 PARCOURS TERMINÉ !</p>
              <p className="text-sm font-semibold text-emerald-900">
                Vous avez validé toutes les balises ({team.total_steps}/{team.total_steps}).
                Utilisez vos indices ci-dessous pour trouver le fût !
              </p>
            </div>
          ) : activeBeacon ? (
            <div className="bg-orange-50 border-2 border-orange-600 rounded-3xl p-5 space-y-2.5 shadow-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-black uppercase tracking-wider text-orange-800">
                  🎯 Objectif • Étape {team.current_step + 1} / {team.total_steps}
                </span>
              </div>

              <p className="text-2xl font-black text-slate-950 leading-tight">
                {activeBeacon.name}
              </p>

              {activeHasCoords ? (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <span className="inline-flex items-center bg-slate-950 text-white text-lg font-black px-4 py-2 rounded-2xl">
                    {liveDistanceMeters !== null
                      ? `📏 À ${formatDistance(liveDistanceMeters)}`
                      : '📡 Calcul distance GPS...'}
                  </span>
                  <span className="text-xs font-mono font-bold text-slate-700">
                    {activeBeacon.latitude!.toFixed(5)}, {activeBeacon.longitude!.toFixed(5)}
                  </span>
                </div>
              ) : (
                <p className="text-sm font-bold text-amber-900 bg-amber-100 border border-amber-500 rounded-xl px-3 py-2">
                  ⏳ Coordonnées GPS en attente — scanne la puce NFC ou le QR Code sur place.
                </p>
              )}
            </div>
          ) : null}
        </section>

        {/* Carte Interactive + Scanner QR intégré + Gros bouton Actualiser */}
        <section className="space-y-3">
          <SkiMap
            activeBeacon={activeBeacon}
            validatedBeacons={validatedBeacons}
            onPositionChange={handlePositionChange}
          />

          {team.total_steps > 0 && !isCompleted && (
            <button
              type="button"
              onClick={() => setShowQrScanner(true)}
              className="w-full min-h-[60px] bg-blue-600 hover:bg-blue-700 active:scale-[0.98] border-2 border-slate-950 rounded-2xl text-base font-black text-white shadow-md transition"
            >
              📷 Scanner un QR Code de balise
            </button>
          )}

          <button
            type="button"
            disabled={refreshing}
            onClick={() => {
              void syncOfflineScans();
              void loadTeamState({ showSpinner: true, notifyOnAdvance: true });
            }}
            className="w-full min-h-[56px] bg-white hover:bg-slate-100 active:scale-[0.98] disabled:opacity-60 border-2 border-slate-900 rounded-2xl text-base font-extrabold text-slate-950 shadow-sm transition"
          >
            {refreshing ? '⏳ Actualisation...' : '🔄 Actualiser la carte & les indices'}
          </button>
        </section>

        {/* Indices débloqués par étape */}
        <section className="space-y-3">
          <h2 className="text-sm uppercase tracking-wider text-slate-700 font-black">
            💡 Indices débloqués ({unlockedClues.length})
          </h2>
          {unlockedClues.length === 0 ? (
            <div className="bg-white border-2 border-slate-300 rounded-2xl p-5 text-center text-sm font-semibold text-slate-600">
              Scanne ta 1ère balise (puce NFC ou QR Code) pour débloquer l&apos;Indice n°1 et
              révéler la balise suivante !
            </div>
          ) : (
            unlockedClues.map((clue) => (
              <div
                key={clue.step_number}
                className="bg-white border-2 border-slate-900 rounded-2xl p-4 space-y-2 shadow-sm"
              >
                <span className="inline-block bg-amber-400 text-slate-950 text-xs font-black uppercase px-2.5 py-1 rounded-lg">
                  Indice n°{clue.step_number}
                </span>
                <p className="text-base font-bold text-slate-950 leading-snug">{clue.content}</p>
              </div>
            ))
          )}
        </section>

        {/* Balises validées */}
        {validatedBeacons.length > 0 && (
          <section className="space-y-2">
            <h2 className="text-sm uppercase tracking-wider text-slate-700 font-black">
              ✅ Balises validées ({validatedBeacons.length})
            </h2>
            <div className="bg-white border-2 border-slate-900 rounded-2xl divide-y-2 divide-slate-200">
              {validatedBeacons.map((b) => (
                <div
                  key={b.id}
                  className="px-4 py-3 flex items-center justify-between text-sm font-bold"
                >
                  <span className="text-emerald-800">
                    Étape {b.step_number} — {b.name}
                  </span>
                  {b.scanned_at && (
                    <span className="text-xs font-mono text-slate-600">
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
            className="min-h-[48px] px-5 text-sm font-bold text-slate-600 underline hover:text-slate-950"
          >
            Changer d&apos;équipe / Déconnexion
          </button>
        </div>

        {AdminAccessSection}
      </main>

      <QrScannerModal
        open={showQrScanner}
        onClose={() => setShowQrScanner(false)}
        onDetectedToken={(token) => {
          setShowQrScanner(false);
          router.push(`/scan?token=${encodeURIComponent(token)}`);
        }}
      />
    </div>
  );
}

export default function HomePage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-50 text-slate-950 font-bold p-6 flex items-center justify-center">
          Chargement...
        </div>
      }
    >
      <HomeContent />
    </Suspense>
  );
}
