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
import { plural } from '@/lib/format';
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

const CONFETTI_PIECES = [
  { left: '8%', color: '#ea580c', delay: '0s' },
  { left: '16%', color: '#1d4ed8', delay: '0.12s' },
  { left: '24%', color: '#059669', delay: '0.05s' },
  { left: '34%', color: '#d97706', delay: '0.18s' },
  { left: '44%', color: '#1d4ed8', delay: '0.08s' },
  { left: '54%', color: '#ea580c', delay: '0.15s' },
  { left: '64%', color: '#059669', delay: '0.03s' },
  { left: '74%', color: '#d97706', delay: '0.2s' },
  { left: '82%', color: '#1d4ed8', delay: '0.1s' },
  { left: '90%', color: '#ea580c', delay: '0.16s' },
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

function saveOfflineScan(
  token: string,
  teamId: string | null,
  clientId: string,
  geo?: ScanGeoPayload
) {
  try {
    const raw = localStorage.getItem('rallye_offline_scans');
    const queue: OfflineScanItem[] = raw ? JSON.parse(raw) : [];
    const existing = queue.find(
      (item) => item.token === token && (item.teamId ?? null) === (teamId ?? null)
    );
    if (!existing) {
      queue.push({
        token,
        scannedAt: new Date().toISOString(),
        client_id: clientId,
        teamId,
        geo,
      });
      localStorage.setItem('rallye_offline_scans', JSON.stringify(queue));
    } else if (!existing.client_id) {
      existing.client_id = clientId;
      localStorage.setItem('rallye_offline_scans', JSON.stringify(queue));
    }
  } catch {
    // Ignore storage quota errors
  }
}

function getStoredOfflineClientId(token: string, teamId: string | null): string | null {
  try {
    const raw = localStorage.getItem('rallye_offline_scans');
    if (!raw) return null;
    const queue: OfflineScanItem[] = JSON.parse(raw);
    const match = queue.find(
      (item) => item.token === token && (!teamId || !item.teamId || item.teamId === teamId)
    );
    return match?.client_id ?? null;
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
      (item) => !(item.token === token && (!teamId || !item.teamId || item.teamId === teamId))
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
    let clientId =
      clientIdByTokenRef.current.get(token) ??
      getStoredOfflineClientId(token, activeTeamId);
    if (!clientId) {
      clientId = createClientId();
    }
    clientIdByTokenRef.current.set(token, clientId);

    setStatus('validating');
    setMessage('Vérification de la session…');
    const geoPromise = captureScanGeo();

    // Vérifier la session pendant que la géolocalisation s'acquiert.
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

    setMessage('Acquisition GPS et validation de la balise…');
    const geo = await geoPromise;

    try {
      const res = await fetch('/api/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, geo, client_id: clientId }),
        signal: AbortSignal.timeout(8000),
      });

      const data = await res.json().catch(() => ({} as Record<string, unknown>));

      if (res.status === 401 && data.requireAuth) {
        setStatus('auth_required');
        setMessage(
          (typeof data.error === 'string' && data.error) ||
            "Tu dois d'abord te connecter à ton équipe pour valider cette balise."
        );
        return;
      }

      if (!res.ok) {
        if (DEFINITIVE_SCAN_ERROR_STATUSES.has(res.status)) {
          removeOfflineScan(token, activeTeamId);
          clientIdByTokenRef.current.delete(token);
          const errMsg =
            (typeof data.error === 'string' && data.error) || 'Validation refusée.';
          if (res.status === 409) {
            const isCompletedMsg = errMsg.toLowerCase().includes('terminé');
            setErrorKind('generic');
            setStatus('already_validated');
            setMessage(
              isCompletedMsg
                ? 'Parcours déjà terminé par ton équipe !'
                : 'Balise déjà validée par ton équipe !'
            );
            return;
          }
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

  return (
    <div className="min-h-dvh bg-alpine-topo text-slate-900 flex flex-col items-center justify-center px-4 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))]">
      <div className="relative overflow-hidden max-w-md w-full bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-5 text-center">
        {/* Confettis légers en cas de succès */}
        {status === 'success' && (
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-36">
            {CONFETTI_PIECES.map((c, idx) => (
              <span
                key={idx}
                className="animate-confetti absolute top-2 w-2 h-3 rounded-sm"
                style={{
                  left: c.left,
                  backgroundColor: c.color,
                  animationDelay: c.delay,
                }}
              />
            ))}
          </div>
        )}

        {/* Pastille icône d'état */}
        <div className="flex justify-center pt-1">
          {status === 'validating' && (
            <div className="w-16 h-16 rounded-2xl bg-blue-50 border border-blue-200 text-blue-700 flex items-center justify-center">
              <RefreshIcon size={28} className="animate-spin" />
            </div>
          )}
          {status === 'auth_required' && (
            <div className="w-16 h-16 rounded-2xl bg-blue-50 border border-blue-200 text-blue-700 flex items-center justify-center">
              <LockIcon size={28} />
            </div>
          )}
          {status === 'success' && (
            <div className="animate-scan-pop w-16 h-16 rounded-full bg-emerald-600 text-white shadow-sm flex items-center justify-center">
              {result?.isArrival ? (
                <TrophyIcon size={32} />
              ) : (
                <CheckIcon size={32} strokeWidth={3} />
              )}
            </div>
          )}
          {status === 'already_validated' && (
            <div className="w-16 h-16 rounded-full bg-blue-50 border border-blue-200 text-blue-700 shadow-sm flex items-center justify-center">
              <CheckIcon size={32} strokeWidth={2.5} />
            </div>
          )}
          {status === 'offline' && (
            <div className="w-16 h-16 rounded-2xl bg-amber-50 border border-amber-200 text-amber-600 flex items-center justify-center">
              <WifiOffIcon size={28} />
            </div>
          )}
          {status === 'error' && (
            <div
              className={`w-16 h-16 rounded-2xl border flex items-center justify-center ${
                errorKind === 'waiting'
                  ? 'bg-amber-50 border-amber-200 text-amber-600'
                  : errorKind === 'finished'
                    ? 'bg-slate-100 border-slate-300 text-slate-700'
                    : 'bg-red-50 border-red-200 text-red-600'
              }`}
            >
              {errorKind === 'waiting' ? (
                <ClockIcon size={28} />
              ) : errorKind === 'finished' ? (
                <FlagIcon size={28} />
              ) : (
                <AlertTriangleIcon size={28} />
              )}
            </div>
          )}
        </div>

        <div className="space-y-1.5">
          <h1 className="text-xl font-extrabold text-slate-900">
            {status === 'validating' && 'Validation en cours'}
            {status === 'auth_required' && 'Connexion requise'}
            {status === 'success' &&
              (result?.isArrival ? 'Arrivée validée !' : 'Balise validée')}
            {status === 'already_validated' && 'Balise déjà validée'}
            {status === 'offline' && 'Scan enregistré hors-ligne'}
            {status === 'error' &&
              (errorKind === 'waiting'
                ? 'Rallye en attente'
                : errorKind === 'finished'
                  ? 'Rallye terminé'
                  : 'Scan refusé')}
          </h1>

          <p className="text-slate-600 text-sm font-medium tabular-nums leading-relaxed">
            {message}
          </p>
        </div>

        {status === 'success' && result && (
          <div className="space-y-3 text-left">
            {result.isArrival ? (
              <div className="animate-ticket-reveal bg-emerald-50 border border-emerald-200 rounded-2xl p-4 space-y-1.5">
                <p className="text-xs uppercase tracking-wider text-emerald-800 font-extrabold flex items-center gap-1.5">
                  <TrophyIcon size={15} />
                  Chasse au Fût terminée
                </p>
                <p className="text-sm text-emerald-950 font-medium leading-relaxed tabular-nums">
                  Arrivée enregistrée
                  {result.finishedAt ? ` à ${formatTimeShortFR(result.finishedAt)}` : ''} avec{' '}
                  {result.stepNumber} / {result.totalSteps} balises validées.
                </p>
              </div>
            ) : (
              <>
                {result.clue ? (
                  <div className="animate-ticket-reveal bg-slate-50 border border-slate-200 border-l-4 border-l-orange-600 rounded-2xl p-4 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs uppercase tracking-wider text-orange-600 font-extrabold flex items-center gap-1.5 tabular-nums">
                        <TicketIcon size={14} />
                        INDICE #{String(result.stepNumber).padStart(2, '0')} débloqué
                      </p>
                      {result.clueCategory && (
                        <span
                          className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full border ${
                            result.clueCategory === 'zone'
                              ? 'bg-purple-50 text-purple-700 border-purple-200'
                              : 'bg-slate-100 text-slate-700 border-slate-200'
                          }`}
                        >
                          {result.clueCategory === 'zone' ? 'Zone' : 'Détail'}
                        </span>
                      )}
                    </div>
                    <p className="text-sm sm:text-base text-slate-900 font-medium leading-relaxed">
                      {result.clue}
                    </p>
                  </div>
                ) : (
                  <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 text-sm text-slate-600 tabular-nums">
                    Aucun texte d&apos;indice configuré pour l&apos;étape {result.stepNumber}.
                  </div>
                )}

                {result.isCompleted ? (
                  <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-4 space-y-1">
                    <p className="text-xs uppercase tracking-wider text-emerald-800 font-extrabold flex items-center gap-1.5">
                      <FlagIcon size={14} />
                      Toutes les balises de parcours validées
                    </p>
                    <p className="text-sm font-medium text-emerald-900 tabular-nums">
                      Utilisez tous vos indices pour localiser le Fût et scanner la balise
                      Arrivée afin d&apos;arrêter votre chrono !
                    </p>
                  </div>
                ) : (
                  result.nextBeacon && (
                    <div className="bg-blue-50 border border-blue-200 rounded-2xl p-4 space-y-1.5">
                      <p className="text-xs uppercase tracking-wider text-blue-800 font-extrabold flex items-center gap-1.5 tabular-nums">
                        <CompassIcon size={14} />
                        Prochaine balise ({result.stepNumber + 1} sur {result.totalSteps})
                      </p>
                      <p className="text-base font-extrabold text-slate-900">
                        {result.nextBeacon.name}
                      </p>
                      <p className="text-xs font-medium text-blue-800/80">
                        Sa position précise est déjà prête sur ta carte.
                      </p>
                    </div>
                  )
                )}
              </>
            )}
          </div>
        )}

        <div className="space-y-2.5 pt-1">
          {status === 'offline' && (
            <button
              type="button"
              onClick={() => void submitScan()}
              className="w-full min-h-[48px] px-4 bg-orange-600 hover:bg-orange-700 text-white rounded-xl font-bold text-sm transition flex items-center justify-center gap-2"
            >
              <RefreshIcon size={16} />
              Réessayer maintenant
            </button>
          )}

          {status === 'auth_required' ? (
            <button
              type="button"
              onClick={handleGoToLogin}
              className="w-full min-h-[52px] px-4 bg-blue-700 hover:bg-blue-800 text-white rounded-xl font-bold text-base shadow-sm transition active:scale-[0.99]"
            >
              Se connecter / Créer une équipe
            </button>
          ) : (
            <button
              type="button"
              onClick={() => window.location.replace('/')}
              className="w-full min-h-[52px] px-4 bg-blue-700 hover:bg-blue-800 text-white rounded-xl font-bold text-base shadow-sm transition active:scale-[0.99] flex items-center justify-center gap-2"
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
  );
}

export default function ScanPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-dvh bg-alpine-topo text-slate-700 font-semibold p-6 flex items-center justify-center">
          Chargement…
        </div>
      }
    >
      <ScanProcessor />
    </Suspense>
  );
}
