'use client';

import { useEffect, useState, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import dynamic from 'next/dynamic';
import { supabase } from '@/lib/supabase';
import type { MapCheckpoint, TargetZone } from '@/lib/geo';

const SkiMap = dynamic(() => import('@/components/SkiMap'), { ssr: false });

type Team = {
  id: string;
  name: string;
  score: number;
  assigned_order?: Array<string | number> | null;
};

type ScanRecord = {
  id: string;
  checkpoint_id: string;
  scanned_at: string;
  checkpoints: (MapCheckpoint & { clue_text?: string | null }) | null;
};

function HomeContent() {
  const searchParams = useSearchParams();
  const router = useRouter();

  const [team, setTeam] = useState<Team | null>(null);
  const [teamName, setTeamName] = useState('');
  const [pinCode, setPinCode] = useState('');
  const [loginError, setLoginError] = useState('');
  const [loading, setLoading] = useState(true);

  const [validatedScans, setValidatedScans] = useState<ScanRecord[]>([]);
  const [publicCheckpoints, setPublicCheckpoints] = useState<MapCheckpoint[]>([]);
  const [revealedCheckpoints, setRevealedCheckpoints] = useState<MapCheckpoint[]>([]);
  const [nextTarget, setNextTarget] = useState<{ lat: number; lng: number; name?: string } | null>(
    null
  );
  const [finalZone, setFinalZone] = useState<TargetZone | null>(null);
  const [sprintFinalActive, setSprintFinalActive] = useState(false);
  const [isFrozen, setIsFrozen] = useState(false);

  const [manualCode, setManualCode] = useState('');
  const [manualMsg, setManualMsg] = useState('');

  const fetchTeamData = async (teamId: string) => {
    try {
      const res = await fetch(`/api/team/state?teamId=${encodeURIComponent(teamId)}`);
      if (!res.ok) {
        if (res.status === 404) {
          localStorage.removeItem('cse_team_id');
          setTeam(null);
        }
        return;
      }

      const data = await res.json();
      setTeam(data.team as Team);
      setValidatedScans((data.validatedScans || []) as ScanRecord[]);
      setPublicCheckpoints((data.publicCheckpoints || []) as MapCheckpoint[]);
      setRevealedCheckpoints((data.revealedCheckpoints || []) as MapCheckpoint[]);
      setNextTarget(data.nextTarget || null);
      setFinalZone(data.finalZone || null);
      setIsFrozen(Boolean(data.gameState?.is_frozen));
      setSprintFinalActive(Boolean(data.gameState?.is_final_unlocked));
    } finally {
      setLoading(false);
    }
  };

  // Charger l'équipe depuis le localStorage au démarrage
  useEffect(() => {
    let active = true;
    (async () => {
      await Promise.resolve();
      if (!active) return;
      const savedId = localStorage.getItem('cse_team_id');
      if (savedId) {
        await fetchTeamData(savedId);
      } else if (active) {
        setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  // Synchronisation automatique des scans hors-ligne dès le retour de la 4G
  useEffect(() => {
    const syncOffline = async () => {
      const raw = localStorage.getItem('cse_offline_scans');
      if (!raw) return;
      const queue = JSON.parse(raw);
      if (queue.length === 0) return;

      const remaining = [];
      for (const item of queue) {
        try {
          const res = await fetch('/api/validate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(item),
          });
          if (!res.ok && res.status >= 500) remaining.push(item);
        } catch {
          remaining.push(item);
        }
      }
      localStorage.setItem('cse_offline_scans', JSON.stringify(remaining));
      const savedId = localStorage.getItem('cse_team_id');
      if (savedId) fetchTeamData(savedId);
    };

    window.addEventListener('online', syncOffline);
    syncOffline();
    return () => window.removeEventListener('online', syncOffline);
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError('');

    const { data, error } = await supabase
      .from('teams')
      .select('id')
      .ilike('name', teamName.trim())
      .eq('pin_code', pinCode.trim())
      .single();

    if (error || !data) {
      setLoginError('Nom d’équipe ou code PIN incorrect.');
      return;
    }

    localStorage.setItem('cse_team_id', data.id);
    const redirect = searchParams.get('redirect');
    if (redirect) {
      router.push(redirect);
    } else {
      fetchTeamData(data.id);
    }
  };

  const handleManualCodeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualCode.trim() || !team) return;
    setManualMsg('Acquisition GPS...');

    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const res = await fetch('/api/validate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            teamId: team.id,
            backupCode: manualCode.trim(),
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          setManualMsg(`❌ ${data.error}`);
        } else {
          const unlockedMsg = data.revealedCheckpoint
            ? ` 🔓 Balise révélée : ${data.revealedCheckpoint.name} !`
            : '';
          setManualMsg(`✅ +${data.points} pts ! Indice débloqué.${unlockedMsg}`);
          setManualCode('');
          fetchTeamData(team.id);
        }
      },
      () => setManualMsg('❌ Active le GPS pour valider le code.'),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex items-center justify-center">
        Chargement...
      </div>
    );
  }

  // ÉCRAN DE CONNEXION
  if (!team) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex flex-col justify-center p-6">
        <div className="max-w-sm w-full mx-auto bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-xl">
          <div className="text-center mb-6">
            <span className="text-3xl">🎿🍺</span>
            <h1 className="text-2xl font-bold mt-2">Rallye des Neiges</h1>
            <p className="text-slate-400 text-sm">San Sicario — Chasse au Fût CSE</p>
          </div>

          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="block text-xs uppercase text-slate-400 mb-1">Nom d&apos;équipe</label>
              <input
                type="text"
                required
                value={teamName}
                onChange={(e) => setTeamName(e.target.value)}
                placeholder="Ex: Les Bronzés"
                className="w-full px-4 py-3 rounded-xl bg-slate-950 border border-slate-800 focus:border-blue-500 outline-none"
              />
            </div>
            <div>
              <label className="block text-xs uppercase text-slate-400 mb-1">Code PIN (4 chiffres)</label>
              <input
                type="password"
                inputMode="numeric"
                required
                value={pinCode}
                onChange={(e) => setPinCode(e.target.value)}
                placeholder="••••"
                className="w-full px-4 py-3 rounded-xl bg-slate-950 border border-slate-800 focus:border-blue-500 outline-none"
              />
            </div>

            {loginError && <p className="text-red-400 text-sm">{loginError}</p>}

            <button
              type="submit"
              className="w-full py-3 bg-blue-600 hover:bg-blue-500 rounded-xl font-bold transition"
            >
              Rejoindre la course
            </button>
          </form>
        </div>
      </div>
    );
  }

  const validatedCheckpoints = validatedScans
    .map((s) => s.checkpoints)
    .filter((cp): cp is MapCheckpoint & { clue_text?: string | null } => Boolean(cp));

  return (
    <div className="min-h-screen bg-slate-950 text-white pb-12">
      {/* Header Score */}
      <header className="bg-slate-900 border-b border-slate-800 px-5 py-4 flex justify-between items-center sticky top-0 z-20">
        <div>
          <h1 className="font-bold text-lg leading-tight">{team.name}</h1>
          <p className="text-xs text-slate-400">{validatedScans.length} balise(s) validée(s)</p>
        </div>
        <div className="bg-amber-500/20 border border-amber-500/40 px-3 py-1.5 rounded-xl text-amber-300 font-bold">
          {team.score} pts
        </div>
      </header>

      <main className="max-w-md mx-auto p-4 space-y-6">
        {isFrozen && (
          <div className="bg-sky-500/15 border border-sky-500/40 rounded-2xl p-3.5 text-sm text-sky-200">
            ⏸️ <strong>Freeze de midi en cours :</strong> les scans et validations sont temporairement
            suspendus. Profite de la pause !
          </div>
        )}

        {sprintFinalActive && (
          <div className="bg-orange-500/15 border border-orange-500/40 rounded-2xl p-3.5 text-sm text-orange-200">
            🔥 <strong>Sprint Final activé !</strong> Rejoins le cercle orange sur la carte pour trouver
            le fût{finalZone ? ` (rayon : ${finalZone.radius}m)` : ''}.
          </div>
        )}

        {/* Carte Interactive */}
        <section>
          <h2 className="text-xs uppercase tracking-wider text-slate-400 font-semibold mb-2">
            Carte du domaine (San Sicario)
          </h2>
          <SkiMap
            validatedCheckpoints={validatedCheckpoints}
            publicCheckpoints={publicCheckpoints}
            revealedCheckpoints={revealedCheckpoints}
            nextTarget={nextTarget}
            finalZone={finalZone}
          />
        </section>

        {/* Balises privées révélées par un QR/NFC */}
        {revealedCheckpoints.length > 0 && (
          <section className="space-y-2">
            <h2 className="text-xs uppercase tracking-wider text-purple-300 font-semibold">
              🔓 Localisation(s) privée(s) révélée(s) ({revealedCheckpoints.length})
            </h2>
            {revealedCheckpoints.map((cp) => (
              <div
                key={cp.id}
                className="bg-purple-500/15 border border-purple-500/40 rounded-2xl p-4 space-y-1"
              >
                <div className="flex justify-between items-center text-sm font-bold text-purple-200">
                  <span>{cp.name}</span>
                  <span>+{cp.points} pts</span>
                </div>
                <p className="text-xs font-mono text-purple-300">
                  GPS : {cp.lat.toFixed(6)}, {cp.lng.toFixed(6)}
                </p>
                <p className="text-xs text-slate-300">
                  Rends-toi sur place et scanne la balise pour valider !
                </p>
              </div>
            ))}
          </section>
        )}

        {/* Balises publiques visibles */}
        {publicCheckpoints.length > 0 && (
          <section className="space-y-2">
            <h2 className="text-xs uppercase tracking-wider text-emerald-300 font-semibold">
              🌍 Balise(s) publique(s) de départ ({publicCheckpoints.length})
            </h2>
            {publicCheckpoints.map((cp) => (
              <div
                key={cp.id}
                className="bg-emerald-500/10 border border-emerald-500/30 rounded-2xl p-3.5 flex justify-between items-center"
              >
                <div>
                  <p className="text-sm font-semibold text-emerald-200">{cp.name}</p>
                  <p className="text-[11px] font-mono text-slate-400">
                    {cp.lat.toFixed(5)}, {cp.lng.toFixed(5)}
                  </p>
                </div>
                <span className="text-xs font-bold text-emerald-300">+{cp.points} pts</span>
              </div>
            ))}
          </section>
        )}

        {/* Code de secours manuel */}
        <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
          <h2 className="text-xs uppercase tracking-wider text-slate-400 font-semibold mb-2">
            Puce NFC / QR illisible ? Entre le code :
          </h2>
          <form onSubmit={handleManualCodeSubmit} className="flex gap-2">
            <input
              type="text"
              maxLength={6}
              value={manualCode}
              onChange={(e) => setManualCode(e.target.value.toUpperCase())}
              placeholder="Ex: SKI4"
              className="flex-1 px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 uppercase font-mono text-center tracking-widest"
            />
            <button
              type="submit"
              className="px-4 py-2 bg-slate-800 hover:bg-slate-700 rounded-xl font-semibold text-sm"
            >
              Valider
            </button>
          </form>
          {manualMsg && <p className="text-xs mt-2 text-slate-300">{manualMsg}</p>}
        </section>

        {/* Indices débloqués */}
        <section className="space-y-3">
          <h2 className="text-xs uppercase tracking-wider text-slate-400 font-semibold">
            Indices débloqués ({validatedScans.length})
          </h2>
          {validatedScans.length === 0 ? (
            <div className="bg-slate-900/50 border border-slate-800/80 rounded-2xl p-5 text-center text-sm text-slate-400">
              Scanne ta première balise NFC ou QR code sur les pistes pour débloquer un indice vers
              le fût !
            </div>
          ) : (
            validatedScans.map((scan) => (
              <div
                key={scan.id}
                className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-1"
              >
                <div className="flex justify-between text-xs text-slate-400">
                  <span className="font-semibold text-blue-400">{scan.checkpoints?.name}</span>
                  <span>+{scan.checkpoints?.points} pts</span>
                </div>
                <p className="text-sm text-slate-100">{scan.checkpoints?.clue_text}</p>
              </div>
            ))
          )}
        </section>

        <div className="pt-4 text-center">
          <button
            type="button"
            onClick={() => {
              localStorage.removeItem('cse_team_id');
              setTeam(null);
            }}
            className="text-xs text-slate-500 underline"
          >
            Changer d&apos;équipe
          </button>
        </div>
      </main>
    </div>
  );
}

export default function HomePage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-slate-950 text-white p-6">Chargement...</div>}>
      <HomeContent />
    </Suspense>
  );
}
