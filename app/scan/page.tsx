'use client';

import { useCallback, useEffect, useRef, useState, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import type { PublicBeacon } from '@/lib/types';

type ScanSuccessData = {
  stepNumber: number;
  totalSteps: number;
  beaconName: string;
  clue: string | null;
  nextBeacon: PublicBeacon | null;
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
  teamId?: string | null;
  geo?: ScanGeoPayload;
};

const ACTIVE_TEAM_STORAGE_KEY = 'rallye_active_team_id';

const CONFETTI_PIECES = [
  { left: '8%', color: '#f97316', delay: '0s' },
  { left: '16%', color: '#2563eb', delay: '0.12s' },
  { left: '24%', color: '#10b981', delay: '0.05s' },
  { left: '34%', color: '#eab308', delay: '0.18s' },
  { left: '44%', color: '#ec4899', delay: '0.08s' },
  { left: '54%', color: '#2563eb', delay: '0.15s' },
  { left: '64%', color: '#f97316', delay: '0.03s' },
  { left: '74%', color: '#10b981', delay: '0.2s' },
  { left: '82%', color: '#eab308', delay: '0.1s' },
  { left: '90%', color: '#ec4899', delay: '0.16s' },
];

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
    }, 5000);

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
      { enableHighAccuracy: true, timeout: 5000, maximumAge: 15000 }
    );
  });
}

function saveOfflineScan(token: string, teamId: string | null, geo?: ScanGeoPayload) {
  try {
    const raw = localStorage.getItem('rallye_offline_scans');
    const queue: OfflineScanItem[] = raw ? JSON.parse(raw) : [];
    const exists = queue.some(
      (item) => item.token === token && (item.teamId ?? null) === (teamId ?? null)
    );
    if (!exists) {
      queue.push({ token, scannedAt: new Date().toISOString(), teamId, geo });
      localStorage.setItem('rallye_offline_scans', JSON.stringify(queue));
    }
  } catch {
    // Ignore storage quota errors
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

  const [status, setStatus] = useState<
    'validating' | 'auth_required' | 'success' | 'error' | 'offline'
  >('validating');
  const [errorHeading, setErrorHeading] = useState('❌ Scan refusé');
  const [message, setMessage] = useState('Vérification de la balise en cours...');
  const [result, setResult] = useState<ScanSuccessData | null>(null);

  const submitScan = useCallback(async () => {
    if (!token) {
      setStatus('error');
      setMessage('Lien de balise invalide (token manquant).');
      return;
    }

    const activeTeamId = getStoredActiveTeamId();
    setStatus('validating');
    setMessage('Vérification GPS et validation de la balise...');

    const geo = await captureScanGeo();

    try {
      const res = await fetch('/api/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, geo }),
        signal: AbortSignal.timeout(8000),
      });

      const data = await res.json();

      if (res.status === 401 && data.requireAuth) {
        setStatus('auth_required');
        setMessage(
          data.error || "Tu dois d'abord te connecter à ton équipe pour valider cette balise."
        );
        return;
      }

      if (!res.ok) {
        removeOfflineScan(token, activeTeamId);
        const errMsg = data.error || 'Validation refusée.';
        if (res.status === 423) {
          setErrorHeading(
            errMsg.includes('terminé') ? '🏁 Rallye terminé' : '⏸️ Rallye en attente'
          );
        } else {
          setErrorHeading('❌ Scan refusé');
        }
        setStatus('error');
        setMessage(errMsg);
        return;
      }

      removeOfflineScan(token, activeTeamId);
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate([80, 40, 140]);
      }
      setStatus('success');
      setMessage(`Étape ${data.stepNumber} / ${data.totalSteps} — ${data.beaconName}`);
      setResult(data as ScanSuccessData);
    } catch {
      saveOfflineScan(token, activeTeamId, geo);
      setStatus('offline');
      setMessage(
        'Pas de réseau 4G ! Le scan a été sauvegardé hors-ligne et sera validé automatiquement dès que le réseau revient.'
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
    <div className="min-h-screen bg-slate-50 text-slate-950 flex flex-col items-center justify-center p-5 text-center">
      <div className="relative overflow-hidden max-w-md w-full bg-white border-2 border-slate-900 rounded-3xl p-6 shadow-xl space-y-5">
        {/* Confettis CSS légers en cas de succès */}
        {status === 'success' && (
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-40">
            {CONFETTI_PIECES.map((c, idx) => (
              <span
                key={idx}
                className="animate-confetti absolute top-2 w-2.5 h-3.5 rounded-sm"
                style={{
                  left: c.left,
                  backgroundColor: c.color,
                  animationDelay: c.delay,
                }}
              />
            ))}
          </div>
        )}

        {status === 'success' && (
          <div className="animate-scan-pop mx-auto w-20 h-20 rounded-full bg-emerald-600 border-4 border-slate-950 flex items-center justify-center shadow-lg">
            <span className="text-4xl text-white font-black">✓</span>
          </div>
        )}

        <h1 className="text-2xl font-black text-slate-950">
          {status === 'validating' && '⏳ Validation...'}
          {status === 'auth_required' && '🔐 Connexion requise'}
          {status === 'success' && '🎉 BALISE VALIDÉE !'}
          {status === 'offline' && '📶 Hors-Ligne (Sauvegardé)'}
          {status === 'error' && errorHeading}
        </h1>

        <p className="text-slate-700 text-base font-bold">{message}</p>

        {status === 'success' && result && (
          <div className="space-y-3 text-left">
            {result.clue ? (
              <div className="bg-amber-100 border-2 border-amber-600 rounded-2xl p-4 space-y-1">
                <p className="text-xs uppercase tracking-wider text-amber-900 font-black">
                  💡 Indice n°{result.stepNumber} débloqué :
                </p>
                <p className="text-base text-slate-950 font-bold">{result.clue}</p>
              </div>
            ) : (
              <div className="bg-slate-100 border-2 border-slate-300 rounded-2xl p-3.5 text-sm font-semibold text-slate-700">
                Aucun texte d&apos;indice configuré pour l&apos;étape {result.stepNumber}.
              </div>
            )}

            {result.isCompleted ? (
              <div className="bg-emerald-100 border-2 border-emerald-700 rounded-2xl p-4 space-y-1">
                <p className="text-xs uppercase tracking-wider text-emerald-900 font-black">
                  🏁 Dernière balise validée !
                </p>
                <p className="text-base font-bold text-emerald-950">
                  Bravo ! Vous avez terminé les {result.totalSteps} étapes de votre parcours.
                </p>
              </div>
            ) : (
              result.nextBeacon && (
                <div className="bg-orange-100 border-2 border-orange-600 rounded-2xl p-4 space-y-1">
                  <p className="text-xs uppercase tracking-wider text-orange-900 font-black">
                    🎯 Prochaine balise révélée ({result.stepNumber + 1} / {result.totalSteps}) :
                  </p>
                  <p className="text-lg font-black text-slate-950">{result.nextBeacon.name}</p>
                  {typeof result.nextBeacon.latitude === 'number' &&
                  typeof result.nextBeacon.longitude === 'number' ? (
                    <p className="text-xs font-mono font-bold text-slate-700">
                      GPS : {result.nextBeacon.latitude.toFixed(5)},{' '}
                      {result.nextBeacon.longitude.toFixed(5)}
                    </p>
                  ) : (
                    <p className="text-xs font-bold text-amber-900">Coordonnées GPS en attente</p>
                  )}
                </div>
              )
            )}
          </div>
        )}

        {status === 'offline' && (
          <button
            type="button"
            onClick={() => void submitScan()}
            className="w-full min-h-[56px] py-3.5 bg-amber-500 hover:bg-amber-600 text-slate-950 border-2 border-slate-950 rounded-2xl font-black text-base transition active:scale-[0.98]"
          >
            🔄 Réessayer maintenant
          </button>
        )}

        {status === 'auth_required' ? (
          <button
            type="button"
            onClick={handleGoToLogin}
            className="w-full min-h-[60px] py-4 bg-emerald-600 hover:bg-emerald-700 text-white border-2 border-slate-950 rounded-2xl font-black text-base shadow-md transition active:scale-[0.98]"
          >
            Se connecter / Créer une équipe
          </button>
        ) : (
          <button
            type="button"
            onClick={() => router.push('/')}
            className="w-full min-h-[60px] py-4 bg-blue-600 hover:bg-blue-700 text-white border-2 border-slate-950 rounded-2xl font-black text-lg shadow-md transition active:scale-[0.98]"
          >
            🗺️ Retour à la carte
          </button>
        )}
      </div>
    </div>
  );
}

export default function ScanPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-50 text-slate-950 font-bold p-6 flex items-center justify-center">
          Chargement...
        </div>
      }
    >
      <ScanProcessor />
    </Suspense>
  );
}
