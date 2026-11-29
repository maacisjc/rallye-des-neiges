'use client';

import { useEffect, useState, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';

function ScanProcessor() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const [status, setStatus] = useState<'locating' | 'validating' | 'success' | 'error' | 'offline'>('locating');
  const [message, setMessage] = useState('Acquisition GPS en cours...');
  const [clue, setClue] = useState<string | null>(null);
  const [revealedCheckpoint, setRevealedCheckpoint] = useState<{
    id: string;
    name: string;
    lat: number;
    lng: number;
    points: number;
  } | null>(null);

  useEffect(() => {
    const teamId = localStorage.getItem('cse_team_id');
    if (!teamId) {
      router.push('/?redirect=' + encodeURIComponent(window.location.href));
      return;
    }

    const checkpointId = searchParams.get('c');
    const token = searchParams.get('t');

    if (!navigator.geolocation) {
      queueMicrotask(() => {
        setStatus('error');
        setMessage('Active la géolocalisation dans les réglages de ton téléphone.');
      });
      return;
    }

    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        setStatus('validating');
        setMessage('Vérification de la balise...');

        const payload = {
          teamId,
          checkpointId,
          token,
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          offlineTimestamp: new Date().toISOString(),
        };

        try {
          const res = await fetch('/api/validate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          const data = await res.json();

          if (!res.ok) {
            setStatus('error');
            setMessage(data.error || 'Validation refusée.');
            return;
          }

          setStatus('success');
          setMessage(`+${data.points} pts — ${data.checkpointName} validée !`);
          setClue(data.clue);
          setRevealedCheckpoint(data.revealedCheckpoint || null);
        } catch {
          const queue = JSON.parse(localStorage.getItem('cse_offline_scans') || '[]');
          queue.push(payload);
          localStorage.setItem('cse_offline_scans', JSON.stringify(queue));
          setStatus('offline');
          setMessage('Pas de réseau 4G ! Scan sauvegardé, il sera validé automatiquement dès que tu captes.');
        }
      },
      () => {
        setStatus('error');
        setMessage('Impossible de récupérer ta position GPS. Autorise la localisation pour Safari/Chrome.');
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  }, [searchParams, router]);

  return (
    <div className="min-h-screen bg-slate-950 text-white flex flex-col items-center justify-center p-6 text-center">
      <div className="max-w-md w-full bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-xl">
        <h1 className="text-xl font-bold mb-4">
          {status === 'locating' && '📡 Recherche GPS...'}
          {status === 'validating' && '⏳ Validation...'}
          {status === 'success' && '🎉 Balise Validée !'}
          {status === 'offline' && '📶 Hors-Ligne (Sauvegardé)'}
          {status === 'error' && '❌ Échec du Scan'}
        </h1>

        <p className="text-slate-300 mb-6">{message}</p>

        {clue && (
          <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-4 mb-4 text-left">
            <p className="text-xs uppercase tracking-wider text-amber-400 font-semibold mb-1">
              Indice débloqué pour le fût :
            </p>
            <p className="text-amber-100 font-medium">{clue}</p>
          </div>
        )}

        {revealedCheckpoint && (
          <div className="bg-purple-500/15 border border-purple-500/40 rounded-xl p-4 mb-6 text-left space-y-1">
            <p className="text-xs uppercase tracking-wider text-purple-300 font-semibold">
              🔓 Nouvelle localisation privée révélée !
            </p>
            <p className="text-base font-bold text-white">{revealedCheckpoint.name}</p>
            <p className="text-xs font-mono text-purple-200">
              GPS : {revealedCheckpoint.lat.toFixed(6)}, {revealedCheckpoint.lng.toFixed(6)} (+
              {revealedCheckpoint.points} pts)
            </p>
            <p className="text-xs text-slate-300 pt-1">
              Elle est maintenant visible sur ta carte !
            </p>
          </div>
        )}

        <button
          onClick={() => router.push('/')}
          className="w-full py-3 bg-blue-600 hover:bg-blue-500 rounded-xl font-semibold transition"
        >
          Retour à la carte
        </button>
      </div>
    </div>
  );
}

export default function ScanPage() {
  return (
    <Suspense fallback={<div className="p-6 text-white">Chargement...</div>}>
      <ScanProcessor />
    </Suspense>
  );
}