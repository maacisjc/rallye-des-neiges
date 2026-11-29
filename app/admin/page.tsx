'use client';

import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';

type AdminCheckpoint = {
  id: string;
  name: string;
  lat: number;
  lng: number;
  points: number;
  backup_code?: string;
  is_final?: boolean;
};

type AdminTeam = {
  id: string;
  name: string;
  score: number;
  pin_code?: string;
};

type RecentScan = {
  id: string;
  scanned_at: string;
  distance_meters: number;
  team_id: string;
  checkpoint_id: string;
  teams: { name: string } | null;
  checkpoints: { name: string; points: number } | null;
};

type GameState = {
  id?: number;
  is_frozen: boolean;
  sprint_final: boolean;
};

export default function AdminPage() {
  const [pinInput, setPinInput] = useState('');
  const [adminPin, setAdminPin] = useState<string | null>(null);
  const [authError, setAuthError] = useState('');

  const [activeTab, setActiveTab] = useState<'calibrate' | 'live'>('live');
  const [loading, setLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const [checkpoints, setCheckpoints] = useState<AdminCheckpoint[]>([]);
  const [teams, setTeams] = useState<AdminTeam[]>([]);
  const [recentScans, setRecentScans] = useState<RecentScan[]>([]);
  const [gameState, setGameState] = useState<GameState>({ is_frozen: false, sprint_final: false });
  const [gameStateTableMissing, setGameStateTableMissing] = useState(false);
  const [calibratingId, setCalibratingId] = useState<string | null>(null);

  const fetchAdminData = useCallback(async (pin: string) => {
    setLoading(true);
    try {
      const res = await fetch('/api/admin', {
        headers: { 'x-admin-pin': pin },
      });
      if (res.status === 401) {
        sessionStorage.removeItem('cse_admin_pin');
        setAdminPin(null);
        setAuthError('Code PIN administrateur incorrect.');
        return;
      }
      const data = await res.json();
      if (!res.ok) {
        setStatusMsg(`❌ ${data.error || 'Erreur de chargement'}`);
        return;
      }
      setCheckpoints(data.checkpoints || []);
      setTeams(data.teams || []);
      setRecentScans(data.recentScans || []);
      setGameState(data.gameState || { is_frozen: false, sprint_final: false });
      setGameStateTableMissing(Boolean(data.gameStateTableMissing));
    } catch {
      setStatusMsg('❌ Impossible de contacter le serveur.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const savedPin = sessionStorage.getItem('cse_admin_pin');
    if (savedPin) {
      setAdminPin(savedPin);
      fetchAdminData(savedPin);
    }
  }, [fetchAdminData]);

  // Abonnement Supabase Realtime pour le classement et les scans en direct
  useEffect(() => {
    if (!adminPin) return;

    const channel = supabase
      .channel('admin-live-board')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'scans' }, () => {
        fetchAdminData(adminPin);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'teams' }, () => {
        fetchAdminData(adminPin);
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [adminPin, fetchAdminData]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    const trimmed = pinInput.trim();
    if (!trimmed) return;

    const res = await fetch('/api/admin', {
      headers: { 'x-admin-pin': trimmed },
    });

    if (res.status === 401) {
      setAuthError('Code PIN administrateur incorrect.');
      return;
    }

    sessionStorage.setItem('cse_admin_pin', trimmed);
    setAdminPin(trimmed);
    const data = await res.json();
    setCheckpoints(data.checkpoints || []);
    setTeams(data.teams || []);
    setRecentScans(data.recentScans || []);
    setGameState(data.gameState || { is_frozen: false, sprint_final: false });
    setGameStateTableMissing(Boolean(data.gameStateTableMissing));
  };

  const handleCalibrate = (cp: AdminCheckpoint) => {
    if (!adminPin || !navigator.geolocation) {
      setStatusMsg('❌ Géolocalisation indisponible sur cet appareil.');
      return;
    }

    setCalibratingId(cp.id);
    setStatusMsg(`📡 Acquisition GPS pour "${cp.name}"...`);

    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const lat = Number(pos.coords.latitude.toFixed(6));
          const lng = Number(pos.coords.longitude.toFixed(6));
          const accuracy = Math.round(pos.coords.accuracy);

          const res = await fetch('/api/admin', {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              'x-admin-pin': adminPin,
            },
            body: JSON.stringify({
              action: 'calibrate',
              checkpointId: cp.id,
              lat,
              lng,
            }),
          });

          const data = await res.json();
          if (!res.ok) {
            setStatusMsg(`❌ ${data.error}`);
          } else {
            setCheckpoints((prev) =>
              prev.map((item) => (item.id === cp.id ? { ...item, lat, lng } : item))
            );
            setStatusMsg(`✅ "${cp.name}" calibrée (${lat}, ${lng} — précision ±${accuracy}m)`);
          }
        } catch {
          setStatusMsg('❌ Erreur réseau lors du calibrage.');
        } finally {
          setCalibratingId(null);
        }
      },
      () => {
        setCalibratingId(null);
        setStatusMsg('❌ Impossible de récupérer le GPS. Vérifie les autorisations.');
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
    );
  };

  const handleToggleGameState = async (field: 'is_frozen' | 'sprint_final') => {
    if (!adminPin) return;
    const nextValue = !gameState[field];

    try {
      const res = await fetch('/api/admin', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-pin': adminPin,
        },
        body: JSON.stringify({
          action: 'toggle_game_state',
          [field]: nextValue,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatusMsg(`❌ ${data.error}`);
        return;
      }
      setGameState(data.gameState);
      setGameStateTableMissing(false);
      setStatusMsg(
        field === 'is_frozen'
          ? nextValue
            ? '⏸️ Freeze de midi activé : les scans sont bloqués.'
            : '▶️ Freeze levé : les scans sont de nouveau autorisés.'
          : nextValue
            ? '🔥 Sprint Final déclenché : le cercle orange est visible sur la carte !'
            : 'Sprint Final désactivé.'
      );
    } catch {
      setStatusMsg('❌ Erreur réseau lors du changement d’état.');
    }
  };

  // ÉCRAN LOGIN ADMIN
  if (!adminPin) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex flex-col justify-center p-6">
        <div className="max-w-sm w-full mx-auto bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-xl">
          <div className="text-center mb-6">
            <span className="text-3xl">🛠️</span>
            <h1 className="text-xl font-bold mt-2">Espace Organisateur</h1>
            <p className="text-slate-400 text-sm">Rallye des Neiges — San Sicario</p>
          </div>

          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="block text-xs uppercase text-slate-400 mb-1">
                Code PIN Organisateur
              </label>
              <input
                type="password"
                inputMode="numeric"
                required
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value)}
                placeholder="••••"
                className="w-full px-4 py-3 rounded-xl bg-slate-950 border border-slate-800 focus:border-blue-500 outline-none text-center tracking-widest"
              />
            </div>

            {authError && <p className="text-red-400 text-sm">{authError}</p>}

            <button
              type="submit"
              className="w-full py-3 bg-blue-600 hover:bg-blue-500 rounded-xl font-bold transition"
            >
              Accéder au panneau
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-white pb-12">
      {/* Header */}
      <header className="bg-slate-900 border-b border-slate-800 px-4 py-3.5 sticky top-0 z-20">
        <div className="max-w-2xl mx-auto flex items-center justify-between gap-2">
          <div>
            <h1 className="font-bold text-base sm:text-lg">🛠️ Admin — Rallye des Neiges</h1>
            <div className="flex items-center gap-2 mt-0.5">
              {gameState.is_frozen && (
                <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-sky-500/20 text-sky-300 border border-sky-500/40">
                  Freeze actif
                </span>
              )}
              {gameState.sprint_final && (
                <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-orange-500/20 text-orange-300 border border-orange-500/40">
                  Sprint Final
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => fetchAdminData(adminPin)}
              className="px-3 py-1.5 text-xs bg-slate-800 hover:bg-slate-700 rounded-lg font-medium"
            >
              {loading ? '...' : '🔄'}
            </button>
            <button
              type="button"
              onClick={() => {
                sessionStorage.removeItem('cse_admin_pin');
                setAdminPin(null);
              }}
              className="px-3 py-1.5 text-xs text-slate-400 hover:text-white bg-slate-800/60 rounded-lg"
            >
              Quitter
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-2xl mx-auto p-4 space-y-5">
        {/* Onglets */}
        <div className="grid grid-cols-2 gap-2 bg-slate-900 p-1 rounded-xl border border-slate-800">
          <button
            type="button"
            onClick={() => setActiveTab('live')}
            className={`py-2.5 rounded-lg text-sm font-semibold transition ${
              activeTab === 'live'
                ? 'bg-blue-600 text-white shadow'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            🏆 Classement & Contrôle
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('calibrate')}
            className={`py-2.5 rounded-lg text-sm font-semibold transition ${
              activeTab === 'calibrate'
                ? 'bg-blue-600 text-white shadow'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            📍 Calibrage Terrain
          </button>
        </div>

        {/* Message d'état */}
        {statusMsg && (
          <div className="bg-slate-900 border border-slate-700 rounded-xl px-4 py-3 text-sm text-slate-200 flex justify-between items-center gap-3">
            <span>{statusMsg}</span>
            <button
              type="button"
              onClick={() => setStatusMsg(null)}
              className="text-slate-500 hover:text-white text-xs"
            >
              ✕
            </button>
          </div>
        )}

        {/* Alerte si table game_state absente */}
        {gameStateTableMissing && (
          <div className="bg-amber-500/10 border border-amber-500/40 rounded-xl p-4 text-xs text-amber-200 space-y-2">
            <p className="font-semibold">
              ⚠️ La table <code>game_state</code> n&apos;existe pas encore dans Supabase.
            </p>
            <p>Exécute ce SQL dans Supabase pour activer Freeze & Sprint Final :</p>
            <pre className="bg-slate-950 p-2.5 rounded-lg overflow-x-auto text-[11px] text-slate-300">
{`create table if not exists game_state (
  id int primary key default 1,
  is_frozen boolean default false,
  sprint_final boolean default false,
  updated_at timestamptz default now()
);
insert into game_state (id, is_frozen, sprint_final) values (1, false, false) on conflict do nothing;`}
            </pre>
          </div>
        )}

        {/* ONGLET 1 : CLASSEMENT LIVE & CONTROLE */}
        {activeTab === 'live' && (
          <div className="space-y-6">
            {/* Contrôles globaux */}
            <section className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => handleToggleGameState('is_frozen')}
                className={`p-4 rounded-2xl border text-left transition ${
                  gameState.is_frozen
                    ? 'bg-sky-500/20 border-sky-400 text-sky-100'
                    : 'bg-slate-900 border-slate-800 text-slate-200 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="font-bold text-sm">⏸️ Freeze de midi</span>
                  <span
                    className={`text-xs font-bold px-2 py-0.5 rounded-full ${
                      gameState.is_frozen ? 'bg-sky-500 text-slate-950' : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {gameState.is_frozen ? 'ON' : 'OFF'}
                  </span>
                </div>
                <p className="text-xs text-slate-400">
                  Bloque temporairement les validations de balises pendant la pause repas.
                </p>
              </button>

              <button
                type="button"
                onClick={() => handleToggleGameState('sprint_final')}
                className={`p-4 rounded-2xl border text-left transition ${
                  gameState.sprint_final
                    ? 'bg-orange-500/20 border-orange-400 text-orange-100'
                    : 'bg-slate-900 border-slate-800 text-slate-200 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="font-bold text-sm">🔥 Sprint Final (14h30)</span>
                  <span
                    className={`text-xs font-bold px-2 py-0.5 rounded-full ${
                      gameState.sprint_final
                        ? 'bg-orange-500 text-slate-950'
                        : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {gameState.sprint_final ? 'ON' : 'OFF'}
                  </span>
                </div>
                <p className="text-xs text-slate-400">
                  Affiche la zone orange du fût sur la carte des joueurs selon leur score.
                </p>
              </button>
            </section>

            {/* Classement */}
            <section className="space-y-2.5">
              <h2 className="text-xs uppercase tracking-wider text-slate-400 font-semibold">
                Classement en direct ({teams.length} équipes)
              </h2>
              <div className="bg-slate-900 border border-slate-800 rounded-2xl divide-y divide-slate-800">
                {teams.length === 0 ? (
                  <p className="p-4 text-sm text-slate-400 text-center">Aucune équipe enregistrée.</p>
                ) : (
                  teams.map((t, index) => (
                    <div key={t.id} className="px-4 py-3 flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <span className="w-6 text-center font-bold text-sm text-slate-400">
                          {index === 0 ? '🥇' : index === 1 ? '🥈' : index === 2 ? '🥉' : `${index + 1}.`}
                        </span>
                        <span className="font-semibold text-sm">{t.name}</span>
                      </div>
                      <span className="bg-amber-500/15 border border-amber-500/30 text-amber-300 text-xs font-bold px-2.5 py-1 rounded-lg">
                        {t.score} pts
                      </span>
                    </div>
                  ))
                )}
              </div>
            </section>

            {/* Scans récents */}
            <section className="space-y-2.5">
              <h2 className="text-xs uppercase tracking-wider text-slate-400 font-semibold">
                Scans récents ({recentScans.length})
              </h2>
              <div className="bg-slate-900 border border-slate-800 rounded-2xl divide-y divide-slate-800">
                {recentScans.length === 0 ? (
                  <p className="p-4 text-sm text-slate-400 text-center">Aucun scan pour le moment.</p>
                ) : (
                  recentScans.map((scan) => (
                    <div key={scan.id} className="px-4 py-2.5 flex items-center justify-between text-xs">
                      <div>
                        <span className="font-semibold text-white">{scan.teams?.name || 'Équipe'}</span>
                        <span className="text-slate-400"> → </span>
                        <span className="text-blue-400 font-medium">
                          {scan.checkpoints?.name || 'Balise'}
                        </span>
                      </div>
                      <div className="text-right text-slate-400">
                        <span className="text-emerald-400 font-medium mr-2">
                          +{scan.checkpoints?.points ?? 0}
                        </span>
                        <span>{scan.distance_meters}m • </span>
                        <span>
                          {new Date(scan.scanned_at).toLocaleTimeString('fr-FR', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </section>
          </div>
        )}

        {/* ONGLET 2 : CALIBRAGE TERRAIN */}
        {activeTab === 'calibrate' && (
          <div className="space-y-3">
            <p className="text-xs text-slate-400">
              Place-toi à côté de chaque balise sur les pistes et appuie sur le bouton pour enregistrer ses coordonnées GPS exactes.
            </p>

            {checkpoints.map((cp) => (
              <div
                key={cp.id}
                className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="font-bold text-sm">{cp.name}</h3>
                      {cp.is_final && (
                        <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-orange-500/20 text-orange-300 border border-orange-500/40">
                          Finale
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-400 mt-0.5">
                      +{cp.points} pts
                      {cp.backup_code ? ` • Code secours : ${cp.backup_code}` : ''}
                    </p>
                  </div>
                  <span className="text-[11px] font-mono text-slate-400 text-right">
                    {cp.lat.toFixed(5)}, {cp.lng.toFixed(5)}
                  </span>
                </div>

                <button
                  type="button"
                  disabled={calibratingId === cp.id}
                  onClick={() => handleCalibrate(cp)}
                  className="w-full py-2.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded-xl text-sm font-semibold transition active:scale-[0.99]"
                >
                  {calibratingId === cp.id
                    ? '📡 Acquisition GPS...'
                    : '📍 Calibrer avec mon GPS actuel'}
                </button>
              </div>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
