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

type OfflineScanItem = {
  token: string;
  scannedAt: string;
};

function saveOfflineScan(token: string) {
  try {
    const raw = localStorage.getItem('rallye_offline_scans');
    const queue: OfflineScanItem[] = raw ? JSON.parse(raw) : [];
    if (!queue.some((item) => item.token === token)) {
      queue.push({ token, scannedAt: new Date().toISOString() });
      localStorage.setItem('rallye_offline_scans', JSON.stringify(queue));
    }
  } catch {
    // Ignore storage quota errors
  }
}

function removeOfflineScan(token: string) {
  try {
    const raw = localStorage.getItem('rallye_offline_scans');
    if (!raw) return;
    const queue: OfflineScanItem[] = JSON.parse(raw);
    const filtered = queue.filter((item) => item.token !== token);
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
  const [message, setMessage] = useState('Vérification de la balise en cours...');
  const [result, setResult] = useState<ScanSuccessData | null>(null);

  const submitScan = useCallback(async () => {
    if (!token) {
      setStatus('error');
      setMessage('Lien de balise invalide (token manquant).');
      return;
    }

    setStatus('validating');
    setMessage('Vérification de la balise en cours...');

    try {
      const res = await fetch('/api/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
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
        removeOfflineScan(token);
        setStatus('error');
        setMessage(data.error || 'Validation refusée.');
        return;
      }

      removeOfflineScan(token);
      setStatus('success');
      setMessage(`Étape ${data.stepNumber} / ${data.totalSteps} validée — ${data.beaconName}`);
      setResult(data as ScanSuccessData);
    } catch {
      saveOfflineScan(token);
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
    <div className="min-h-screen bg-slate-950 text-white flex flex-col items-center justify-center p-6 text-center">
      <div className="max-w-md w-full bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-xl space-y-5">
        <h1 className="text-xl font-bold">
          {status === 'validating' && '⏳ Validation de la balise...'}
          {status === 'auth_required' && '🔐 Connexion équipe requise'}
          {status === 'success' && '🎉 Balise Validée !'}
          {status === 'offline' && '📶 Hors-Ligne (Sauvegardé)'}
          {status === 'error' && '❌ Scan refusé'}
        </h1>

        <p className="text-slate-300 text-sm">{message}</p>

        {status === 'success' && result && (
          <div className="space-y-3 text-left">
            {result.clue ? (
              <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-4 space-y-1">
                <p className="text-xs uppercase tracking-wider text-amber-400 font-semibold">
                  Indice n°{result.stepNumber} débloqué :
                </p>
                <p className="text-sm text-amber-100 font-medium">{result.clue}</p>
              </div>
            ) : (
              <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs text-slate-400">
                Aucun texte d&apos;indice configuré pour l&apos;étape {result.stepNumber}.
              </div>
            )}

            {result.isCompleted ? (
              <div className="bg-emerald-500/15 border border-emerald-500/40 rounded-xl p-4 space-y-1">
                <p className="text-xs uppercase tracking-wider text-emerald-300 font-semibold">
                  🏁 Dernière balise validée !
                </p>
                <p className="text-sm text-emerald-100">
                  Bravo ! Vous avez terminé les {result.totalSteps} étapes de votre parcours.
                </p>
              </div>
            ) : (
              result.nextBeacon && (
                <div className="bg-orange-500/15 border border-orange-500/40 rounded-xl p-4 space-y-1">
                  <p className="text-xs uppercase tracking-wider text-orange-300 font-semibold">
                    🎯 Prochaine balise révélée ({result.stepNumber + 1} / {result.totalSteps}) :
                  </p>
                  <p className="text-base font-bold text-white">{result.nextBeacon.name}</p>
                  {typeof result.nextBeacon.latitude === 'number' &&
                  typeof result.nextBeacon.longitude === 'number' ? (
                    <p className="text-xs font-mono text-orange-200">
                      GPS : {result.nextBeacon.latitude.toFixed(5)},{' '}
                      {result.nextBeacon.longitude.toFixed(5)}
                    </p>
                  ) : (
                    <p className="text-xs text-amber-200">Coordonnées GPS en attente</p>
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
            className="w-full py-2.5 bg-amber-600 hover:bg-amber-500 rounded-xl font-semibold text-sm transition"
          >
            🔄 Réessayer maintenant
          </button>
        )}

        {status === 'auth_required' ? (
          <button
            type="button"
            onClick={handleGoToLogin}
            className="w-full py-3 bg-emerald-600 hover:bg-emerald-500 rounded-xl font-semibold transition"
          >
            Se connecter / Créer une équipe
          </button>
        ) : (
          <button
            type="button"
            onClick={() => router.push('/')}
            className="w-full py-3 bg-blue-600 hover:bg-blue-500 rounded-xl font-semibold transition"
          >
            Retour à la carte
          </button>
        )}
      </div>
    </div>
  );
}

export default function ScanPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-slate-950 p-6 text-white">Chargement...</div>}>
      <ScanProcessor />
    </Suspense>
  );
}
