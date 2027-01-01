'use client';

import { useCallback, useEffect, useRef, useState, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import {
  AlertTriangleIcon,
  CheckIcon,
  ClockIcon,
  CompassIcon,
  FlagIcon,
  LockIcon,
  MapPinIcon,
  RefreshIcon,
  TicketIcon,
  TrophyIcon,
  WifiOffIcon,
} from '@/components/Icons';
import { formatTimeShortFR } from '@/lib/san-sicario';
import type { ClueCategory, PublicBeacon } from '@/lib/types';

type ScanSuccessData = {
  isArrival?: boolean;
  stepNumber: number;
  totalSteps: number;
  beaconName: string;
  clue: string | null;
  clueCategory?: ClueCategory | null;
  nextBeacon: PublicBeacon | null;
  finishedAt?: string | null;
  isCompleted: boolean;
};

type ScanGeoPayload = {
  latitude: number | null;
  longitude: number | null;
  accuracy: number | null;
  status: 'ok' | 'denied' | 'timeout' | 'unavailable' | 'unsupported';
};

type OfflineScanItem = {
  token: string;
  scannedAt: string;
  client_id?: string;
  teamId?: string | null;
  geo?: ScanGeoPayload;
};

const DEFINITIVE_SCAN_ERROR_STATUSES = new Set([400, 403, 404, 409, 423]);
const ACTIVE_TEAM_STORAGE_KEY = 'rallye_active_team_id';
const CACHED_TEAM_STATE_KEY = 'rallye_cached_team_state';

function hasCachedStartedTeamSession(teamId: string | null): boolean {
  if (!teamId) return false;
  try {
    const raw = localStorage.getItem(CACHED_TEAM_STATE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as {
      team?: { id?: string; is_test?: boolean };
      gameSettings?: { is_started?: boolean };
      gameStatus?: string;
    } | null;
    if (!parsed?.team || parsed.team.id !== teamId) return false;
    return Boolean(
      parsed.gameSettings?.is_started ||
        parsed.team.is_test ||
        parsed.gameStatus === 'finished'
    );
  } catch {
    return false;
  }
}

const CONFETTI_PIECES = [
  { left: '8%', color: '#FF3B00', delay: '0s' },
  { left: '16%', color: '#0E0E0E', delay: '0.12s' },
  { left: '24%', color: '#FFFFFF', delay: '0.05s' },
  { left: '34%', color: '#FF3B00', delay: '0.18s' },
  { left: '44%', color: '#10B981', delay: '0.08s' },
  { left: '54%', color: '#FF3B00', delay: '0.15s' },
  { left: '64%', color: '#0E0E0E', delay: '0.03s' },
  { left: '74%', color: '#FFFFFF', delay: '0.2s' },
  { left: '82%', color: '#FF3B00', delay: '0.1s' },
  { left: '90%', color: '#10B981', delay: '0.16s' },
];

function createClientId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function getStoredActiveTeamId(): string | null {
  try {
    return localStorage.getItem(ACTIVE_TEAM_STORAGE_KEY);
  } catch {
    return null;
  }
}

function captureScanGeo(): Promise<ScanGeoPayload> {
  if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
    return Promise.resolve({
      latitude: null,
      longitude: null,
      accuracy: null,
      status: 'unsupported',
    });
  }

  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({
        latitude: null,
        longitude: null,
        accuracy: null,
        status: 'timeout',
      });
    }, 3000);

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({
          latitude: Number(pos.coords.latitude.toFixed(6)),
          longitude: Number(pos.coords.longitude.toFixed(6)),
          accuracy: Number.isFinite(pos.coords.accuracy)
            ? Math.round(pos.coords.accuracy)
            : null,
          status: 'ok',
        });
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const status =
          err.code === err.PERMISSION_DENIED
            ? 'denied'
            : err.code === err.TIMEOUT
              ? 'timeout'
              : 'unavailable';
        resolve({
          latitude: null,
          longitude: null,
          accuracy: null,
          status,
        });
      },
      { enableHighAccuracy: true, timeout: 3000, maximumAge: 15000 }
    );
  });
}

function matchesOfflineScanTeam(
  itemTeamId: string | null | undefined,
  teamId: string | null
): boolean {
  if (!itemTeamId) return true;
  return teamId !== null && itemTeamId === teamId;
}

function saveOfflineScan(
  token: string,
  teamId: string | null,
  clientId: string,
  geo?: ScanGeoPayload
) {
  try {
    const raw = localStorage.getItem('rallye_offline_scans');
    const queue: OfflineScanItem[] = raw ? JSON.parse(raw) : [];
    const byClientIndex = queue.findIndex(
      (item) => Boolean(item.client_id) && item.client_id === clientId
    );
    const matchIndex =
      byClientIndex >= 0
        ? byClientIndex
        : queue.findIndex(
            (item) => item.token === token && matchesOfflineScanTeam(item.teamId, teamId)
          );

    if (matchIndex >= 0) {
      const existing = queue[matchIndex];
      const resolvedTeamId = teamId ?? existing.teamId ?? null;
      const resolvedClientId = existing.client_id || clientId;
      const updated: OfflineScanItem = {
        ...existing,
        token,
        client_id: resolvedClientId,
        teamId: resolvedTeamId,
        geo: existing.geo ?? geo,
      };
      const deduplicated: OfflineScanItem[] = [];
      for (let i = 0; i < queue.length; i++) {
        if (i === matchIndex) {
          deduplicated.push(updated);
          continue;
        }
        const item = queue[i];
        const sameClient = Boolean(item.client_id) && item.client_id === resolvedClientId;
        const sameTokenAndTeam =
          item.token === token && matchesOfflineScanTeam(item.teamId, resolvedTeamId);
        if (!sameClient && !sameTokenAndTeam) {
          deduplicated.push(item);
        }
      }
      localStorage.setItem('rallye_offline_scans', JSON.stringify(deduplicated));
    } else {
      queue.push({
        token,
        scannedAt: new Date().toISOString(),
        client_id: clientId,
        teamId,
        geo,
      });
      localStorage.setItem('rallye_offline_scans', JSON.stringify(queue));
    }
  } catch {
    // Ignore storage quota errors
  }
}

function getStoredOfflineScan(token: string, teamId: string | null): OfflineScanItem | null {
  try {
    const raw = localStorage.getItem('rallye_offline_scans');
    if (!raw) return null;
    const queue: OfflineScanItem[] = JSON.parse(raw);
    const match = queue.find(
      (item) => item.token === token && matchesOfflineScanTeam(item.teamId, teamId)
    );
    return match ?? null;
  } catch {
    return null;
  }
}

function removeOfflineScan(token: string, teamId: string | null) {
  try {
    const raw = localStorage.getItem('rallye_offline_scans');
    if (!raw) return;
    const queue: OfflineScanItem[] = JSON.parse(raw);
    const filtered = queue.filter(
      (item) => !(item.token === token && matchesOfflineScanTeam(item.teamId, teamId))
    );
    localStorage.setItem('rallye_offline_scans', JSON.stringify(filtered));
  } catch {
    // Ignore
  }
}

function ScanProcessor() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const token = searchParams.get('token') || '';
  const submittedTokenRef = useRef<string | null>(null);
  const clientIdByTokenRef = useRef<Map<string, string>>(new Map());

  const [status, setStatus] = useState<
    'validating' | 'auth_required' | 'success' | 'already_validated' | 'error' | 'offline'
  >('validating');
  const [errorKind, setErrorKind] = useState<'generic' | 'waiting' | 'finished'>('generic');
  const [conflictKind, setConflictKind] = useState<
    'already_validated' | 'course_completed' | 'arrival_validated'
  >('already_validated');
  const [message, setMessage] = useState('Vérification de la balise en cours…');
  const [result, setResult] = useState<ScanSuccessData | null>(null);

  const submitScan = useCallback(async () => {
    if (!token) {
      setErrorKind('generic');
      setStatus('error');
      setMessage('Lien de balise invalide (token manquant).');
      return;
    }

    const activeTeamId = getStoredActiveTeamId();
    const storedOffline = getStoredOfflineScan(token, activeTeamId);
    let clientId =
      clientIdByTokenRef.current.get(token) ??
      storedOffline?.client_id ??
      null;
    if (!clientId) {
      clientId = createClientId();
    }
    clientIdByTokenRef.current.set(token, clientId);

    const preservedGeo = storedOffline?.geo;
    const preservedScannedAt = storedOffline?.scannedAt;

    setStatus('validating');
    // Préserver le GPS d'origine si le scan a déjà été enregistré hors-ligne sur place
    const geoPromise = preservedGeo ? Promise.resolve(preservedGeo) : captureScanGeo();

    // Optimisation réseau : si une session d'équipe en course est déjà en cache local,
    // on économise le pré-appel GET /api/team/state (POST /api/scan valide déjà cookie + statut atomiquement).
    const skipPreflight = hasCachedStartedTeamSession(activeTeamId);

    if (!skipPreflight) {
      setMessage('Vérification de la session…');
      try {
        const authRes = await fetch('/api/team/state', {
          cache: 'no-store',
          signal: AbortSignal.timeout(2500),
        });
        if (authRes.status === 401 || authRes.status === 404) {
          setStatus('auth_required');
          setMessage("Tu dois d'abord te connecter à ton équipe pour valider cette balise.");
          return;
        }
        if (authRes.ok) {
          const stateData = (await authRes.json().catch(() => null)) as {
            team?: { is_test?: boolean };
            gameSettings?: { is_started?: boolean };
            gameStatus?: string;
          } | null;
          if (
            stateData?.gameSettings?.is_started === false &&
            !stateData?.team?.is_test &&
            stateData?.gameStatus !== 'finished'
          ) {
            setErrorKind('waiting');
            setStatus('error');
            setMessage(
              "Le rallye n'a pas encore commencé. Tu vas être redirigé vers la salle d'attente."
            );
            window.location.replace('/lobby');
            return;
          }
        }
      } catch {
        // Réseau indisponible ou lent : on poursuit vers la capture GPS + tentative/file hors-ligne
      }
    }

    setMessage('Acquisition GPS et validation de la balise…');
    const geo = await geoPromise;

    try {
      let res!: Response;
      let data: Record<string, unknown> = {};

      for (let attempt = 0; attempt < 2; attempt++) {
        res = await fetch('/api/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            token,
            geo,
            client_id: clientId,
            ...(preservedScannedAt ? { scannedAt: preservedScannedAt } : {}),
          }),
          signal: AbortSignal.timeout(8000),
        });

        data = await res.json().catch(() => ({} as Record<string, unknown>));

        if (res.status === 429 && attempt === 0) {
          saveOfflineScan(token, activeTeamId, clientId, geo);
          const retryAfterRaw = Number.parseInt(res.headers.get('Retry-After') || '3', 10);
          const retryAfterSec = Number.isFinite(retryAfterRaw)
            ? Math.min(10, Math.max(1, retryAfterRaw))
            : 3;
          setStatus('validating');
          setMessage(
            `Scans rapprochés — nouvelle tentative automatique dans ${retryAfterSec} s…`
          );
          await new Promise((resolve) => setTimeout(resolve, retryAfterSec * 1000));
          setMessage('Validation de la balise…');
          continue;
        }
        break;
      }

      if (res.status === 401 && data.requireAuth) {
        setStatus('auth_required');
        setMessage(
          (typeof data.error === 'string' && data.error) ||
            "Tu dois d'abord te connecter à ton équipe pour valider cette balise."
        );
        return;
      }

      if (!res.ok) {
        if (res.status === 429) {
          saveOfflineScan(token, activeTeamId, clientId, geo);
          setErrorKind('generic');
          setStatus('error');
          setMessage(
            (typeof data.error === 'string' && data.error) ||
              'Scans trop rapprochés. Patiente quelques secondes puis réessaie.'
          );
          return;
        }

        if (DEFINITIVE_SCAN_ERROR_STATUSES.has(res.status)) {
          removeOfflineScan(token, activeTeamId);
          clientIdByTokenRef.current.delete(token);
          const serverError =
            typeof data.error === 'string' ? data.error.trim() : '';
          if (res.status === 409) {
            setErrorKind('generic');
            if (/arriv[ée]e\s+d[ée]j[àa]/i.test(serverError)) {
              setConflictKind('arrival_validated');
            } else if (
              /toutes\s+vos\s+balises|parcours.*termin[ée]|balise\s+arriv[ée]e|f[ûu]t/i.test(
                serverError
              )
            ) {
              setConflictKind('course_completed');
            } else {
              setConflictKind('already_validated');
            }
            setStatus('already_validated');
            setMessage(serverError || 'Balise déjà validée par ton équipe !');
            return;
          }
          const errMsg = serverError || 'Validation refusée.';
          if (res.status === 423) {
            setErrorKind(errMsg.includes('terminé') ? 'finished' : 'waiting');
          } else {
            setErrorKind('generic');
          }
          setStatus('error');
          setMessage(errMsg);
          return;
        }

        // Erreur temporaire (429 / 5xx) : conserver en file hors-ligne pour retry
        saveOfflineScan(token, activeTeamId, clientId, geo);
        setStatus('offline');
        setMessage(
          (typeof data.error === 'string' && data.error) ||
            'Serveur temporairement indisponible. Le scan a été sauvegardé hors-ligne et sera renvoyé automatiquement.'
        );
        return;
      }

      removeOfflineScan(token, activeTeamId);
      clientIdByTokenRef.current.delete(token);
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate([80, 40, 140]);
      }
      setStatus('success');
      const typedData = data as ScanSuccessData;
      setMessage(
        typedData.isArrival
          ? `Fût trouvé (${typedData.beaconName}) — votre chrono est arrêté !`
          : `Étape ${typedData.stepNumber} sur ${typedData.totalSteps} — ${typedData.beaconName}`
      );
      setResult(typedData);
    } catch {
      saveOfflineScan(token, activeTeamId, clientId, geo);
      setStatus('offline');
      setMessage(
        'Pas de réseau 4G. Le scan a été sauvegardé sur ton téléphone et sera validé automatiquement au retour de la connexion.'
      );
    }
  }, [token]);

  useEffect(() => {
    if (submittedTokenRef.current === token) return;
    submittedTokenRef.current = token;

    queueMicrotask(() => {
      void submitScan();
    });
  }, [token, submitScan]);

  useEffect(() => {
    const onOnline = () => {
      if (status === 'offline') {
        void submitScan();
      }
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [status, submitScan]);

  const handleGoToLogin = () => {
    const returnUrl = `/scan?token=${encodeURIComponent(token)}`;
    router.push(`/?redirect=${encodeURIComponent(returnUrl)}`);
  };

  const isArrivalSuccess = status === 'success' && Boolean(result?.isArrival);

  return (
    <div className="min-h-dvh bg-alpine-topo text-[#0E0E0E] flex flex-col items-center justify-center px-4 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))]">
      <div
        className={`relative overflow-hidden max-w-md w-full border-2 border-[#0E0E0E] rounded-sm text-center ${
          isArrivalSuccess
            ? 'bg-[#0E0E0E] text-white shadow-[5px_5px_0px_#FF3B00]'
            : 'bg-white text-[#0E0E0E] shadow-[5px_5px_0px_#0E0E0E]'
        }`}
      >
        {/* Confettis légers en cas de succès */}
        {status === 'success' && (
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-36 z-10">
            {CONFETTI_PIECES.map((c, idx) => (
              <span
                key={idx}
                className="animate-confetti absolute top-2 w-2 h-3 rounded-[1px]"
                style={{
                  left: c.left,
                  backgroundColor: c.color,
                  animationDelay: c.delay,
                }}
              />
            ))}
          </div>
        )}

        {/* En-tête thématique selon l'état */}
        {status === 'success' && isArrivalSuccess ? (
          <div className="mirus-carbon-chevrons px-6 py-7 space-y-2.5 border-b border-white/15">
            <div className="animate-scan-pop w-16 h-16 mx-auto rounded-sm bg-[#FF3B00] text-white flex items-center justify-center swallowtail-bottom pb-2">
              <TrophyIcon size={32} />
            </div>
            <p className="text-xs font-mono font-bold uppercase tracking-[0.2em] text-[#FF6A3D]">
              ARRIVÉE VALIDÉE
            </p>
            <h1 className="text-2xl font-black tracking-tight text-white">Fût trouvé !</h1>
            <p className="text-xs text-white/75 font-medium leading-relaxed">{message}</p>
          </div>
        ) : status === 'success' ? (
          <div className="mirus-topsheet-hero text-white px-6 py-7 space-y-2">
            <div className="animate-scan-pop w-14 h-14 mx-auto rounded-sm bg-[#0E0E0E] text-emerald-400 border-2 border-white flex items-center justify-center">
              <CheckIcon size={30} strokeWidth={3} />
            </div>
            {result && (
              <p className="text-xs font-mono font-bold uppercase tracking-[0.18em] tabular-nums">
                BALISE {String(result.stepNumber).padStart(2, '0')} /{' '}
                {String(result.totalSteps).padStart(2, '0')} VALIDÉE
              </p>
            )}
            <h1 className="text-xl font-black tracking-tight">
              {result?.beaconName || 'Balise validée'}
            </h1>
          </div>
        ) : (
          <>
            <div
              className={status === 'offline' ? 'h-3 mirus-hazard' : 'h-2.5 mirus-chevron-bar'}
              aria-hidden="true"
            />
            <div className="px-6 pt-6 pb-2 space-y-3">
              <div className="flex justify-center">
                {status === 'validating' && (
                  <div className="w-14 h-14 rounded-sm bg-[#0E0E0E] text-[#FF3B00] flex items-center justify-center">
                    <RefreshIcon size={26} className="animate-spin" />
                  </div>
                )}
                {status === 'auth_required' && (
                  <div className="w-14 h-14 rounded-sm bg-[#0E0E0E] text-white flex items-center justify-center">
                    <LockIcon size={26} />
                  </div>
                )}
                {status === 'already_validated' && (
                  <div className="w-14 h-14 rounded-sm bg-[#0E0E0E] text-emerald-400 flex items-center justify-center">
                    {conflictKind === 'arrival_validated' ? (
                      <TrophyIcon size={26} />
                    ) : conflictKind === 'course_completed' ? (
                      <FlagIcon size={26} className="text-[#FF3B00]" />
                    ) : (
                      <CheckIcon size={28} strokeWidth={2.5} />
                    )}
                  </div>
                )}
                {status === 'offline' && (
                  <div className="w-14 h-14 rounded-sm bg-[#0E0E0E] text-[#FF3B00] flex items-center justify-center">
                    <WifiOffIcon size={26} />
                  </div>
                )}
                {status === 'error' && (
                  <div
                    className={`w-14 h-14 rounded-sm flex items-center justify-center ${
                      errorKind === 'waiting'
                        ? 'bg-[#0E0E0E] text-[#FF3B00]'
                        : errorKind === 'finished'
                          ? 'bg-[#0E0E0E] text-white'
                          : 'bg-red-600 text-white'
                    }`}
                  >
                    {errorKind === 'waiting' ? (
                      <ClockIcon size={26} />
                    ) : errorKind === 'finished' ? (
                      <FlagIcon size={26} />
                    ) : (
                      <AlertTriangleIcon size={26} />
                    )}
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                {status === 'offline' && (
                  <p className="text-[11px] font-mono font-bold uppercase tracking-widest text-[#C42900]">
                    ZONE BLANCHE • FILE LOCALE
                  </p>
                )}
                <h1 className="text-xl font-black text-[#0E0E0E] tracking-tight">
                  {status === 'validating' && 'Validation en cours'}
                  {status === 'auth_required' && 'Connexion requise'}
                  {status === 'already_validated' &&
                    (conflictKind === 'arrival_validated'
                      ? 'Arrivée déjà validée'
                      : conflictKind === 'course_completed'
                        ? 'Parcours déjà complet'
                        : 'Balise déjà validée')}
                  {status === 'offline' && 'Scan enregistré hors-ligne'}
                  {status === 'error' &&
                    (errorKind === 'waiting'
                      ? 'Rallye en attente'
                      : errorKind === 'finished'
                        ? 'Rallye terminé'
                        : 'Scan refusé')}
                </h1>

                <p className="text-[#4A4945] text-sm font-medium tabular-nums leading-relaxed">
                  {message}
                </p>
              </div>
            </div>
          </>
        )}

        <div className="p-5 space-y-4">
          {status === 'success' && result && (
            <div className="space-y-3 text-left">
              {result.isArrival ? (
                <div className="grid grid-cols-2 gap-2.5 font-mono">
                  <div className="bg-[#171717] border border-white/15 p-3 rounded-sm">
                    <p className="text-[10px] uppercase text-white/60">ARRIVÉE</p>
                    <p className="text-base font-black text-[#FF6A3D] mt-0.5 tabular-nums">
                      {result.finishedAt ? formatTimeShortFR(result.finishedAt) : 'Validée'}
                    </p>
                  </div>
                  <div className="bg-[#171717] border border-white/15 p-3 rounded-sm">
                    <p className="text-[10px] uppercase text-white/60">BALISES</p>
                    <p className="text-base font-black text-white mt-0.5 tabular-nums">
                      {String(result.stepNumber).padStart(2, '0')} /{' '}
                      {String(result.totalSteps).padStart(2, '0')}
                    </p>
                  </div>
                </div>
              ) : (
                <>
                  {result.clue ? (
                    <div className="animate-ticket-reveal bg-[#FFF1EC] border-2 border-[#FF3B00] rounded-sm p-4 space-y-1.5">
                      <div className="flex items-center justify-between gap-2 font-mono">
                        <p className="text-xs uppercase tracking-wider text-[#C42900] font-black flex items-center gap-1.5 tabular-nums">
                          <TicketIcon size={14} />
                          INDICE #{String(result.stepNumber).padStart(2, '0')} DÉBLOQUÉ
                        </p>
                        {result.clueCategory && (
                          <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded-[2px] bg-[#0E0E0E] text-white">
                            {result.clueCategory === 'zone' ? 'ZONE' : 'DÉTAIL'}
                          </span>
                        )}
                      </div>
                      <p className="text-sm sm:text-base text-[#0E0E0E] font-bold leading-snug">
                        {result.clue}
                      </p>
                    </div>
                  ) : (
                    <div className="bg-[#F6F5F2] border border-[#0E0E0E]/20 rounded-sm p-3.5 text-sm text-[#6B6A66] tabular-nums">
                      Aucun texte d&apos;indice configuré pour l&apos;étape {result.stepNumber}.
                    </div>
                  )}

                  {result.isCompleted ? (
                    <div className="bg-[#0E0E0E] text-white rounded-sm p-4 space-y-1">
                      <p className="text-xs font-mono uppercase tracking-wider text-[#FF6A3D] font-black flex items-center gap-1.5">
                        <FlagIcon size={14} />
                        PARCOURS COMPLET
                      </p>
                      <p className="text-sm font-medium text-white/90">
                        Utilisez vos indices pour localiser le Fût et scanner la balise Arrivée
                        afin d&apos;arrêter votre chrono !
                      </p>
                    </div>
                  ) : (
                    result.nextBeacon && (
                      <div className="bg-[#F6F5F2] border border-[#0E0E0E]/20 rounded-sm p-3.5 space-y-1">
                        <p className="text-[11px] font-mono uppercase tracking-wider text-[#6B6A66] font-bold flex items-center gap-1.5 tabular-nums">
                          <CompassIcon size={13} className="text-[#FF3B00]" />
                          PROCHAINE BALISE // {String(result.stepNumber + 1).padStart(2, '0')} SUR{' '}
                          {String(result.totalSteps).padStart(2, '0')}
                        </p>
                        <p className="text-base font-black text-[#0E0E0E]">
                          {result.nextBeacon.name}
                        </p>
                      </div>
                    )
                  )}
                </>
              )}
            </div>
          )}

          <div className="space-y-2.5">
            {(status === 'offline' || (status === 'error' && errorKind === 'generic')) && (
              <button
                type="button"
                onClick={() => void submitScan()}
                className="w-full min-h-[48px] px-4 bg-[#C42900] hover:bg-[#A62200] text-white rounded-sm font-black text-xs uppercase tracking-wider transition flex items-center justify-center gap-2"
              >
                <RefreshIcon size={16} />
                Réessayer maintenant
              </button>
            )}

            {status === 'auth_required' ? (
              <button
                type="button"
                onClick={handleGoToLogin}
                className="w-full min-h-[52px] px-4 bg-[#C42900] hover:bg-[#A62200] text-white rounded-sm font-black text-sm uppercase tracking-wider transition active:scale-[0.99]"
              >
                Se connecter / Créer une équipe
              </button>
            ) : (
              <button
                type="button"
                onClick={() => window.location.replace('/')}
                className={`w-full min-h-[52px] px-4 rounded-sm font-black text-sm uppercase tracking-wider transition active:scale-[0.99] flex items-center justify-center gap-2 ${
                  isArrivalSuccess
                    ? 'bg-[#C42900] hover:bg-[#A62200] text-white'
                    : 'bg-[#0E0E0E] hover:bg-[#C42900] text-white'
                }`}
              >
                <MapPinIcon size={18} />
                {status === 'success' && result && !result.isArrival && result.nextBeacon
                  ? 'Voir sur la carte'
                  : 'Retour au jeu'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default function ScanPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-dvh bg-alpine-topo text-[#0E0E0E] font-bold p-6 flex items-center justify-center">
          Chargement…
        </div>
      }
    >
      <ScanProcessor />
    </Suspense>
  );
}
