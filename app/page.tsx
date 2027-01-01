'use client';

import { memo, useCallback, useEffect, useRef, useState, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import dynamic from 'next/dynamic';
import CseMirusLogo from '@/components/CseMirusLogo';
import GameRules from '@/components/GameRules';
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ClockIcon,
  EyeIcon,
  EyeOffIcon,
  FlagIcon,
  HelpCircleIcon,
  LogOutIcon,
  MapIcon,
  QrCodeIcon,
  RefreshIcon,
  TicketIcon,
  TrophyIcon,
  WifiOffIcon,
  XIcon,
} from '@/components/Icons';
import { formatDistance, getDistanceMeters } from '@/lib/distance';
import { plural } from '@/lib/format';
import { formatDurationFR, formatTimeShortFR } from '@/lib/san-sicario';
import type { GameSettings, TeamStateResponse } from '@/lib/types';

const QrScannerModal = dynamic(() => import('@/components/QrScannerModal'), {
  ssr: false,
});

const SkiMap = dynamic(() => import('@/components/SkiMap'), {
  ssr: false,
  loading: () => (
    <div
      className="w-full h-[380px] rounded-sm border-2 border-[#0E0E0E] bg-[#ECEAE4] animate-pulse flex items-center justify-center text-sm font-mono font-bold text-[#6B6A66]"
      aria-label="Chargement de la carte"
    >
      CHARGEMENT DE LA CARTE…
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
const CACHED_TEAM_STATE_KEY = 'rallye_cached_team_state';
const DEFINITIVE_SCAN_ERROR_STATUSES = new Set([400, 403, 404, 409, 423]);

function readCachedTeamState(): TeamStateResponse | null {
  try {
    const activeTeamId = localStorage.getItem(ACTIVE_TEAM_STORAGE_KEY);
    if (!activeTeamId) return null;
    const raw = localStorage.getItem(CACHED_TEAM_STATE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as TeamStateResponse | null;
    if (!parsed || !parsed.team || parsed.team.id !== activeTeamId) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writeCachedTeamState(data: TeamStateResponse): void {
  try {
    localStorage.setItem(CACHED_TEAM_STATE_KEY, JSON.stringify(data));
  } catch {
    // Ignore storage quota errors
  }
}

function clearCachedTeamState(): void {
  try {
    localStorage.removeItem(CACHED_TEAM_STATE_KEY);
  } catch {
    // Ignore storage errors
  }
}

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
  const [isOfflineCached, setIsOfflineCached] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [userPos, setUserPos] = useState<[number, number] | null>(null);
  const [userAlt, setUserAlt] = useState<number | null>(null);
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

  const teamStateRef = useRef<TeamStateResponse | null>(null);
  const lastStateJsonRef = useRef<string | null>(null);
  const lastTeamStepRef = useRef<{ id: string; step: number } | null>(null);
  const teamStateEtagRef = useRef<string | null>(null);
  const inFlightLoadRef = useRef<Promise<void> | null>(null);
  const lastWakeReloadRef = useRef<number>(0);
  const realtimeSubscribedRef = useRef(false);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const initializedCluesCollapseRef = useRef(false);
  const redirectingToLobbyRef = useRef(false);
  const syncInFlightRef = useRef(false);

  const handleCloseQrScanner = useCallback(() => {
    setShowQrScanner(false);
  }, []);

  const handleMapPositionChange = useCallback(
    (pos: [number, number] | null, alt?: number | null) => {
      setUserPos(pos);
      setUserAlt(typeof alt === 'number' && Number.isFinite(alt) ? alt : null);
    },
    []
  );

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
    async (options?: { showSpinner?: boolean; notifyOnAdvance?: boolean; force?: boolean }) => {
      if (inFlightLoadRef.current && !options?.showSpinner && !options?.force) {
        return inFlightLoadRef.current;
      }

      const showSpinner = options?.showSpinner ?? false;
      const notifyOnAdvance = options?.notifyOnAdvance ?? false;
      const force = options?.force ?? false;
      if (showSpinner) setRefreshing(true);

      const task = (async () => {
        try {
          const headers: HeadersInit = {};
          if (teamStateEtagRef.current && !showSpinner && !force) {
            headers['If-None-Match'] = teamStateEtagRef.current;
          }

          const res = await fetch('/api/team/state', {
            cache: 'no-store',
            headers,
            signal: AbortSignal.timeout(8000),
          });

          if (res.status === 304) {
            setIsOfflineCached(false);
            return;
          }

          if (!res.ok) {
            if (res.status === 401 || res.status === 404) {
              redirectingToLobbyRef.current = false;
              setRedirectingToLobby(false);
              setIsOfflineCached(false);
              teamStateEtagRef.current = null;
              lastStateJsonRef.current = null;
              lastTeamStepRef.current = null;
              clearCachedTeamState();
              try {
                localStorage.removeItem(ACTIVE_TEAM_STORAGE_KEY);
              } catch {
                // Ignore storage errors
              }
              teamStateRef.current = null;
              setTeamState(null);
            }
            return;
          }

          const nextEtag = res.headers.get('etag');
          if (nextEtag) teamStateEtagRef.current = nextEtag;

          const data = (await res.json()) as TeamStateResponse;
          setIsOfflineCached(false);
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
            clearCachedTeamState();
            if (!redirectingToLobbyRef.current) {
              redirectingToLobbyRef.current = true;
              teamStateEtagRef.current = null;
              lastStateJsonRef.current = null;
              lastTeamStepRef.current = null;
              setRedirectingToLobby(true);
              window.location.replace('/lobby');
            }
            return;
          }

          writeCachedTeamState(data);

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
          teamStateRef.current = data;
          setTeamState(data);
        } catch {
          // Hors-ligne / zone blanche : restaurer le dernier état mis en cache plutôt que renvoyer au login
          if (!lastStateJsonRef.current) {
            const cached = readCachedTeamState();
            if (cached) {
              if (!initializedCluesCollapseRef.current && cached.unlockedClues.length > 0) {
                setCluesExpandedAll(cached.unlockedClues.length <= 3);
                initializedCluesCollapseRef.current = true;
              }
              lastStateJsonRef.current = JSON.stringify(cached);
              lastTeamStepRef.current = { id: cached.team.id, step: cached.team.current_step };
              teamStateRef.current = cached;
              setTeamState(cached);
              setIsOfflineCached(true);
            }
          } else {
            setIsOfflineCached(true);
          }
        } finally {
          if (!redirectingToLobbyRef.current) {
            setLoading(false);
          }
          if (showSpinner) setRefreshing(false);
          inFlightLoadRef.current = null;
        }
      })();

      inFlightLoadRef.current = task;
      return task;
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

        let delivered = false;
        let definitiveRejection = false;
        for (let attempt = 0; attempt < 3; attempt++) {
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
              delivered = true;
              break;
            }
            if (DEFINITIVE_SCAN_ERROR_STATUSES.has(res.status)) {
              const errData = (await res.json().catch(() => ({}))) as { error?: string };
              if (errData.error) {
                rejectedMessages.push(errData.error);
              }
              definitiveRejection = true;
              break;
            }
            if (res.status === 429 && attempt < 2) {
              const retryAfterRaw = Number.parseInt(res.headers.get('Retry-After') || '3', 10);
              const retryAfterSec = Number.isFinite(retryAfterRaw)
                ? Math.min(10, Math.max(1, retryAfterRaw))
                : 3;
              await new Promise((resolve) => setTimeout(resolve, retryAfterSec * 1000));
              continue;
            }
            break;
          } catch {
            break;
          }
        }
        if (!delivered && !definitiveRejection) {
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
      void loadTeamState({ notifyOnAdvance: Boolean(lastTeamStepRef.current) });
    };
    const onVisibleReload = () => {
      if (document.hidden) return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      const now = Date.now();
      // Évite la rafale focus + pageshow + visibilitychange au déverrouillage d'écran
      if (now - lastWakeReloadRef.current < 4000) return;
      lastWakeReloadRef.current = now;
      void syncOfflineScans();
      void loadTeamState({ notifyOnAdvance: Boolean(lastTeamStepRef.current) });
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

  useEffect(() => {
    teamStateRef.current = teamState;
  }, [teamState]);

  // Abonnement Realtime léger (importé paresseusement après authentification) :
  // applique directement les broadcasts/paramètres sans tempête de requêtes HTTP simultanées
  const activeTeamId = teamState?.team.id ?? null;
  const activeIsCompleted = teamState?.isCompleted ?? false;
  const activeGameStatus = teamState?.gameStatus ?? 'running';

  useEffect(() => {
    if (!activeTeamId) return;
    let cancelled = false;
    let cleanupChannel: (() => void) | null = null;
    let jitterTimer: ReturnType<typeof setTimeout> | null = null;
    realtimeSubscribedRef.current = false;

    void import('@/lib/client-supabase')
      .then(({ getBrowserSupabase }) => {
        if (cancelled) return;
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
            (payload) => {
              const row = payload.new as Partial<GameSettings> | undefined;
              const prev = teamStateRef.current;
              if (!row || !prev) {
                void loadTeamState({ notifyOnAdvance: false, force: true });
                return;
              }

              const prevSettings = prev.gameSettings;
              const nextPhase = row.phase ?? prevSettings?.phase;
              const nextStarted =
                typeof row.is_started === 'boolean'
                  ? row.is_started
                  : (prevSettings?.is_started ?? true);
              const nextGameStatus: TeamStateResponse['gameStatus'] =
                nextPhase === 'finished' ? 'finished' : prev.gameStatus;

              const phaseTransitioned = Boolean(
                (prevSettings && prevSettings.phase !== nextPhase) ||
                  (prevSettings && prevSettings.is_started !== nextStarted) ||
                  prev.gameStatus !== nextGameStatus
              );

              const mergedSettings: GameSettings = {
                phase: nextPhase,
                planned_start_time:
                  'planned_start_time' in row
                    ? (row.planned_start_time ?? null)
                    : (prevSettings?.planned_start_time ?? null),
                planned_end_time:
                  'planned_end_time' in row
                    ? (row.planned_end_time ?? null)
                    : (prevSettings?.planned_end_time ?? null),
                is_started: nextStarted,
                registrations_open:
                  typeof row.registrations_open === 'boolean'
                    ? row.registrations_open
                    : (prevSettings?.registrations_open ?? true),
                allow_reverse:
                  typeof row.allow_reverse === 'boolean'
                    ? row.allow_reverse
                    : prevSettings?.allow_reverse,
                broadcast_message:
                  'broadcast_message' in row
                    ? (row.broadcast_message ?? null)
                    : (prevSettings?.broadcast_message ?? null),
                broadcast_updated_at:
                  'broadcast_updated_at' in row
                    ? (row.broadcast_updated_at ?? null)
                    : (prevSettings?.broadcast_updated_at ?? null),
                gps_penalty_minutes:
                  typeof row.gps_penalty_minutes === 'number'
                    ? row.gps_penalty_minutes
                    : (prevSettings?.gps_penalty_minutes ?? 10),
                updated_at: row.updated_at ?? prevSettings?.updated_at ?? null,
              };

              const nextState: TeamStateResponse = {
                ...prev,
                gameStatus: nextGameStatus,
                gameSettings: mergedSettings,
              };

              teamStateRef.current = nextState;
              lastStateJsonRef.current = JSON.stringify(nextState);
              if (nextStarted || prev.team.is_test || nextGameStatus === 'finished') {
                writeCachedTeamState(nextState);
              }
              setTeamState(nextState);

              if (phaseTransitioned) {
                // Petit jitter aléatoire (0-800 ms) pour éviter un pic simultané sur le serveur
                if (jitterTimer) clearTimeout(jitterTimer);
                jitterTimer = setTimeout(() => {
                  void loadTeamState({ notifyOnAdvance: false, force: true });
                }, Math.floor(Math.random() * 800));
              }
            }
          )
          .subscribe((status) => {
            realtimeSubscribedRef.current = status === 'SUBSCRIBED';
          });

        cleanupChannel = () => {
          realtimeSubscribedRef.current = false;
          void supabase.removeChannel(channel);
        };
      })
      .catch(() => {
        // Fallback polling uniquement
      });

    return () => {
      cancelled = true;
      if (jitterTimer) clearTimeout(jitterTimer);
      cleanupChannel?.();
    };
  }, [activeTeamId, loadTeamState]);

  // Synchronisation automatique adaptative (30 s si Realtime actif, 15 s sinon, avec ETag 304)
  useEffect(() => {
    if (!activeTeamId || (activeIsCompleted && activeGameStatus === 'finished')) {
      return;
    }

    let lastPollAt = Date.now();
    const intervalId = setInterval(() => {
      if (document.hidden) return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      const targetInterval = realtimeSubscribedRef.current ? 30_000 : 15_000;
      const now = Date.now();
      if (now - lastPollAt < targetInterval) return;
      lastPollAt = now;
      void loadTeamState({ notifyOnAdvance: true });
    }, 5_000);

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

    teamStateEtagRef.current = null;
    lastStateJsonRef.current = null;
    lastTeamStepRef.current = null;
    initializedCluesCollapseRef.current = false;
    setIsOfflineCached(false);
    clearCachedTeamState();
    try {
      localStorage.removeItem(ACTIVE_TEAM_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
    setSyncMsg(null);
    teamStateRef.current = null;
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
      <div className="min-h-dvh bg-alpine-topo text-[#0E0E0E] flex items-center justify-center p-6">
        <div className="bg-white border-2 border-[#0E0E0E] rounded-sm px-6 py-4 shadow-[4px_4px_0px_#0E0E0E] flex items-center gap-3 text-sm font-bold text-[#0E0E0E]">
          <RefreshIcon size={18} className="animate-spin text-[#FF3B00]" />
          {redirectingToLobby ? "Redirection vers la salle d'attente…" : 'Chargement du rallye…'}
        </div>
      </div>
    );
  }

  // ÉCRAN CONNEXION / INSCRIPTION ÉQUIPE — MIRUS COR
  if (!teamState) {
    return (
      <div className="min-h-dvh bg-alpine-topo text-[#0E0E0E] flex flex-col justify-center px-4 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        <div className="max-w-lg w-full mx-auto space-y-4">
          <div className="bg-white border-2 border-[#0E0E0E] rounded-sm shadow-[4px_4px_0px_#0E0E0E] overflow-hidden">
            {/* Spatule Mirus Cor + Logo CSE Animations */}
            <div className="mirus-topsheet-hero text-white px-6 pt-10 pb-6 text-center">
              <div className="inline-flex flex-col items-center">
                <h1 className="text-[30px] sm:text-[34px] font-black tracking-[-0.05em] leading-[0.88] lowercase drop-shadow-sm">
                  rallye
                  <br />
                  des neiges
                </h1>
                <div className="mt-4">
                  <CseMirusLogo variant="hero" />
                </div>
              </div>
              <div className="mt-4 pt-2.5 border-t border-white/30 flex items-center justify-between text-[11px] font-mono font-bold tracking-wider">
                <span>SAN SICARIO</span>
                <span>VIA LATTEA</span>
                <span>CHASSE AU FÛT</span>
              </div>
            </div>

            <div className="p-5 sm:p-6">
              <div className="grid grid-cols-2 gap-1 bg-[#0E0E0E] p-1 rounded-sm mb-5">
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode('login');
                    setAuthError('');
                  }}
                  className={`min-h-[44px] rounded-[2px] text-xs sm:text-sm font-extrabold uppercase tracking-wider transition ${
                    authMode === 'login'
                      ? 'bg-[#C42900] text-white'
                      : 'text-white/75 hover:text-white'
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
                  className={`min-h-[44px] rounded-[2px] text-xs sm:text-sm font-extrabold uppercase tracking-wider transition ${
                    authMode === 'register'
                      ? 'bg-[#C42900] text-white'
                      : 'text-white/75 hover:text-white'
                  }`}
                >
                  Créer équipe
                </button>
              </div>

              {authMode === 'register' && !registrationsOpen && (
                <div
                  role="status"
                  className="mb-4 flex items-start gap-2.5 text-[#0E0E0E] bg-[#FFF1EC] border-2 border-[#FF3B00] rounded-sm px-3.5 py-2.5 text-sm font-semibold"
                >
                  <ClockIcon size={18} className="shrink-0 mt-0.5 text-[#FF3B00]" />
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
                    className="block text-xs font-mono font-bold uppercase tracking-wider text-[#0E0E0E] mb-1.5"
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
                    className="w-full min-h-[48px] px-4 py-2.5 rounded-sm bg-[#F6F5F2] border-2 border-[#0E0E0E]/25 text-[#0E0E0E] text-base font-bold placeholder:text-[#6B6A66] focus:bg-white focus:border-[#FF3B00] outline-none transition"
                  />
                </div>

                <div>
                  <label
                    htmlFor="team-password-input"
                    className="block text-xs font-mono font-bold uppercase tracking-wider text-[#0E0E0E] mb-1.5"
                  >
                    Mot de passe{' '}
                    {authMode === 'register' ? (
                      <span className="font-normal normal-case font-sans text-[#6B6A66]">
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
                      className="w-full min-h-[48px] pl-4 pr-12 py-2.5 rounded-sm bg-[#F6F5F2] border-2 border-[#0E0E0E]/25 text-[#0E0E0E] text-base font-bold placeholder:text-[#6B6A66] focus:bg-white focus:border-[#FF3B00] outline-none transition"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={
                        showPassword ? 'Masquer le mot de passe' : 'Afficher le mot de passe'
                      }
                      className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[44px] min-w-[44px] flex items-center justify-center text-[#6B6A66] hover:text-[#0E0E0E] rounded-sm transition"
                    >
                      {showPassword ? <EyeOffIcon size={18} /> : <EyeIcon size={18} />}
                    </button>
                  </div>
                </div>

                {authError && (
                  <div
                    role="alert"
                    className="flex items-start gap-2.5 text-red-900 bg-red-50 border-2 border-red-600 rounded-sm px-3.5 py-2.5 text-sm font-semibold"
                  >
                    <AlertTriangleIcon size={18} className="shrink-0 mt-0.5 text-red-600" />
                    <span>{authError}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submittingAuth || (authMode === 'register' && !registrationsOpen)}
                  className={`w-full min-h-[52px] px-4 py-3 rounded-sm font-black text-sm uppercase tracking-wider text-white transition active:scale-[0.99] disabled:opacity-60 flex items-center justify-center gap-2 ${
                    authMode === 'register'
                      ? 'bg-[#C42900] hover:bg-[#A62200]'
                      : 'bg-[#0E0E0E] hover:bg-[#C42900]'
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
              className="min-h-[44px] px-4 inline-flex items-center gap-2 text-xs font-bold text-[#6B6A66] hover:text-[#0E0E0E] rounded-sm transition"
            >
              <HelpCircleIcon size={15} />
              Aide &amp; Règles du rallye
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

  // TABLEAU DE BORD ÉQUIPE — MIRUS COR PLEIN SOLEIL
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

  const showEndRecap = isArrivalValidated || effectiveGameStatus === 'finished';
  const canScanNow =
    effectiveGameStatus === 'running' && !isArrivalValidated && (hasRoute || isCompleted);

  const plannedEndLabel = teamState.gameSettings?.planned_end_time
    ? formatTimeShortFR(teamState.gameSettings.planned_end_time)
    : null;

  const distanceToTargetMeters =
    userPos && activeHasCoords
      ? getDistanceMeters(userPos[0], userPos[1], activeBeacon.latitude!, activeBeacon.longitude!)
      : null;
  const targetAltitude =
    activeBeacon && typeof activeBeacon.altitude === 'number' && Number.isFinite(activeBeacon.altitude)
      ? Math.round(activeBeacon.altitude)
      : null;
  const altitudeDeltaMeters =
    targetAltitude !== null && userAlt !== null ? targetAltitude - userAlt : null;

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
    ? 'bg-emerald-600 text-white border-emerald-600'
    : effectiveGameStatus === 'waiting'
      ? 'bg-[#0E0E0E] text-white border-[#0E0E0E]'
      : effectiveGameStatus === 'finished'
        ? 'bg-[#0E0E0E] text-white border-[#0E0E0E]'
        : allCourseBeaconsDone
          ? 'bg-[#C42900] text-white border-[#C42900]'
          : hasRoute
            ? 'bg-[#C42900] text-white border-[#C42900]'
            : 'bg-[#F6F5F2] text-[#0E0E0E] border-[#0E0E0E]/30';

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
      className={`min-h-dvh bg-alpine-topo text-[#0E0E0E] ${
        canScanNow
          ? 'pb-[calc(5.75rem+env(safe-area-inset-bottom))]'
          : 'pb-[max(2.5rem,env(safe-area-inset-bottom))]'
      }`}
    >
      {/* Header sticky Mirus Cor */}
      <header className="sticky top-0 z-40 bg-white border-b-2 border-[#0E0E0E] pt-[env(safe-area-inset-top)]">
        <div className="h-2.5 mirus-chevron-bar" aria-hidden="true" />
        <div className="max-w-lg mx-auto px-4 py-2.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <CseMirusLogo variant="compact" />
              <div className="min-w-0">
                <h1 className="font-black text-base leading-tight tracking-tight text-[#0E0E0E] truncate">
                  {team.name}
                </h1>
                <p className="text-[11px] font-mono font-medium text-[#6B6A66] tabular-nums flex items-center gap-1.5 flex-wrap mt-0.5">
                  <span className="font-bold text-[#0E0E0E]">
                    {hasRoute
                      ? `${String(team.current_step).padStart(2, '0')}/${String(team.total_steps).padStart(2, '0')}`
                      : 'PARCOURS EN ATTENTE'}
                  </span>
                  {effectiveGameStatus === 'running' &&
                    !isArrivalValidated &&
                    teamState.gameStartedAt && (
                      <LiveRaceElapsed
                        gameStartedAt={teamState.gameStartedAt}
                        penaltyMinutes={team.penalty_minutes ?? 0}
                      />
                    )}
                  {plannedEndLabel && plannedEndLabel !== '—' && (
                    <>
                      <span aria-hidden="true">•</span>
                      <span className="font-bold uppercase">FIN {plannedEndLabel}</span>
                    </>
                  )}
                  {lastSyncedAt && (
                    <>
                      <span aria-hidden="true" className="hidden sm:inline">
                        •
                      </span>
                      <span className="hidden sm:inline">
                        MÀJ {formatTimeShortFR(lastSyncedAt).replace('h', ':')}
                      </span>
                    </>
                  )}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {team.is_test && teamState.gameSettings?.is_started === false && (
                <span className="px-2 py-1 rounded-sm text-[10px] font-mono font-bold uppercase tracking-wider border bg-[#0E0E0E] text-white border-[#0E0E0E]">
                  TEST
                </span>
              )}
              <span
                className={`px-2 py-1 rounded-sm text-[11px] font-mono font-bold uppercase tracking-wider border ${gameStatusBadgeClass}`}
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
                className="min-h-[40px] min-w-[40px] bg-[#F6F5F2] hover:bg-[#E8E6E0] disabled:opacity-60 border border-[#0E0E0E]/20 rounded-sm flex items-center justify-center text-[#0E0E0E] transition"
              >
                <RefreshIcon size={16} className={refreshing ? 'animate-spin' : ''} />
              </button>
            </div>
          </div>

          {/* Barre de progression segmentée Mirus Cor */}
          {hasRoute ? (
            <div className="space-y-1">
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
                      className={`h-2 flex-1 transition-colors ${
                        isDone
                          ? 'bg-[#0E0E0E]'
                          : isCurrent
                            ? 'bg-[#FF3B00]'
                            : 'bg-[#E2E0DA]'
                      }`}
                    />
                  );
                })}
              </div>
              <div className="flex justify-between text-[10px] font-mono text-[#6B6A66] leading-none tabular-nums">
                <span>01</span>
                {!isCompleted && !isArrivalValidated ? (
                  <span className="text-[#C42900] font-bold">
                    ▲ CIBLE {String(team.current_step + 1).padStart(2, '0')}
                  </span>
                ) : (
                  <span className="text-[#0E0E0E] font-bold">PARCOURS COMPLET</span>
                )}
                <span>{String(team.total_steps).padStart(2, '0')}</span>
              </div>
            </div>
          ) : (
            <div className="h-2 w-full bg-[#E2E0DA] overflow-hidden">
              <div className="h-full w-1/4 bg-[#0E0E0E]/30" />
            </div>
          )}

          {/* Sélecteur d'onglets : Course vs Carnet d'indices */}
          <nav
            aria-label="Vues du jeu"
            className="grid grid-cols-2 gap-1 bg-[#0E0E0E] p-1 rounded-sm"
          >
            <button
              type="button"
              onClick={() => setActivePlayerTab('course')}
              className={`min-h-[42px] rounded-[2px] text-xs font-extrabold uppercase tracking-wider transition flex items-center justify-center gap-1.5 ${
                activePlayerTab === 'course'
                  ? 'bg-[#C42900] text-white'
                  : 'text-white/75 hover:text-white'
              }`}
            >
              <MapIcon size={15} />
              <span>Course</span>
            </button>
            <button
              type="button"
              onClick={() => setActivePlayerTab('clues')}
              className={`min-h-[42px] rounded-[2px] text-xs font-extrabold uppercase tracking-wider transition flex items-center justify-center gap-1.5 ${
                activePlayerTab === 'clues'
                  ? 'bg-[#C42900] text-white'
                  : 'text-white/75 hover:text-white'
              }`}
            >
              <TicketIcon size={15} />
              <span>Indices</span>
              <span className="px-1.5 py-0.5 rounded-[2px] text-[10px] font-mono font-black tabular-nums bg-white text-[#0E0E0E]">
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
            className="bg-[#0E0E0E] text-white border-2 border-[#0E0E0E] rounded-sm overflow-hidden shadow-[4px_4px_0px_#FF3B00]"
          >
            <div className="h-1.5 mirus-hazard" aria-hidden="true" />
            <div className="p-3.5 flex items-start gap-2.5 text-sm font-semibold">
              <span className="px-1.5 py-0.5 bg-[#C42900] text-white font-mono text-[11px] font-black uppercase shrink-0 mt-0.5">
                INFO
              </span>
              <p className="leading-snug text-white/95">{teamState.gameSettings.broadcast_message}</p>
            </div>
          </div>
        )}

        {/* Alerte automatique 30 min avant l'heure limite (composant isolé, check toutes les 15 s) */}
        {effectiveGameStatus === 'running' &&
          !isArrivalValidated &&
          teamState.gameSettings?.planned_end_time && (
            <CutoffWarningBanner
              plannedEndTime={teamState.gameSettings.planned_end_time}
              plannedEndLabel={plannedEndLabel}
            />
          )}

        {/* Écran récapitulatif de fin de course (Arrivée validée OU partie terminée) */}
        {showEndRecap && (
          <section
            className={`rounded-sm border-2 border-[#0E0E0E] overflow-hidden ${
              isArrivalValidated
                ? 'bg-[#0E0E0E] text-white shadow-[4px_4px_0px_#FF3B00]'
                : 'bg-[#0E0E0E] text-white shadow-[4px_4px_0px_#0E0E0E]'
            }`}
          >
            <div className="mirus-carbon-chevrons p-5 border-b border-white/15">
              <div className="flex items-start gap-3.5">
                <div
                  className={`w-12 h-12 rounded-sm flex items-center justify-center shrink-0 ${
                    isArrivalValidated
                      ? 'bg-[#FF3B00] text-white swallowtail-bottom pb-1.5'
                      : 'bg-white/10 text-[#FF3B00] border border-white/20'
                  }`}
                >
                  {isArrivalValidated ? <TrophyIcon size={24} /> : <FlagIcon size={24} />}
                </div>
                <div className="min-w-0">
                  <p className="text-[11px] font-mono font-bold uppercase tracking-widest text-[#FF6A3D]">
                    {isArrivalValidated ? 'ARRIVÉE VALIDÉE' : 'RALLYE CLÔTURÉ'}
                  </p>
                  <h2 className="text-xl font-black leading-tight mt-0.5">
                    {isArrivalValidated ? 'Fût trouvé !' : 'Rallye terminé'}
                  </h2>
                  <p className="text-xs mt-1.5 leading-relaxed text-white/75">
                    {isArrivalValidated
                      ? `Votre chrono a été arrêté à ${formatTimeShortFR(team.finished_at)}. Rendez-vous au point d'arrivée pour le classement final !`
                      : "Les scans sont clôturés. Rejoignez le point d'arrivée pour l'annonce des résultats."}
                  </p>
                </div>
              </div>
            </div>

            <div className="p-4 grid grid-cols-2 gap-2.5 font-mono">
              <div className="bg-[#171717] border border-white/15 p-3 rounded-sm">
                <p className="text-[10px] font-bold uppercase tracking-wider text-white/60">
                  Balises validées
                </p>
                <p className="text-xl font-black tabular-nums mt-0.5 text-white">
                  {String(team.current_step).padStart(2, '0')} / {String(team.total_steps).padStart(2, '0')}
                </p>
              </div>
              <div className="bg-[#171717] border border-white/15 p-3 rounded-sm">
                <p className="text-[10px] font-bold uppercase tracking-wider text-white/60">
                  Temps net
                </p>
                <p className="text-xl font-black tabular-nums mt-0.5 text-[#FF6A3D]">
                  {team.net_elapsed_ms != null ? formatDurationFR(team.net_elapsed_ms) : '—'}
                </p>
                {(team.penalty_minutes ?? 0) > 0 && (
                  <p className="text-[10px] font-bold text-amber-400 mt-0.5 tabular-nums">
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
            className="bg-white border-2 border-[#0E0E0E] rounded-sm p-4 flex items-start gap-3 text-sm font-semibold text-[#0E0E0E] shadow-[3px_3px_0px_#0E0E0E]"
          >
            <ClockIcon size={19} className="shrink-0 mt-0.5 text-[#FF3B00]" />
            <span>
              En attente du départ — les scans seront activés dès le lancement par
              l&apos;organisation.
            </span>
          </div>
        )}

        {syncMsg && (
          <div
            role="status"
            className={`rounded-sm px-4 py-3 text-sm font-bold flex justify-between items-center gap-3 border-2 ${
              syncMsg.tone === 'warning'
                ? 'bg-[#FFF1EC] border-[#FF3B00] text-[#0E0E0E]'
                : 'bg-white border-emerald-600 text-emerald-950'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {syncMsg.tone === 'warning' ? (
                <AlertTriangleIcon size={17} className="shrink-0 text-[#FF3B00]" />
              ) : (
                <CheckCircleIcon size={17} className="shrink-0 text-emerald-600" />
              )}
              <span>{syncMsg.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setSyncMsg(null)}
              aria-label="Fermer la notification"
              className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center rounded-sm hover:bg-black/5 transition"
            >
              <XIcon size={16} />
            </button>
          </div>
        )}

        {isOfflineCached && pendingOfflineCount === 0 && (
          <div
            role="status"
            className="bg-white border-2 border-[#0E0E0E] rounded-sm overflow-hidden shadow-[3px_3px_0px_#0E0E0E]"
          >
            <div className="h-1.5 mirus-hazard" aria-hidden="true" />
            <div className="p-3.5 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 text-xs sm:text-sm font-bold text-[#0E0E0E] min-w-0">
                <WifiOffIcon size={18} className="shrink-0 text-[#FF3B00]" />
                <span>Mode hors-ligne — carte et indices en cache local.</span>
              </div>
              <button
                type="button"
                disabled={refreshing}
                onClick={() => void loadTeamState({ showSpinner: true, notifyOnAdvance: true })}
                className="min-h-[44px] px-3.5 bg-[#0E0E0E] hover:bg-[#C42900] disabled:opacity-60 text-white rounded-sm text-xs font-black uppercase tracking-wider shrink-0 transition"
              >
                Réessayer
              </button>
            </div>
          </div>
        )}

        {pendingOfflineCount > 0 && (
          <div className="bg-white border-2 border-[#0E0E0E] rounded-sm overflow-hidden shadow-[3px_3px_0px_#0E0E0E]">
            <div className="h-1.5 mirus-hazard" aria-hidden="true" />
            <div className="p-3.5 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 text-sm font-bold text-[#0E0E0E] min-w-0">
                <WifiOffIcon size={18} className="shrink-0 text-[#FF3B00]" />
                <span className="tabular-nums">
                  {plural(pendingOfflineCount, 'scan en attente', 'scans en attente')} de réseau
                </span>
              </div>
              <button
                type="button"
                onClick={() => void syncOfflineScans()}
                className="min-h-[44px] px-4 bg-[#0E0E0E] hover:bg-[#C42900] text-white rounded-sm text-xs font-black uppercase tracking-wider shrink-0 transition"
              >
                Synchroniser
              </button>
            </div>
          </div>
        )}

        {/* ONGLET 1 : COURSE (gardé monté via CSS hidden pour ne jamais détruire Leaflet ni le GPS au changement d'onglet) */}
        <div className={activePlayerTab === 'course' ? 'space-y-4' : 'hidden'}>
          {!showEndRecap && (
            <section>
              {!hasRoute ? (
                <div className="bg-white border-2 border-[#0E0E0E] rounded-sm p-5 shadow-[4px_4px_0px_#0E0E0E] flex items-start gap-3">
                  <ClockIcon size={20} className="text-[#FF3B00] shrink-0 mt-0.5" />
                  <div>
                    <p className="text-sm font-black text-[#0E0E0E]">Parcours en attente</p>
                    <p className="text-xs text-[#6B6A66] mt-0.5">
                      L&apos;organisation n&apos;a pas encore attribué les parcours. Actualise dans
                      quelques instants.
                    </p>
                  </div>
                </div>
              ) : allCourseBeaconsDone ? (
                <div className="bg-[#0E0E0E] text-white border-2 border-[#0E0E0E] rounded-sm p-5 shadow-[4px_4px_0px_#FF3B00] space-y-2.5">
                  <div className="flex items-center gap-2 text-[#FF6A3D] font-black text-base uppercase tracking-tight">
                    <FlagIcon size={20} />
                    <span>Toutes vos balises sont validées !</span>
                  </div>
                  <p className="text-sm text-white/85 leading-relaxed">
                    Ouvre tes <strong>Indices</strong> pour localiser le Fût et scanner la balise{' '}
                    <strong>Arrivée</strong> afin d&apos;arrêter ton chrono.
                  </p>
                  <button
                    type="button"
                    onClick={() => setActivePlayerTab('clues')}
                    className="min-h-[44px] px-4 bg-[#C42900] hover:bg-[#A62200] text-white rounded-sm text-xs font-black uppercase tracking-wider inline-flex items-center gap-1.5 transition"
                  >
                    <TicketIcon size={15} />
                    Ouvrir mes {plural(unlockedClues.length, 'indice')}
                  </button>
                </div>
              ) : activeBeacon ? (
                <div className="bg-white border-2 border-[#0E0E0E] rounded-sm overflow-hidden shadow-[4px_4px_0px_#0E0E0E]">
                  <div className="bg-[#C42900] text-white px-4 py-2 flex items-center justify-between gap-2">
                    <span className="text-xs font-mono font-bold uppercase tracking-widest tabular-nums">
                      OBJECTIF // BALISE {String(team.current_step + 1).padStart(2, '0')} SUR{' '}
                      {String(team.total_steps).padStart(2, '0')}
                    </span>
                    <span className="w-2 h-2 rounded-full bg-white shrink-0" aria-hidden="true" />
                  </div>

                  <div className="p-4 space-y-2.5">
                    <p className="text-xl font-black tracking-tight text-[#0E0E0E] leading-tight">
                      {activeBeacon.name}
                    </p>

                    {(distanceToTargetMeters !== null || targetAltitude !== null) && (
                      <div className="flex flex-wrap items-center gap-2 font-mono text-xs tabular-nums">
                        {distanceToTargetMeters !== null && (
                          <span className="px-2 py-1 rounded-[2px] bg-[#0E0E0E] text-white font-bold">
                            À {formatDistance(distanceToTargetMeters)}
                          </span>
                        )}
                        {targetAltitude !== null && (
                          <span className="px-2 py-1 rounded-[2px] bg-[#F6F5F2] border border-[#0E0E0E]/20 text-[#0E0E0E] font-bold">
                            ALT {targetAltitude} m
                            {altitudeDeltaMeters !== null && Math.abs(altitudeDeltaMeters) >= 15
                              ? ` (${altitudeDeltaMeters > 0 ? '+' : ''}${altitudeDeltaMeters} m)`
                              : ''}
                          </span>
                        )}
                      </div>
                    )}

                    {!activeHasCoords && (
                      <p className="text-xs font-semibold text-[#0E0E0E] bg-[#FFF1EC] border border-[#FF3B00] rounded-sm px-3 py-2">
                        Coordonnées GPS en attente — scanne la puce NFC ou le QR Code sur place.
                      </p>
                    )}
                  </div>
                </div>
              ) : null}
            </section>
          )}

          {/* Carte Interactive */}
          <section>
            <SkiMap
              activeBeacon={showEndRecap ? null : activeBeacon}
              validatedBeacons={validatedBeacons}
              isVisible={activePlayerTab === 'course'}
              onPositionChange={handleMapPositionChange}
            />
          </section>

          {/* Balises validées */}
          {validatedBeacons.length > 0 && (
            <section className="bg-white border border-[#0E0E0E]/20 rounded-sm overflow-hidden">
              <div className="px-4 py-2.5 bg-[#F6F5F2] border-b border-[#0E0E0E]/15 flex items-center justify-between text-xs font-mono font-bold uppercase text-[#0E0E0E] tabular-nums">
                <span className="flex items-center gap-1.5">
                  <CheckCircleIcon size={14} className="text-emerald-600" />
                  BALISES VALIDÉES
                </span>
                <span>
                  {String(validatedBeacons.length).padStart(2, '0')} /{' '}
                  {String(team.total_steps).padStart(2, '0')}
                </span>
              </div>
              <div className="divide-y divide-[#0E0E0E]/10">
                {validatedBeacons.map((b) => (
                  <div
                    key={b.id}
                    className="px-4 py-3 flex items-center justify-between gap-3 text-sm"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="w-6 h-6 rounded-sm bg-[#0E0E0E] text-emerald-400 flex items-center justify-center shrink-0">
                        <CheckIcon size={13} />
                      </span>
                      <span className="font-bold text-[#0E0E0E] truncate">
                        <span className="font-mono text-[#C42900] tabular-nums mr-1.5">
                          #{String(b.step_number).padStart(2, '0')}
                        </span>
                        {b.name}
                      </span>
                    </div>
                    {b.scanned_at && (
                      <span className="text-xs font-mono text-[#6B6A66] tabular-nums shrink-0">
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

        {/* ONGLET 2 : CARNET D'INDICES */}
        {activePlayerTab === 'clues' && (
          <section className="space-y-3">
            <div className="bg-[#0E0E0E] text-white border-l-4 border-[#FF3B00] rounded-sm p-3.5 text-xs leading-relaxed">
              <strong className="font-mono uppercase text-[#FF6A3D]">CHASSE AU FÛT :</strong> ces
              indices mènent uniquement à la balise <strong>Arrivée</strong> (absente de la carte).
              Dès que vous trouvez le Fût, scannez-la pour arrêter votre chrono — même avant
              d&apos;avoir fini toutes vos balises !
            </div>

            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs font-mono uppercase tracking-wider text-[#0E0E0E] font-bold flex items-center gap-1.5 tabular-nums">
                <TicketIcon size={15} className="text-[#FF3B00]" />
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
                  className="min-h-[44px] px-2.5 text-xs font-bold text-[#C42900] hover:text-[#A62200] rounded-sm"
                >
                  {cluesExpandedAll ? 'Tout replier' : 'Tout déplier'}
                </button>
              )}
            </div>

            {unlockedClues.length === 0 ? (
              <div className="bg-white border-2 border-[#0E0E0E] rounded-sm p-5 text-center text-sm text-[#6B6A66] shadow-[3px_3px_0px_#0E0E0E]">
                {emptyClueMessage}
              </div>
            ) : (
              <div className="space-y-3">
                {unlockedClues.map((clue) => {
                  const isOpen = expandedClueSteps[clue.step_number] ?? cluesExpandedAll;
                  const padded = String(clue.step_number).padStart(2, '0');
                  const isZone = clue.category === 'zone';
                  return (
                    <div
                      key={clue.step_number}
                      className={`clue-ticket animate-ticket-reveal bg-white rounded-sm overflow-hidden ${
                        isZone
                          ? 'border-2 border-[#0E0E0E] shadow-[3px_3px_0px_#FF3B00]'
                          : 'border border-[#0E0E0E]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => toggleClue(clue.step_number)}
                        aria-expanded={isOpen}
                        className={`w-full min-h-[48px] px-4 py-3 flex items-center justify-between gap-3 text-left ${
                          isZone ? 'bg-[#C42900] text-white' : 'bg-[#F6F5F2] text-[#0E0E0E]'
                        }`}
                      >
                        <div className="flex items-center gap-2 font-mono">
                          <span className="text-xs font-black uppercase tracking-wider tabular-nums">
                            INDICE #{padded}
                          </span>
                          <span
                            className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-[2px] ${
                              isZone
                                ? 'bg-[#0E0E0E] text-white'
                                : 'bg-white text-[#0E0E0E] border border-[#0E0E0E]/20'
                            }`}
                          >
                            {isZone ? 'ZONE' : 'DÉTAIL'}
                          </span>
                        </div>
                        {isOpen ? (
                          <ChevronUpIcon
                            size={17}
                            className={isZone ? 'text-white shrink-0' : 'text-[#6B6A66] shrink-0'}
                          />
                        ) : (
                          <ChevronDownIcon
                            size={17}
                            className={isZone ? 'text-white shrink-0' : 'text-[#6B6A66] shrink-0'}
                          />
                        )}
                      </button>
                      {isOpen && (
                        <div className="px-4 pb-4 pt-2.5 border-t border-[#0E0E0E]/15">
                          <p className="text-sm sm:text-base font-semibold text-[#0E0E0E] leading-relaxed">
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
        <footer className="pt-3 flex items-center justify-between gap-2 border-t border-[#0E0E0E]/15">
          <button
            type="button"
            onClick={() => setShowHelpModal(true)}
            className="min-h-[44px] px-3 inline-flex items-center gap-1.5 text-xs font-bold text-[#6B6A66] hover:text-[#0E0E0E] rounded-sm transition"
          >
            <HelpCircleIcon size={15} />
            Aide &amp; Règles
          </button>

          <button
            type="button"
            onClick={() => setShowLogoutConfirm(true)}
            className="min-h-[44px] px-3 inline-flex items-center gap-1.5 text-xs font-bold text-[#6B6A66] hover:text-red-700 rounded-sm transition"
          >
            <LogOutIcon size={15} />
            Changer d&apos;équipe
          </button>
        </footer>
      </main>

      {/* Barre fixe en bas d'écran : gros bouton Scanner pleine largeur adapté gants */}
      {canScanNow && (
        <div className="fixed inset-x-0 bottom-0 z-40 bg-white border-t-2 border-[#0E0E0E] pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2.5 px-4">
          <div className="max-w-lg mx-auto">
            <button
              type="button"
              onClick={() => setShowQrScanner(true)}
              className={`w-full min-h-[54px] active:scale-[0.99] rounded-sm text-sm sm:text-base font-black uppercase tracking-wider text-white transition flex items-center justify-center gap-2.5 px-4 shadow-[3px_3px_0px_#0E0E0E] ${
                allCourseBeaconsDone
                  ? 'bg-emerald-600 hover:bg-emerald-700'
                  : 'bg-[#C42900] hover:bg-[#A62200]'
              }`}
            >
              <QrCodeIcon size={20} />
              <span>
                {allCourseBeaconsDone ? "Scanner l'Arrivée (Fût)" : 'Scanner un QR Code'}
              </span>
            </button>
          </div>
        </div>
      )}

      {showQrScanner && (
        <QrScannerModal
          open={showQrScanner}
          onClose={handleCloseQrScanner}
          onDetectedToken={handleDetectedQrToken}
        />
      )}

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
          className="fixed inset-0 z-[100] bg-black/75 flex items-center justify-center p-4"
        >
          <div className="bg-white border-2 border-[#0E0E0E] rounded-sm max-w-sm w-full p-5 space-y-4 shadow-[5px_5px_0px_#0E0E0E]">
            <div className="space-y-1.5">
              <h2 id="logout-dialog-title" className="text-lg font-black text-[#0E0E0E]">
                Changer d&apos;équipe ?
              </h2>
              <p className="text-sm text-[#6B6A66]">
                Tu seras déconnecté de <strong className="text-[#0E0E0E]">{team.name}</strong> sur
                ce téléphone. Ta progression reste sauvegardée.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={loggingOut}
                onClick={() => setShowLogoutConfirm(false)}
                className="min-h-[46px] px-4 bg-[#F6F5F2] hover:bg-[#E8E6E0] border border-[#0E0E0E]/20 text-[#0E0E0E] rounded-sm text-sm font-bold transition"
              >
                Annuler
              </button>
              <button
                type="button"
                disabled={loggingOut}
                onClick={() => void handleLogoutConfirmed()}
                className="min-h-[46px] px-4 bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white rounded-sm text-sm font-bold transition"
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

const LiveRaceElapsed = memo(function LiveRaceElapsed({
  gameStartedAt,
  penaltyMinutes,
}: {
  gameStartedAt: string;
  penaltyMinutes: number;
}) {
  const [nowMs, setNowMs] = useState<number>(0);

  useEffect(() => {
    const initTimer = setTimeout(() => {
      setNowMs(Date.now());
    }, 0);
    const intervalId = setInterval(() => {
      if (!document.hidden) {
        setNowMs(Date.now());
      }
    }, 1000);
    return () => {
      clearTimeout(initTimer);
      clearInterval(intervalId);
    };
  }, []);

  const gameStartedMs = new Date(gameStartedAt).getTime();
  if (!Number.isFinite(gameStartedMs) || nowMs <= 0) return null;

  const elapsedMs = Math.max(0, nowMs - gameStartedMs) + penaltyMinutes * 60_000;

  return (
    <>
      <span aria-hidden="true">•</span>
      <span className="font-bold text-[#C42900]">
        {formatDurationFR(elapsedMs)}
        {penaltyMinutes > 0 ? ` (+${penaltyMinutes}m)` : ''}
      </span>
    </>
  );
});

const CutoffWarningBanner = memo(function CutoffWarningBanner({
  plannedEndTime,
  plannedEndLabel,
}: {
  plannedEndTime: string;
  plannedEndLabel: string | null;
}) {
  const [nowMs, setNowMs] = useState<number>(0);

  useEffect(() => {
    const initTimer = setTimeout(() => {
      setNowMs(Date.now());
    }, 0);
    const intervalId = setInterval(() => {
      if (!document.hidden) {
        setNowMs(Date.now());
      }
    }, 15_000);
    return () => {
      clearTimeout(initTimer);
      clearInterval(intervalId);
    };
  }, []);

  const plannedEndMs = new Date(plannedEndTime).getTime();
  if (!Number.isFinite(plannedEndMs) || nowMs <= 0) return null;

  const remainingToCutoffMs = plannedEndMs - nowMs;
  if (remainingToCutoffMs > 30 * 60_000) return null;

  return (
    <div
      role="alert"
      className="bg-[#FFF1EC] border-2 border-[#FF3B00] rounded-sm p-3.5 flex items-start gap-2.5 text-sm font-bold text-[#0E0E0E] shadow-[3px_3px_0px_#0E0E0E]"
    >
      <ClockIcon size={18} className="shrink-0 mt-0.5 text-[#FF3B00]" />
      <div className="leading-snug">
        {remainingToCutoffMs > 0 ? (
          <p className="tabular-nums">
            Fin du rallye dans{' '}
            <span className="text-[#C42900] font-black">
              {Math.max(1, Math.ceil(remainingToCutoffMs / 60_000))} min
            </span>{' '}
            ({plannedEndLabel}) — préparez votre retour avant la fermeture des pistes.
          </p>
        ) : (
          <p>
            Heure limite dépassée ({plannedEndLabel}) — rejoignez le point d&apos;arrivée
            prudemment !
          </p>
        )}
      </div>
    </div>
  );
});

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
      className="fixed inset-0 z-[100] bg-black/75 flex items-center justify-center p-4"
    >
      <div className="bg-white border-2 border-[#0E0E0E] rounded-sm max-w-md w-full max-h-[88dvh] flex flex-col p-5 gap-4 shadow-[5px_5px_0px_#0E0E0E] text-[#0E0E0E]">
        <div className="flex items-start justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2">
            <HelpCircleIcon size={20} className="text-[#FF3B00]" />
            <h2 id="help-dialog-title" className="text-lg font-black">
              Aide &amp; Règles
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            className="min-h-[44px] min-w-[44px] -mr-2 -mt-2 flex items-center justify-center rounded-sm hover:bg-[#F6F5F2] text-[#6B6A66]"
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
          className="w-full min-h-[48px] bg-[#0E0E0E] hover:bg-[#C42900] text-white rounded-sm text-sm font-black uppercase tracking-wider transition shrink-0"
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
        <div className="min-h-dvh bg-alpine-topo text-[#0E0E0E] font-bold p-6 flex items-center justify-center">
          Chargement…
        </div>
      }
    >
      <HomeContent />
    </Suspense>
  );
}
