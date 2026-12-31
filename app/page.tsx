'use client';

import { useCallback, useEffect, useRef, useState, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import dynamic from 'next/dynamic';
import Image from 'next/image';
import GameRules from '@/components/GameRules';
import QrScannerModal from '@/components/QrScannerModal';
import {
  AlertTriangleIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  CheckCircleIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ClockIcon,
  CompassIcon,
  EyeIcon,
  EyeOffIcon,
  FlagIcon,
  HelpCircleIcon,
  LogOutIcon,
  MapIcon,
  MapPinIcon,
  MegaphoneIcon,
  QrCodeIcon,
  RefreshIcon,
  TicketIcon,
  TrophyIcon,
  WifiOffIcon,
  XIcon,
} from '@/components/Icons';
import { getBrowserSupabase } from '@/lib/client-supabase';
import { formatDistance, getDistanceMeters } from '@/lib/distance';
import { plural } from '@/lib/format';
import { formatDurationFR, formatTimeShortFR } from '@/lib/san-sicario';
import type { GameSettings, TeamStateResponse } from '@/lib/types';

const SkiMap = dynamic(() => import('@/components/SkiMap'), {
  ssr: false,
  loading: () => (
    <div
      className="w-full h-[340px] rounded-2xl border border-slate-200 bg-slate-200/70 animate-pulse flex items-center justify-center text-sm font-medium text-slate-500"
      aria-label="Chargement de la carte"
    >
      Chargement de la carte…
    </div>
  ),
});

type OfflineScanItem = {
  token: string;
  scannedAt: string;
  client_id?: string;
  teamId?: string | null;
  geo?: {
    latitude: number | null;
    longitude: number | null;
    accuracy: number | null;
    status: string;
  };
};

type PlayerTab = 'course' | 'clues';

const ACTIVE_TEAM_STORAGE_KEY = 'rallye_active_team_id';
const DEFINITIVE_SCAN_ERROR_STATUSES = new Set([400, 403, 404, 409, 423]);

function HomeContent() {
  const searchParams = useSearchParams();
  const router = useRouter();

  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [teamName, setTeamName] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [authError, setAuthError] = useState('');
  const [submittingAuth, setSubmittingAuth] = useState(false);

  const [loading, setLoading] = useState(true);
  const [redirectingToLobby, setRedirectingToLobby] = useState(false);
  const [registrationsOpen, setRegistrationsOpen] = useState(true);
  const [publicSettings, setPublicSettings] = useState<Partial<GameSettings> | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [teamState, setTeamState] = useState<TeamStateResponse | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [userPos, setUserPos] = useState<[number, number] | null>(null);
  const [userAltitude, setUserAltitude] = useState<number | null>(null);
  const [pendingOfflineCount, setPendingOfflineCount] = useState(0);
  const [syncMsg, setSyncMsg] = useState<{ text: string; tone: 'success' | 'warning' } | null>(
    null
  );
  const [activePlayerTab, setActivePlayerTab] = useState<PlayerTab>('course');
  const [showQrScanner, setShowQrScanner] = useState(false);
  const [showHelpModal, setShowHelpModal] = useState(false);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [cluesExpandedAll, setCluesExpandedAll] = useState(true);
  const [expandedClueSteps, setExpandedClueSteps] = useState<Record<number, boolean>>({});

  const lastStateJsonRef = useRef<string | null>(null);
  const lastTeamStepRef = useRef<{ id: string; step: number } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const initializedCluesCollapseRef = useRef(false);
  const redirectingToLobbyRef = useRef(false);
  const syncInFlightRef = useRef(false);

  const handlePositionChange = useCallback(
    (pos: [number, number] | null, altitude?: number | null) => {
      setUserPos(pos);
      if (altitude !== undefined) {
        setUserAltitude(altitude);
      }
    },
    []
  );

  const handleCloseQrScanner = useCallback(() => {
    setShowQrScanner(false);
  }, []);

  const handleDetectedQrToken = useCallback(
    (token: string) => {
      setShowQrScanner(false);
      router.push(`/scan?token=${encodeURIComponent(token)}`);
    },
    [router]
  );

  const showTemporaryNotice = useCallback(
    (text: string, tone: 'success' | 'warning' = 'success') => {
      setSyncMsg({ text, tone });
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      toastTimerRef.current = setTimeout(() => {
        setSyncMsg((current) => (current?.text === text ? null : current));
      }, 6000);
    },
    []
  );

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
            redirectingToLobbyRef.current = false;
            setRedirectingToLobby(false);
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
        setLastSyncedAt(new Date().toISOString());
        try {
          localStorage.setItem(ACTIVE_TEAM_STORAGE_KEY, data.team.id);
        } catch {
          // Ignore storage errors
        }

        const mustWaitInLobby =
          data.gameSettings?.is_started === false &&
          !data.team.is_test &&
          data.gameStatus !== 'finished';
        if (mustWaitInLobby) {
          if (!redirectingToLobbyRef.current) {
            redirectingToLobbyRef.current = true;
            lastStateJsonRef.current = null;
            lastTeamStepRef.current = null;
            setRedirectingToLobby(true);
            window.location.replace('/lobby');
          }
          return;
        }

        if (redirectingToLobbyRef.current) {
          redirectingToLobbyRef.current = false;
          setRedirectingToLobby(false);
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
            `Étape ${data.team.current_step} validée par un coéquipier.`,
            'success'
          );
        }

        if (!initializedCluesCollapseRef.current && data.unlockedClues.length > 0) {
          setCluesExpandedAll(data.unlockedClues.length <= 3);
          initializedCluesCollapseRef.current = true;
        }

        lastStateJsonRef.current = nextJson;
        lastTeamStepRef.current = { id: data.team.id, step: data.team.current_step };
        setTeamState(data);
      } catch {
        // Ignore transient network errors during background polling
      } finally {
        if (!redirectingToLobbyRef.current) {
          setLoading(false);
        }
        if (showSpinner) setRefreshing(false);
      }
    },
    [showTemporaryNotice]
  );

  const syncOfflineScans = useCallback(async () => {
    if (syncInFlightRef.current) {
      return;
    }

    let raw: string | null = null;
    try {
      raw = localStorage.getItem('rallye_offline_scans');
    } catch {
      return;
    }
    if (!raw) {
      setPendingOfflineCount(0);
      return;
    }

    let queue: OfflineScanItem[] = [];
    try {
      queue = JSON.parse(raw) as OfflineScanItem[];
    } catch {
      try {
        localStorage.removeItem('rallye_offline_scans');
      } catch {
        // Ignore
      }
      setPendingOfflineCount(0);
      return;
    }

    if (queue.length === 0) {
      setPendingOfflineCount(0);
      return;
    }

    let storedTeamId: string | null = null;
    try {
      storedTeamId = localStorage.getItem(ACTIVE_TEAM_STORAGE_KEY);
    } catch {
      // Ignore
    }
    const activeTeamId = lastTeamStepRef.current?.id ?? storedTeamId;

    if (!activeTeamId) {
      setPendingOfflineCount(queue.filter((item) => !item.teamId).length);
      return;
    }

    const itemKey = (item: OfflineScanItem) =>
      `${item.token}::${item.teamId ?? ''}::${item.client_id ?? ''}`;
    const processedKeys = new Set(queue.map(itemKey));

    syncInFlightRef.current = true;
    const remaining: OfflineScanItem[] = [];
    let syncedCount = 0;
    const rejectedMessages: string[] = [];

    try {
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
              client_id: item.client_id,
              geo: item.geo,
            }),
            signal: AbortSignal.timeout(8000),
          });
          if (res.ok) {
            syncedCount++;
          } else if (DEFINITIVE_SCAN_ERROR_STATUSES.has(res.status)) {
            const errData = (await res.json().catch(() => ({}))) as { error?: string };
            if (errData.error) {
              rejectedMessages.push(errData.error);
            }
          } else {
            remaining.push({ ...item, teamId: item.teamId ?? activeTeamId });
          }
        } catch {
          remaining.push({ ...item, teamId: item.teamId ?? activeTeamId });
        }
      }

      let mergedRemaining = remaining;
      try {
        const latestRaw = localStorage.getItem('rallye_offline_scans');
        if (latestRaw) {
          const latestQueue = JSON.parse(latestRaw) as OfflineScanItem[];
          const newlyAdded = latestQueue.filter((item) => !processedKeys.has(itemKey(item)));
          if (newlyAdded.length > 0) {
            mergedRemaining = [...remaining, ...newlyAdded];
          }
        }
        localStorage.setItem('rallye_offline_scans', JSON.stringify(mergedRemaining));
      } catch {
        // Ignore
      }

      const pendingForTeam = mergedRemaining.filter(
        (item) => !item.teamId || item.teamId === activeTeamId
      ).length;
      setPendingOfflineCount(pendingForTeam);

      if (syncedCount > 0) {
        showTemporaryNotice(
          `${plural(syncedCount, 'scan hors-ligne synchronisé', 'scans hors-ligne synchronisés')}.`,
          'success'
        );
        await loadTeamState();
      } else if (rejectedMessages.length > 0) {
        showTemporaryNotice(`Scan hors-ligne refusé : ${rejectedMessages[0]}`, 'warning');
      }
    } finally {
      syncInFlightRef.current = false;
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
    const onVisibleReload = () => {
      if (!document.hidden) {
        void syncOfflineScans();
        void loadTeamState({ notifyOnAdvance: Boolean(lastTeamStepRef.current) });
      }
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('focus', onVisibleReload);
    window.addEventListener('pageshow', onVisibleReload);
    document.addEventListener('visibilitychange', onVisibleReload);

    return () => {
      active = false;
      redirectingToLobbyRef.current = false;
      window.removeEventListener('online', onOnline);
      window.removeEventListener('focus', onVisibleReload);
      window.removeEventListener('pageshow', onVisibleReload);
      document.removeEventListener('visibilitychange', onVisibleReload);
    };
  }, [loadTeamState, syncOfflineScans]);

  // Abonnement Realtime léger sur game_settings pour recevoir broadcast & fin de partie instantanément
  const activeTeamId = teamState?.team.id ?? null;
  const activeIsCompleted = teamState?.isCompleted ?? false;
  const activeGameStatus = teamState?.gameStatus ?? 'running';

  useEffect(() => {
    if (!activeTeamId) return;
    const supabase = getBrowserSupabase();
    if (!supabase) return;

    const channel = supabase
      .channel('player-game-settings')
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'game_settings',
          filter: 'id=eq.1',
        },
        () => {
          void loadTeamState({ notifyOnAdvance: false });
        }
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [activeTeamId, loadTeamState]);

  // Synchronisation automatique silencieuse toutes les 15s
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

  // Vérifier si les inscriptions sont ouvertes lorsque l'utilisateur est déconnecté
  useEffect(() => {
    if (loading || teamState || redirectingToLobby) return;
    let active = true;
    fetch('/api/lobby', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { settings?: Partial<GameSettings> } | null) => {
        if (!active || !data?.settings) return;
        setRegistrationsOpen(data.settings.registrations_open !== false);
        setPublicSettings(data.settings);
      })
      .catch(() => {
        // Ignore network errors
      });
    return () => {
      active = false;
    };
  }, [loading, teamState, redirectingToLobby]);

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
      const data = await res.json().catch(() => ({}));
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

  const handleLogoutConfirmed = async () => {
    setLoggingOut(true);
    try {
      await fetch('/api/team/auth', { method: 'DELETE' });
    } catch {
      // Déconnexion locale même hors réseau
    } finally {
      setLoggingOut(false);
      setShowLogoutConfirm(false);
    }

    lastStateJsonRef.current = null;
    lastTeamStepRef.current = null;
    initializedCluesCollapseRef.current = false;
    try {
      localStorage.removeItem(ACTIVE_TEAM_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
    setSyncMsg(null);
    setTeamState(null);
    setTeamName('');
    setPassword('');
    setShowPassword(false);
  };

  const toggleClue = (stepNumber: number) => {
    setExpandedClueSteps((prev) => {
      const current = prev[stepNumber] ?? cluesExpandedAll;
      return { ...prev, [stepNumber]: !current };
    });
  };

  if (loading || redirectingToLobby) {
    return (
      <div className="min-h-dvh bg-alpine-topo text-slate-900 flex items-center justify-center p-6">
        <div className="bg-white border border-slate-200 rounded-2xl px-6 py-4 shadow-sm flex items-center gap-3 text-sm font-semibold text-slate-700">
          <RefreshIcon size={18} className="animate-spin text-blue-700" />
          {redirectingToLobby ? "Redirection vers la salle d'attente…" : 'Chargement du rallye…'}
        </div>
      </div>
    );
  }

  // ÉCRAN CONNEXION / INSCRIPTION ÉQUIPE
  if (!teamState) {
    return (
      <div className="min-h-dvh bg-alpine-topo text-slate-900 flex flex-col justify-center px-4 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        <div className="max-w-lg w-full mx-auto space-y-4">
          <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
            <div className="bg-white border-b-4 border-blue-700 px-6 py-5 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-blue-700">
                  San Sicario
                </p>
                <h1 className="text-2xl font-extrabold tracking-tight leading-tight text-slate-900 mt-1">
                  Rallye des Neiges
                </h1>
              </div>
              <Image
                src="/cse-logo.webp"
                alt="Logo CSE Animations"
                width={130}
                height={70}
                priority
                className="h-12 sm:h-14 w-auto object-contain shrink-0"
              />
            </div>

            <div className="p-5 sm:p-6">
              <div className="grid grid-cols-2 gap-1.5 bg-slate-100 p-1 rounded-xl border border-slate-200 mb-5">
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode('login');
                    setAuthError('');
                  }}
                  className={`min-h-[44px] rounded-lg text-sm font-bold transition ${
                    authMode === 'login'
                      ? 'bg-white text-blue-700 shadow-sm border border-slate-200'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Connexion
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode('register');
                    setAuthError('');
                  }}
                  className={`min-h-[44px] rounded-lg text-sm font-bold transition ${
                    authMode === 'register'
                      ? 'bg-white text-orange-600 shadow-sm border border-slate-200'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Créer une équipe
                </button>
              </div>

              {authMode === 'register' && !registrationsOpen && (
                <div
                  role="status"
                  className="mb-4 flex items-start gap-2.5 text-amber-900 bg-amber-50 border border-amber-200 rounded-xl px-3.5 py-2.5 text-sm font-medium"
                >
                  <ClockIcon size={18} className="shrink-0 mt-0.5 text-amber-600" />
                  <span>
                    Les inscriptions sont actuellement fermées par l&apos;organisation. Tu peux
                    toujours te connecter si ton équipe est déjà inscrite.
                  </span>
                </div>
              )}

              <form onSubmit={handleTeamAuth} className="space-y-4">
                <div>
                  <label
                    htmlFor="team-name-input"
                    className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-1.5"
                  >
                    Nom d&apos;équipe
                  </label>
                  <input
                    id="team-name-input"
                    type="text"
                    required
                    minLength={2}
                    autoComplete="username"
                    value={teamName}
                    onChange={(e) => setTeamName(e.target.value)}
                    className="w-full min-h-[48px] px-4 py-2.5 rounded-xl bg-slate-50 border border-slate-300 text-slate-900 text-base font-medium placeholder:text-slate-400 focus:bg-white focus:border-blue-700 focus:ring-2 focus:ring-blue-700/15 outline-none transition"
                  />
                </div>

                <div>
                  <label
                    htmlFor="team-password-input"
                    className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-1.5"
                  >
                    Mot de passe{' '}
                    {authMode === 'register' ? (
                      <span className="font-medium normal-case text-slate-500">
                        (4 caractères min.)
                      </span>
                    ) : null}
                  </label>
                  <div className="relative">
                    <input
                      id="team-password-input"
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={authMode === 'register' ? 4 : 2}
                      autoComplete={
                        authMode === 'register' ? 'new-password' : 'current-password'
                      }
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full min-h-[48px] pl-4 pr-12 py-2.5 rounded-xl bg-slate-50 border border-slate-300 text-slate-900 text-base font-medium placeholder:text-slate-400 focus:bg-white focus:border-blue-700 focus:ring-2 focus:ring-blue-700/15 outline-none transition"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={
                        showPassword ? 'Masquer le mot de passe' : 'Afficher le mot de passe'
                      }
                      className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-500 hover:text-slate-800 rounded-lg transition"
                    >
                      {showPassword ? <EyeOffIcon size={18} /> : <EyeIcon size={18} />}
                    </button>
                  </div>
                </div>

                {authError && (
                  <div
                    role="alert"
                    className="flex items-start gap-2.5 text-red-800 bg-red-50 border border-red-200 rounded-xl px-3.5 py-2.5 text-sm font-medium"
                  >
                    <AlertTriangleIcon size={18} className="shrink-0 mt-0.5 text-red-600" />
                    <span>{authError}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submittingAuth || (authMode === 'register' && !registrationsOpen)}
                  className={`w-full min-h-[52px] px-4 py-3 rounded-xl font-bold text-base text-white shadow-sm transition active:scale-[0.99] disabled:opacity-60 flex items-center justify-center gap-2 ${
                    authMode === 'register'
                      ? 'bg-orange-600 hover:bg-orange-700'
                      : 'bg-blue-700 hover:bg-blue-800'
                  }`}
                >
                  {submittingAuth ? (
                    <>
                      <RefreshIcon size={18} className="animate-spin" />
                      Chargement...
                    </>
                  ) : authMode === 'register' ? (
                    registrationsOpen ? (
                      'Créer et rejoindre la course'
                    ) : (
                      'Inscriptions fermées'
                    )
                  ) : (
                    'Rejoindre la course'
                  )}
                </button>
              </form>
            </div>
          </div>

          <div className="flex justify-center">
            <button
              type="button"
              onClick={() => setShowHelpModal(true)}
              className="min-h-[44px] px-4 inline-flex items-center gap-2 text-xs font-semibold text-slate-600 hover:text-slate-900 rounded-xl transition"
            >
              <HelpCircleIcon size={15} />
              Aide &amp; Règles
            </button>
          </div>
        </div>

        {showHelpModal && (
          <HelpModal
            onClose={() => setShowHelpModal(false)}
            plannedEndTime={publicSettings?.planned_end_time}
            gpsPenaltyMinutes={publicSettings?.gps_penalty_minutes ?? 10}
          />
        )}
      </div>
    );
  }

  // TABLEAU DE BORD ÉQUIPE — FORFAIT DE SKI / PLEIN SOLEIL
  const { team, activeBeacon, validatedBeacons, unlockedClues, isCompleted, gameStatus } =
    teamState;
  const effectiveGameStatus = gameStatus ?? 'running';
  const isArrivalValidated = Boolean(teamState.isArrivalValidated || team.finished_at);
  const hasRoute = team.total_steps > 0;
  const allCourseBeaconsDone = hasRoute && team.current_step >= team.total_steps;
  const activeHasCoords =
    activeBeacon &&
    typeof activeBeacon.latitude === 'number' &&
    typeof activeBeacon.longitude === 'number';

  const liveDistanceMeters =
    userPos && activeHasCoords
      ? getDistanceMeters(userPos[0], userPos[1], activeBeacon.latitude!, activeBeacon.longitude!)
      : null;

  const elevationDeltaMeters =
    userAltitude !== null &&
    activeBeacon &&
    typeof activeBeacon.altitude === 'number' &&
    Number.isFinite(activeBeacon.altitude)
      ? Math.round(activeBeacon.altitude - userAltitude)
      : null;

  const showEndRecap = isArrivalValidated || effectiveGameStatus === 'finished';
  const canScanNow =
    effectiveGameStatus === 'running' && !isArrivalValidated && (hasRoute || isCompleted);

  const plannedEndLabel = teamState.gameSettings?.planned_end_time
    ? formatTimeShortFR(teamState.gameSettings.planned_end_time)
    : null;

  const gameStatusLabel = isArrivalValidated
    ? 'Arrivée validée'
    : effectiveGameStatus === 'waiting'
      ? 'En attente'
      : effectiveGameStatus === 'finished'
        ? 'Terminé'
        : allCourseBeaconsDone
          ? 'Cherche le Fût'
          : hasRoute
            ? 'En course'
            : 'Préparation';

  const gameStatusBadgeClass = isArrivalValidated
    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
    : effectiveGameStatus === 'waiting'
      ? 'bg-amber-50 text-amber-800 border-amber-200'
      : effectiveGameStatus === 'finished'
        ? 'bg-slate-100 text-slate-700 border-slate-300'
        : allCourseBeaconsDone
          ? 'bg-orange-50 text-orange-800 border-orange-200'
          : hasRoute
            ? 'bg-blue-50 text-blue-800 border-blue-200'
            : 'bg-slate-100 text-slate-600 border-slate-200';

  const emptyClueMessage =
    effectiveGameStatus === 'waiting'
      ? "La partie n'a pas encore démarré. Vos indices apparaîtront ici après le départ et le scan de votre première balise."
      : effectiveGameStatus === 'finished'
        ? 'Le rallye est terminé. Aucun nouvel indice ne peut être débloqué.'
        : !hasRoute
          ? "Votre parcours n'a pas encore été attribué par l'organisation."
          : "Scanne ta première balise (NFC ou QR Code) pour débloquer l'Indice #01. Les indices servent uniquement à localiser le Fût (Arrivée).";

  return (
    <div
      className={`min-h-dvh bg-alpine-topo text-slate-900 ${
        canScanNow
          ? 'pb-[calc(5.75rem+env(safe-area-inset-bottom))]'
          : 'pb-[max(2.5rem,env(safe-area-inset-bottom))]'
      }`}
    >
      {/* Header sticky compact avec icône Actualiser + heure de fin + onglets Course / Carnet */}
      <header className="sticky top-0 z-40 bg-white/95 backdrop-blur border-b border-slate-200 pt-[env(safe-area-inset-top)]">
        <div className="max-w-lg mx-auto px-4 py-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <Image
                src="/cse-logo.webp"
                alt="Logo CSE Animations"
                width={93}
                height={50}
                className="h-8 w-auto object-contain shrink-0"
              />
              <div className="min-w-0">
                <h1 className="font-extrabold text-base leading-tight text-slate-900 truncate">
                  {team.name}
                </h1>
                <p className="text-[11px] font-medium text-slate-500 tabular-nums flex items-center gap-1.5 flex-wrap">
                  <span>
                    {hasRoute
                      ? `Balise ${team.current_step}/${team.total_steps}`
                      : 'Parcours en attente'}
                  </span>
                  {plannedEndLabel && plannedEndLabel !== '—' && (
                    <>
                      <span aria-hidden="true">•</span>
                      <span className="font-bold text-slate-700">Fin {plannedEndLabel}</span>
                    </>
                  )}
                  {lastSyncedAt && (
                    <>
                      <span aria-hidden="true" className="hidden sm:inline">
                        •
                      </span>
                      <span className="hidden sm:inline">
                        Màj {formatTimeShortFR(lastSyncedAt).replace('h', ':')}
                      </span>
                    </>
                  )}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {team.is_test && teamState.gameSettings?.is_started === false && (
                <span className="px-2 py-1 rounded-full text-[10px] font-bold uppercase tracking-wide border bg-indigo-50 text-indigo-700 border-indigo-200">
                  Test
                </span>
              )}
              <span
                className={`px-2.5 py-1 rounded-full text-[11px] font-bold border ${gameStatusBadgeClass}`}
              >
                {gameStatusLabel}
              </span>
              <button
                type="button"
                disabled={refreshing}
                onClick={() => {
                  void syncOfflineScans();
                  void loadTeamState({ showSpinner: true, notifyOnAdvance: true });
                }}
                aria-label="Actualiser la carte et les indices"
                title="Actualiser"
                className="min-h-[40px] min-w-[40px] bg-slate-100 hover:bg-slate-200 disabled:opacity-60 border border-slate-200 rounded-xl flex items-center justify-center text-slate-700 transition"
              >
                <RefreshIcon size={16} className={refreshing ? 'animate-spin' : ''} />
              </button>
            </div>
          </div>

          {/* Barre de progression segmentée */}
          {hasRoute ? (
            <div
              className="flex items-center gap-1"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={team.total_steps}
              aria-valuenow={team.current_step}
              aria-label={`Progression ${team.current_step} sur ${team.total_steps}`}
            >
              {Array.from({ length: team.total_steps }).map((_, idx) => {
                const isDone = idx < team.current_step;
                const isCurrent = idx === team.current_step && !isCompleted;
                return (
                  <span
                    key={idx}
                    className={`h-1.5 flex-1 rounded-full transition-all ${
                      isDone
                        ? 'bg-emerald-600'
                        : isCurrent
                          ? 'bg-orange-600'
                          : 'bg-slate-200'
                    }`}
                  />
                );
              })}
            </div>
          ) : (
            <div className="h-1.5 w-full rounded-full bg-slate-200/80 overflow-hidden">
              <div className="h-full w-1/4 rounded-full bg-slate-300" />
            </div>
          )}

          {/* Sélecteur d'onglets : Course vs Carnet d'indices */}
          <nav
            aria-label="Vues du jeu"
            className="grid grid-cols-2 gap-1.5 bg-slate-100 p-1 rounded-xl border border-slate-200"
          >
            <button
              type="button"
              onClick={() => setActivePlayerTab('course')}
              className={`min-h-[42px] rounded-lg text-xs sm:text-sm font-bold transition flex items-center justify-center gap-1.5 ${
                activePlayerTab === 'course'
                  ? 'bg-white text-blue-700 shadow-sm border border-slate-200'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <MapIcon size={15} />
              <span>Course</span>
            </button>
            <button
              type="button"
              onClick={() => setActivePlayerTab('clues')}
              className={`min-h-[42px] rounded-lg text-xs sm:text-sm font-bold transition flex items-center justify-center gap-1.5 ${
                activePlayerTab === 'clues'
                  ? 'bg-white text-orange-600 shadow-sm border border-slate-200'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <TicketIcon size={15} />
              <span>Carnet d&apos;indices</span>
              <span
                className={`px-1.5 py-0.5 rounded-md text-[10px] font-extrabold tabular-nums ${
                  activePlayerTab === 'clues'
                    ? 'bg-orange-100 text-orange-700'
                    : 'bg-slate-200 text-slate-700'
                }`}
              >
                {unlockedClues.length}
              </span>
            </button>
          </nav>
        </div>
      </header>

      <main className="max-w-lg mx-auto px-4 pt-4 space-y-4">
        {/* Broadcast message de l'organisation */}
        {teamState.gameSettings?.broadcast_message && (
          <div
            role="status"
            className="bg-orange-50 border-2 border-orange-300 rounded-2xl p-4 flex items-start gap-3 text-sm font-semibold text-orange-950 shadow-sm"
          >
            <MegaphoneIcon size={19} className="shrink-0 mt-0.5 text-orange-600" />
            <div className="min-w-0 space-y-0.5">
              <p className="text-[11px] font-extrabold uppercase tracking-wider text-orange-700">
                Annonce organisation
              </p>
              <p className="leading-snug">{teamState.gameSettings.broadcast_message}</p>
            </div>
          </div>
        )}

        {/* Écran récapitulatif de fin de course (Arrivée validée OU partie terminée) */}
        {showEndRecap && (
          <section
            className={`rounded-2xl p-5 shadow-sm border space-y-4 ${
              isArrivalValidated
                ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                : 'bg-slate-900 border-slate-800 text-white'
            }`}
          >
            <div className="flex items-start gap-3">
              <div
                className={`w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 ${
                  isArrivalValidated
                    ? 'bg-emerald-600 text-white'
                    : 'bg-orange-500/20 text-orange-300 border border-orange-400/40'
                }`}
              >
                {isArrivalValidated ? <TrophyIcon size={24} /> : <FlagIcon size={24} />}
              </div>
              <div className="min-w-0">
                <h2 className="text-lg font-extrabold leading-tight">
                  {isArrivalValidated
                    ? 'Fût trouvé — Arrivée validée !'
                    : 'Rallye terminé'}
                </h2>
                <p
                  className={`text-xs mt-1 leading-relaxed ${
                    isArrivalValidated ? 'text-emerald-900/80' : 'text-slate-300'
                  }`}
                >
                  {isArrivalValidated
                    ? `Votre chrono a été arrêté à ${formatTimeShortFR(team.finished_at)}. Rendez-vous au point d'arrivée pour le classement final !`
                    : "Les scans sont clôturés. Rejoignez le point d'arrivée pour l'annonce des résultats."}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div
                className={`rounded-xl p-3 border ${
                  isArrivalValidated
                    ? 'bg-white/80 border-emerald-200'
                    : 'bg-slate-950/70 border-slate-700'
                }`}
              >
                <p
                  className={`text-[10px] font-bold uppercase tracking-wider ${
                    isArrivalValidated ? 'text-emerald-700' : 'text-slate-400'
                  }`}
                >
                  Balises validées
                </p>
                <p className="text-xl font-extrabold tabular-nums mt-0.5">
                  {team.current_step} / {team.total_steps}
                </p>
              </div>
              <div
                className={`rounded-xl p-3 border ${
                  isArrivalValidated
                    ? 'bg-white/80 border-emerald-200'
                    : 'bg-slate-950/70 border-slate-700'
                }`}
              >
                <p
                  className={`text-[10px] font-bold uppercase tracking-wider ${
                    isArrivalValidated ? 'text-emerald-700' : 'text-slate-400'
                  }`}
                >
                  Temps net
                </p>
                <p className="text-xl font-extrabold tabular-nums mt-0.5">
                  {team.net_elapsed_ms != null ? formatDurationFR(team.net_elapsed_ms) : '—'}
                </p>
                {(team.penalty_minutes ?? 0) > 0 && (
                  <p className="text-[10px] font-bold text-amber-600 mt-0.5 tabular-nums">
                    dont +{team.penalty_minutes} min pénalité GPS
                  </p>
                )}
              </div>
            </div>
          </section>
        )}

        {effectiveGameStatus === 'waiting' && (
          <div
            role="status"
            className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex items-start gap-3 text-sm font-semibold text-amber-900 shadow-sm"
          >
            <ClockIcon size={19} className="shrink-0 mt-0.5 text-amber-600" />
            <span>
              En attente du départ — les scans seront activés dès le lancement par
              l&apos;organisation.
            </span>
          </div>
        )}

        {syncMsg && (
          <div
            role="status"
            className={`rounded-2xl px-4 py-3 text-sm font-semibold flex justify-between items-center gap-3 border shadow-sm ${
              syncMsg.tone === 'warning'
                ? 'bg-amber-50 border-amber-200 text-amber-900'
                : 'bg-emerald-50 border-emerald-200 text-emerald-900'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {syncMsg.tone === 'warning' ? (
                <AlertTriangleIcon size={17} className="shrink-0 text-amber-600" />
              ) : (
                <CheckCircleIcon size={17} className="shrink-0 text-emerald-600" />
              )}
              <span>{syncMsg.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setSyncMsg(null)}
              aria-label="Fermer la notification"
              className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center rounded-xl hover:bg-black/5 transition"
            >
              <XIcon size={16} />
            </button>
          </div>
        )}

        {pendingOfflineCount > 0 && (
          <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3.5 flex items-center justify-between gap-3 shadow-sm">
            <div className="flex items-center gap-2.5 text-sm font-semibold text-amber-900 min-w-0">
              <WifiOffIcon size={18} className="shrink-0 text-amber-600" />
              <span className="tabular-nums">
                {plural(pendingOfflineCount, 'scan en attente', 'scans en attente')} de réseau
              </span>
            </div>
            <button
              type="button"
              onClick={() => void syncOfflineScans()}
              className="min-h-[44px] px-4 bg-blue-700 hover:bg-blue-800 text-white rounded-xl text-xs font-bold shrink-0 transition"
            >
              Synchroniser
            </button>
          </div>
        )}

        {/* ONGLET 1 : COURSE (Objectif + Carte + Balises validées) */}
        {activePlayerTab === 'course' && (
          <div className="space-y-4">
            {!showEndRecap && (
              <section>
                {!hasRoute ? (
                  <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm flex items-start gap-3">
                    <ClockIcon size={20} className="text-slate-400 shrink-0 mt-0.5" />
                    <div>
                      <p className="text-sm font-bold text-slate-900">Parcours en attente</p>
                      <p className="text-xs text-slate-600 mt-0.5">
                        L&apos;organisation n&apos;a pas encore attribué les parcours. Actualise dans
                        quelques instants.
                      </p>
                    </div>
                  </div>
                ) : allCourseBeaconsDone ? (
                  <div className="bg-orange-50 border border-orange-200 rounded-2xl p-5 shadow-sm space-y-2">
                    <div className="flex items-center gap-2 text-orange-800 font-extrabold text-base">
                      <FlagIcon size={20} />
                      <span>Toutes vos balises sont validées !</span>
                    </div>
                    <p className="text-sm text-orange-950/90 leading-relaxed">
                      Ouvre ton <strong>Carnet d&apos;indices</strong> pour localiser le Fût et
                      scanner la balise <strong>Arrivée</strong> afin d&apos;arrêter ton chrono.
                    </p>
                    <button
                      type="button"
                      onClick={() => setActivePlayerTab('clues')}
                      className="min-h-[44px] px-4 bg-orange-600 hover:bg-orange-700 text-white rounded-xl text-xs font-bold inline-flex items-center gap-1.5 transition"
                    >
                      <TicketIcon size={15} />
                      Ouvrir mes {plural(unlockedClues.length, 'indice')}
                    </button>
                  </div>
                ) : activeBeacon ? (
                  <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-sm border-l-4 border-l-orange-600 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-orange-600 tabular-nums">
                        <CompassIcon size={14} />
                        Objectif • Balise {team.current_step + 1} sur {team.total_steps}
                      </span>
                      {typeof activeBeacon.altitude === 'number' && (
                        <span className="text-[11px] font-bold text-slate-500 tabular-nums">
                          Alt. {Math.round(activeBeacon.altitude)} m
                        </span>
                      )}
                    </div>

                    <p className="text-xl font-extrabold text-slate-900 leading-tight">
                      {activeBeacon.name}
                    </p>

                    {activeHasCoords ? (
                      <div className="flex flex-wrap items-center gap-2 pt-0.5">
                        <span className="inline-flex items-center gap-1.5 bg-blue-700 text-white text-sm font-bold px-3 py-1.5 rounded-xl tabular-nums">
                          <MapPinIcon size={15} />
                          {liveDistanceMeters !== null
                            ? `À ${formatDistance(liveDistanceMeters)}`
                            : 'GPS en cours…'}
                        </span>
                        {elevationDeltaMeters !== null && Math.abs(elevationDeltaMeters) >= 15 && (
                          <span
                            className={`inline-flex items-center gap-1 text-xs font-bold px-2.5 py-1.5 rounded-xl border tabular-nums ${
                              elevationDeltaMeters > 0
                                ? 'bg-amber-50 text-amber-900 border-amber-200'
                                : 'bg-emerald-50 text-emerald-900 border-emerald-200'
                            }`}
                          >
                            {elevationDeltaMeters > 0 ? (
                              <>
                                <ArrowUpIcon size={13} />+{elevationDeltaMeters} m au-dessus
                              </>
                            ) : (
                              <>
                                <ArrowDownIcon size={13} />
                                {Math.abs(elevationDeltaMeters)} m en dessous
                              </>
                            )}
                          </span>
                        )}
                      </div>
                    ) : (
                      <p className="text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                        Coordonnées GPS en attente — scanne la puce NFC ou le QR Code sur place.
                      </p>
                    )}
                  </div>
                ) : null}
              </section>
            )}

            {/* Carte Interactive */}
            <section>
              <SkiMap
                activeBeacon={showEndRecap ? null : activeBeacon}
                validatedBeacons={validatedBeacons}
                onPositionChange={handlePositionChange}
              />
            </section>

            {/* Balises validées */}
            {validatedBeacons.length > 0 && (
              <section className="space-y-2.5">
                <h2 className="text-xs uppercase tracking-wider text-slate-600 font-bold flex items-center gap-1.5 tabular-nums">
                  <CheckCircleIcon size={15} className="text-emerald-600" />
                  Balises validées ({validatedBeacons.length})
                </h2>
                <div className="bg-white border border-slate-200 rounded-2xl divide-y divide-slate-100 shadow-sm overflow-hidden">
                  {validatedBeacons.map((b) => (
                    <div
                      key={b.id}
                      className="px-4 py-3 flex items-center justify-between gap-3 text-sm"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="w-6 h-6 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 flex items-center justify-center shrink-0">
                          <CheckIcon size={13} />
                        </span>
                        <span className="font-semibold text-slate-800 truncate">
                          <span className="text-slate-500 tabular-nums mr-1">
                            #{String(b.step_number).padStart(2, '0')}
                          </span>
                          {b.name}
                        </span>
                      </div>
                      {b.scanned_at && (
                        <span className="text-xs font-mono text-slate-500 tabular-nums shrink-0">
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
          </div>
        )}

        {/* ONGLET 2 : CARNET D'INDICES */}
        {activePlayerTab === 'clues' && (
          <section className="space-y-3">
            <div className="bg-blue-50 border border-blue-200 rounded-2xl p-3.5 text-xs text-blue-900 leading-relaxed">
              <strong className="font-extrabold">Rappel Chasse au Fût :</strong> ces indices mènent
              uniquement à la balise <strong>Arrivée</strong> (absente de la carte). Dès que vous
              trouvez le Fût, scannez-la pour arrêter votre chrono — même avant d&apos;avoir fini
              toutes vos balises !
            </div>

            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs uppercase tracking-wider text-slate-600 font-bold flex items-center gap-1.5 tabular-nums">
                <TicketIcon size={15} className="text-orange-600" />
                Indices débloqués ({unlockedClues.length})
              </h2>
              {unlockedClues.length > 2 && (
                <button
                  type="button"
                  onClick={() => {
                    const next = !cluesExpandedAll;
                    setCluesExpandedAll(next);
                    setExpandedClueSteps({});
                  }}
                  className="min-h-[44px] px-2.5 text-xs font-semibold text-blue-700 hover:text-blue-900 rounded-lg"
                >
                  {cluesExpandedAll ? 'Tout replier' : 'Tout déplier'}
                </button>
              )}
            </div>

            {unlockedClues.length === 0 ? (
              <div className="bg-white border border-slate-200 rounded-2xl p-5 text-center text-sm text-slate-600 shadow-sm">
                {emptyClueMessage}
              </div>
            ) : (
              <div className="space-y-2.5">
                {unlockedClues.map((clue) => {
                  const isOpen = expandedClueSteps[clue.step_number] ?? cluesExpandedAll;
                  const padded = String(clue.step_number).padStart(2, '0');
                  const isZone = clue.category === 'zone';
                  return (
                    <div
                      key={clue.step_number}
                      className={`clue-ticket animate-ticket-reveal bg-white border border-slate-200 border-l-4 rounded-2xl shadow-sm overflow-hidden ${
                        isZone ? 'border-l-purple-600' : 'border-l-orange-600'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => toggleClue(clue.step_number)}
                        aria-expanded={isOpen}
                        className="w-full min-h-[48px] px-4 py-3 flex items-center justify-between gap-3 text-left"
                      >
                        <div className="flex items-center gap-2">
                          <span
                            className={`text-xs font-extrabold uppercase tracking-wider tabular-nums ${
                              isZone ? 'text-purple-700' : 'text-orange-600'
                            }`}
                          >
                            INDICE #{padded}
                          </span>
                          <span
                            className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full border ${
                              isZone
                                ? 'bg-purple-50 text-purple-700 border-purple-200'
                                : 'bg-slate-100 text-slate-600 border-slate-200'
                            }`}
                          >
                            {isZone ? 'Zone' : 'Détail'}
                          </span>
                        </div>
                        {isOpen ? (
                          <ChevronUpIcon size={17} className="text-slate-400 shrink-0" />
                        ) : (
                          <ChevronDownIcon size={17} className="text-slate-400 shrink-0" />
                        )}
                      </button>
                      {isOpen && (
                        <div className="px-4 pb-4 pt-0.5 border-t border-dashed border-slate-200">
                          <p className="text-sm sm:text-base font-medium text-slate-900 leading-relaxed pt-2.5">
                            {clue.content}
                          </p>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* Pied de page : Aide & Déconnexion */}
        <footer className="pt-3 flex items-center justify-between gap-2 border-t border-slate-200/80">
          <button
            type="button"
            onClick={() => setShowHelpModal(true)}
            className="min-h-[44px] px-3 inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 rounded-xl transition"
          >
            <HelpCircleIcon size={15} />
            Aide &amp; Règles
          </button>

          <button
            type="button"
            onClick={() => setShowLogoutConfirm(true)}
            className="min-h-[44px] px-3 inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-red-700 rounded-xl transition"
          >
            <LogOutIcon size={15} />
            Changer d&apos;équipe
          </button>
        </footer>
      </main>

      {/* Barre fixe en bas d'écran : distance + dénivelé + gros bouton Scanner adapté gants */}
      {canScanNow && (
        <div className="fixed inset-x-0 bottom-0 z-40 bg-white/95 backdrop-blur border-t border-slate-200 shadow-[0_-4px_20px_rgba(15,23,42,0.08)] pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2.5 px-4">
          <div className="max-w-lg mx-auto flex items-center gap-3">
            {!allCourseBeaconsDone && activeHasCoords && (
              <div className="shrink-0 min-w-[78px] bg-slate-100 border border-slate-200 rounded-xl px-2.5 py-1.5 text-center">
                <p className="text-xs font-extrabold text-slate-900 tabular-nums leading-tight">
                  {liveDistanceMeters !== null ? formatDistance(liveDistanceMeters) : 'GPS…'}
                </p>
                {elevationDeltaMeters !== null && Math.abs(elevationDeltaMeters) >= 15 ? (
                  <p
                    className={`text-[10px] font-bold tabular-nums leading-tight mt-0.5 ${
                      elevationDeltaMeters > 0 ? 'text-amber-700' : 'text-emerald-700'
                    }`}
                  >
                    {elevationDeltaMeters > 0
                      ? `↑ +${elevationDeltaMeters} m`
                      : `↓ ${Math.abs(elevationDeltaMeters)} m`}
                  </p>
                ) : (
                  <p className="text-[10px] font-semibold text-slate-500 leading-tight mt-0.5">
                    Cible #{team.current_step + 1}
                  </p>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowQrScanner(true)}
              className={`flex-1 min-h-[54px] active:scale-[0.99] rounded-2xl text-sm sm:text-base font-extrabold text-white shadow-sm transition flex items-center justify-center gap-2.5 px-4 ${
                allCourseBeaconsDone
                  ? 'bg-emerald-600 hover:bg-emerald-700'
                  : 'bg-blue-700 hover:bg-blue-800'
              }`}
            >
              <QrCodeIcon size={20} />
              <span>
                {allCourseBeaconsDone
                  ? "Scanner l'Arrivée (Fût)"
                  : 'Scanner un QR Code'}
              </span>
            </button>
          </div>
        </div>
      )}

      <QrScannerModal
        open={showQrScanner}
        onClose={handleCloseQrScanner}
        onDetectedToken={handleDetectedQrToken}
      />

      {showHelpModal && (
        <HelpModal
          onClose={() => setShowHelpModal(false)}
          plannedEndTime={teamState.gameSettings?.planned_end_time}
          gpsPenaltyMinutes={teamState.gameSettings?.gps_penalty_minutes ?? 10}
        />
      )}

      {/* Modale de confirmation de déconnexion */}
      {showLogoutConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="logout-dialog-title"
          className="fixed inset-0 z-[100] bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="bg-white border border-slate-200 rounded-2xl max-w-sm w-full p-5 space-y-4 shadow-xl">
            <div className="space-y-1.5">
              <h2 id="logout-dialog-title" className="text-lg font-extrabold text-slate-900">
                Changer d&apos;équipe ?
              </h2>
              <p className="text-sm text-slate-600">
                Tu seras déconnecté de <strong>{team.name}</strong> sur ce téléphone. Ta
                progression reste sauvegardée.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={loggingOut}
                onClick={() => setShowLogoutConfirm(false)}
                className="min-h-[46px] px-4 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl text-sm font-bold transition"
              >
                Annuler
              </button>
              <button
                type="button"
                disabled={loggingOut}
                onClick={() => void handleLogoutConfirmed()}
                className="min-h-[46px] px-4 bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white rounded-xl text-sm font-bold transition"
              >
                {loggingOut ? 'Déconnexion…' : 'Déconnecter'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function HelpModal({
  onClose,
  plannedEndTime,
  gpsPenaltyMinutes = 10,
}: {
  onClose: () => void;
  plannedEndTime?: string | null;
  gpsPenaltyMinutes?: number;
}) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="help-dialog-title"
      className="fixed inset-0 z-[100] bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full max-h-[88dvh] flex flex-col p-5 gap-4 shadow-xl text-slate-900">
        <div className="flex items-start justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2">
            <HelpCircleIcon size={20} className="text-blue-700" />
            <h2 id="help-dialog-title" className="text-lg font-extrabold">
              Aide &amp; Règles
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            className="min-h-[44px] min-w-[44px] -mr-2 -mt-2 flex items-center justify-center rounded-xl hover:bg-slate-100 text-slate-500"
          >
            <XIcon size={18} />
          </button>
        </div>

        <div className="overflow-y-auto pr-0.5">
          <GameRules
            plannedEndTime={plannedEndTime}
            gpsPenaltyMinutes={gpsPenaltyMinutes}
            compact
          />
        </div>

        <button
          type="button"
          onClick={onClose}
          className="w-full min-h-[48px] bg-blue-700 hover:bg-blue-800 text-white rounded-xl text-sm font-bold transition shrink-0"
        >
          Compris
        </button>
      </div>
    </div>
  );
}

export default function HomePage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-dvh bg-alpine-topo text-slate-700 font-semibold p-6 flex items-center justify-center">
          Chargement…
        </div>
      }
    >
      <HomeContent />
    </Suspense>
  );
}
