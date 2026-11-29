'use client';

import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import AdminQrModal from '@/components/AdminQrModal';

type AdminCheckpoint = {
  id: string;
  name: string;
  lat: number;
  lng: number;
  points: number;
  secret_token: string;
  backup_code?: string;
  clue_text?: string;
  is_final?: boolean;
  is_public?: boolean;
  reveals_checkpoint_id?: string | null;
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
  is_final_unlocked: boolean;
};

const EMPTY_FORM = {
  name: '',
  lat: '',
  lng: '',
  points: '100',
  backup_code: '',
  clue_text: '',
  is_public: true,
  is_final: false,
  reveals_checkpoint_id: '',
};

export default function AdminPage() {
  const [pinInput, setPinInput] = useState('');
  const [adminPin, setAdminPin] = useState<string | null>(null);
  const [authError, setAuthError] = useState('');

  const [activeTab, setActiveTab] = useState<'checkpoints' | 'live'>('checkpoints');
  const [loading, setLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const [checkpoints, setCheckpoints] = useState<AdminCheckpoint[]>([]);
  const [teams, setTeams] = useState<AdminTeam[]>([]);
  const [recentScans, setRecentScans] = useState<RecentScan[]>([]);
  const [gameState, setGameState] = useState<GameState>({
    is_frozen: false,
    is_final_unlocked: false,
  });
  const [gameStateTableMissing, setGameStateTableMissing] = useState(false);
  const [visibilityColumnsMissing, setVisibilityColumnsMissing] = useState(false);

  const [calibratingId, setCalibratingId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [qrTarget, setQrTarget] = useState<AdminCheckpoint | null>(null);

  const applyAdminPayload = (data: {
    checkpoints?: AdminCheckpoint[];
    teams?: AdminTeam[];
    recentScans?: RecentScan[];
    gameState?: GameState;
    gameStateTableMissing?: boolean;
    visibilityColumnsMissing?: boolean;
  }) => {
    setCheckpoints(data.checkpoints || []);
    setTeams(data.teams || []);
    setRecentScans(data.recentScans || []);
    setGameState(data.gameState || { is_frozen: false, is_final_unlocked: false });
    setGameStateTableMissing(Boolean(data.gameStateTableMissing));
    setVisibilityColumnsMissing(Boolean(data.visibilityColumnsMissing));
  };

  const fetchAdminData = useCallback(async (pin: string) => {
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
      setAdminPin(pin);
      applyAdminPayload(data);
    } catch {
      setStatusMsg('❌ Impossible de contacter le serveur.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const savedPin = sessionStorage.getItem('cse_admin_pin');
    if (!savedPin) return;
    queueMicrotask(() => {
      void fetchAdminData(savedPin);
    });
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
    applyAdminPayload(data);
  };

  const fillFormWithCurrentGps = () => {
    if (!navigator.geolocation) {
      setStatusMsg('❌ Géolocalisation indisponible sur cet appareil.');
      return;
    }
    setStatusMsg('📡 Acquisition de ta position GPS actuelle...');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = pos.coords.latitude.toFixed(6);
        const lng = pos.coords.longitude.toFixed(6);
        setForm((prev) => ({ ...prev, lat, lng }));
        setStatusMsg(`✅ Coordonnées GPS remplies (${lat}, ${lng} — ±${Math.round(pos.coords.accuracy)}m)`);
      },
      () => setStatusMsg('❌ Impossible de récupérer ta position GPS.'),
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
    );
  };

  const handleCreateCheckpoint = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminPin) return;
    setCreating(true);
    setStatusMsg(null);

    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-pin': adminPin,
        },
        body: JSON.stringify({
          name: form.name,
          lat: Number(form.lat),
          lng: Number(form.lng),
          points: Number(form.points || 100),
          backup_code: form.backup_code || undefined,
          clue_text: form.clue_text,
          is_public: form.is_public,
          is_final: form.is_final,
          reveals_checkpoint_id: form.reveals_checkpoint_id || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatusMsg(`❌ ${data.error}`);
        return;
      }

      setCheckpoints((prev) => [...prev, data.checkpoint]);
      setForm(EMPTY_FORM);
      setStatusMsg(
        `✅ Balise "${data.checkpoint.name}" enregistrée (${data.checkpoint.is_public ? 'Publique' : 'Privée'}) !`
      );
    } catch {
      setStatusMsg('❌ Erreur réseau lors de la création.');
    } finally {
      setCreating(false);
    }
  };

  const handleUpdateCheckpoint = async (
    checkpointId: string,
    updates: Partial<AdminCheckpoint>,
    successText: string
  ) => {
    if (!adminPin) return;
    try {
      const res = await fetch('/api/admin', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-pin': adminPin,
        },
        body: JSON.stringify({
          action: 'update_checkpoint',
          checkpointId,
          ...updates,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatusMsg(`❌ ${data.error}`);
        return;
      }
      setCheckpoints((prev) =>
        prev.map((item) => (item.id === checkpointId ? data.checkpoint : item))
      );
      setStatusMsg(successText);
    } catch {
      setStatusMsg('❌ Erreur réseau lors de la mise à jour.');
    }
  };

  const handleDeleteCheckpoint = async (cp: AdminCheckpoint) => {
    if (!adminPin) return;
    if (!window.confirm(`Supprimer définitivement la balise "${cp.name}" (${cp.id}) ?`)) return;

    try {
      const res = await fetch(`/api/admin?id=${encodeURIComponent(cp.id)}`, {
        method: 'DELETE',
        headers: { 'x-admin-pin': adminPin },
      });
      const data = await res.json();
      if (!res.ok) {
        setStatusMsg(`❌ ${data.error}`);
        return;
      }
      setCheckpoints((prev) =>
        prev
          .filter((item) => item.id !== cp.id)
          .map((item) =>
            item.reveals_checkpoint_id === cp.id
              ? { ...item, reveals_checkpoint_id: null }
              : item
          )
      );
      setStatusMsg(`🗑️ Balise "${cp.name}" supprimée.`);
    } catch {
      setStatusMsg('❌ Erreur réseau lors de la suppression.');
    }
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

  const handleToggleGameState = async (field: 'is_frozen' | 'is_final_unlocked') => {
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

  const checkpointById = new Map(checkpoints.map((cp) => [cp.id, cp]));
  const qrRevealedTargetName =
    qrTarget?.reveals_checkpoint_id
      ? checkpointById.get(qrTarget.reveals_checkpoint_id)?.name || qrTarget.reveals_checkpoint_id
      : null;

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
              {gameState.is_final_unlocked && (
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
            onClick={() => setActiveTab('checkpoints')}
            className={`py-2.5 rounded-lg text-sm font-semibold transition ${
              activeTab === 'checkpoints'
                ? 'bg-blue-600 text-white shadow'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            📍 Balises & QR Codes
          </button>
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

        {/* Alerte migration SQL visibilité & liaison */}
        {visibilityColumnsMissing && (
          <div className="bg-amber-500/10 border border-amber-500/40 rounded-xl p-4 text-xs text-amber-200 space-y-2">
            <p className="font-semibold">
              ⚠️ Migration requise dans Supabase pour le mode Publique/Privée et la liaison QR Code :
            </p>
            <p>Exécute ces 3 lignes dans Supabase → SQL Editor puis clique sur 🔄 :</p>
            <pre className="bg-slate-950 p-2.5 rounded-lg overflow-x-auto text-[11px] text-slate-300">
{`ALTER TABLE public.checkpoints
  ADD COLUMN IF NOT EXISTS is_public boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS reveals_checkpoint_id text REFERENCES public.checkpoints(id) ON DELETE SET NULL;`}
            </pre>
          </div>
        )}

        {/* Alerte si table game_state absente */}
        {gameStateTableMissing && (
          <div className="bg-amber-500/10 border border-amber-500/40 rounded-xl p-4 text-xs text-amber-200 space-y-2">
            <p className="font-semibold">
              ⚠️ La table <code>game_state</code> n&apos;existe pas encore dans Supabase.
            </p>
            <pre className="bg-slate-950 p-2.5 rounded-lg overflow-x-auto text-[11px] text-slate-300">
{`create table if not exists game_state (
  id int primary key default 1,
  is_frozen boolean default false,
  is_final_unlocked boolean default false,
  updated_at timestamptz default now()
);
insert into game_state (id, is_frozen, is_final_unlocked) values (1, false, false) on conflict do nothing;`}
            </pre>
          </div>
        )}

        {/* ONGLET 1 : BALISES, VISIBILITÉ, LIAISON & QR CODES */}
        {activeTab === 'checkpoints' && (
          <div className="space-y-6">
            {/* Formulaire d'ajout d'une balise */}
            <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-bold text-sm">➕ Enregistrer une nouvelle balise</h2>
                <button
                  type="button"
                  onClick={fillFormWithCurrentGps}
                  className="text-xs bg-slate-800 hover:bg-slate-700 px-3 py-1.5 rounded-lg font-medium text-blue-300"
                >
                  📡 Mon GPS actuel
                </button>
              </div>

              <form onSubmit={handleCreateCheckpoint} className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] uppercase text-slate-400 mb-1">
                      Nom de la balise *
                    </label>
                    <input
                      type="text"
                      required
                      value={form.name}
                      onChange={(e) => setForm({ ...form, name: e.target.value })}
                      placeholder="Ex: Départ Test / Cachette Secrète"
                      className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm focus:border-blue-500 outline-none"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[11px] uppercase text-slate-400 mb-1">
                        Points
                      </label>
                      <input
                        type="number"
                        value={form.points}
                        onChange={(e) => setForm({ ...form, points: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] uppercase text-slate-400 mb-1">
                        Code secours
                      </label>
                      <input
                        type="text"
                        maxLength={6}
                        value={form.backup_code}
                        onChange={(e) =>
                          setForm({ ...form, backup_code: e.target.value.toUpperCase() })
                        }
                        placeholder="Auto"
                        className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm uppercase font-mono outline-none"
                      />
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] uppercase text-slate-400 mb-1">
                      Latitude *
                    </label>
                    <input
                      type="number"
                      step="any"
                      required
                      value={form.lat}
                      onChange={(e) => setForm({ ...form, lat: e.target.value })}
                      placeholder="44.958000"
                      className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm font-mono outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] uppercase text-slate-400 mb-1">
                      Longitude *
                    </label>
                    <input
                      type="number"
                      step="any"
                      required
                      value={form.lng}
                      onChange={(e) => setForm({ ...form, lng: e.target.value })}
                      placeholder="6.803000"
                      className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm font-mono outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] uppercase text-slate-400 mb-1">
                    Indice affiché après scan
                  </label>
                  <input
                    type="text"
                    value={form.clue_text}
                    onChange={(e) => setForm({ ...form, clue_text: e.target.value })}
                    placeholder="Ex: Cherche près de l'entrée nord..."
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm outline-none"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] uppercase text-slate-400 mb-1">
                      Visibilité sur la carte joueur
                    </label>
                    <div className="grid grid-cols-2 gap-1.5 bg-slate-950 p-1 rounded-xl border border-slate-800">
                      <button
                        type="button"
                        onClick={() => setForm({ ...form, is_public: true })}
                        className={`py-1.5 rounded-lg text-xs font-semibold transition ${
                          form.is_public
                            ? 'bg-emerald-600 text-white'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        🌍 Publique
                      </button>
                      <button
                        type="button"
                        onClick={() => setForm({ ...form, is_public: false })}
                        className={`py-1.5 rounded-lg text-xs font-semibold transition ${
                          !form.is_public
                            ? 'bg-purple-600 text-white'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        🔒 Privée
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] uppercase text-slate-400 mb-1">
                      🔗 Scanner son QR/NFC révèle :
                    </label>
                    <select
                      value={form.reveals_checkpoint_id}
                      onChange={(e) =>
                        setForm({ ...form, reveals_checkpoint_id: e.target.value })
                      }
                      className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-200 outline-none"
                    >
                      <option value="">Aucune balise</option>
                      {checkpoints.map((cp) => (
                        <option key={cp.id} value={cp.id}>
                          {cp.is_public ? '🌍' : '🔒'} {cp.name} ({cp.id})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.is_final}
                    onChange={(e) => setForm({ ...form, is_final: e.target.checked })}
                    className="rounded border-slate-700 bg-slate-950"
                  />
                  <span>🔥 Balise finale (Sprint Final / Cachette du Fût)</span>
                </label>

                <button
                  type="submit"
                  disabled={creating}
                  className="w-full py-2.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded-xl text-sm font-bold transition"
                >
                  {creating ? 'Enregistrement...' : 'Enregistrer la balise'}
                </button>
              </form>
            </section>

            {/* Liste des balises existantes */}
            <section className="space-y-3">
              <h2 className="text-xs uppercase tracking-wider text-slate-400 font-semibold">
                Balises configurées ({checkpoints.length})
              </h2>

              {checkpoints.map((cp) => {
                const targetCp = cp.reveals_checkpoint_id
                  ? checkpointById.get(cp.reveals_checkpoint_id)
                  : null;

                return (
                  <div
                    key={cp.id}
                    className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <h3 className="font-bold text-sm">{cp.name}</h3>
                          <span
                            className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full border ${
                              cp.is_public
                                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                                : 'bg-purple-500/15 text-purple-300 border-purple-500/40'
                            }`}
                          >
                            {cp.is_public ? '🌍 Publique' : '🔒 Privée'}
                          </span>
                          {cp.is_final && (
                            <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-orange-500/20 text-orange-300 border border-orange-500/40">
                              Finale
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-400 mt-0.5">
                          ID: <span className="font-mono">{cp.id}</span> • +{cp.points} pts
                          {cp.backup_code ? ` • Secours : ${cp.backup_code}` : ''}
                        </p>
                        {targetCp && (
                          <p className="text-xs text-purple-300 mt-1">
                            🔓 Son QR/NFC révèle : <strong>{targetCp.name}</strong>
                          </p>
                        )}
                      </div>
                      <span className="text-[11px] font-mono text-slate-400 text-right shrink-0">
                        {cp.lat.toFixed(5)},<br />
                        {cp.lng.toFixed(5)}
                      </span>
                    </div>

                    {/* Liaison vers une balise privée */}
                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">
                        🔗 Lier le QR Code / NFC de cette balise pour révéler :
                      </label>
                      <select
                        value={cp.reveals_checkpoint_id || ''}
                        onChange={(e) =>
                          handleUpdateCheckpoint(
                            cp.id,
                            { reveals_checkpoint_id: e.target.value || null },
                            e.target.value
                              ? `🔗 "${cp.name}" révèle maintenant "${checkpointById.get(e.target.value)?.name || e.target.value}".`
                              : `🔗 Liaison supprimée sur "${cp.name}".`
                          )
                        }
                        className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-200 outline-none"
                      >
                        <option value="">Aucune balise révélée</option>
                        {checkpoints
                          .filter((other) => other.id !== cp.id)
                          .map((other) => (
                            <option key={other.id} value={other.id}>
                              {other.is_public ? '🌍' : '🔒'} {other.name} ({other.id})
                            </option>
                          ))}
                      </select>
                    </div>

                    {/* Actions rapides */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      <button
                        type="button"
                        onClick={() => setQrTarget(cp)}
                        className="py-2 px-2.5 bg-indigo-600 hover:bg-indigo-500 rounded-xl text-xs font-semibold transition"
                      >
                        📱 QR / NFC
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          handleUpdateCheckpoint(
                            cp.id,
                            { is_public: !cp.is_public },
                            `✅ "${cp.name}" est maintenant ${!cp.is_public ? 'Publique' : 'Privée'}.`
                          )
                        }
                        className="py-2 px-2.5 bg-slate-800 hover:bg-slate-700 rounded-xl text-xs font-semibold transition"
                      >
                        {cp.is_public ? '🔒 Passer Privée' : '🌍 Passer Publique'}
                      </button>

                      <button
                        type="button"
                        disabled={calibratingId === cp.id}
                        onClick={() => handleCalibrate(cp)}
                        className="py-2 px-2.5 bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/40 text-blue-200 disabled:opacity-50 rounded-xl text-xs font-semibold transition"
                      >
                        {calibratingId === cp.id ? '📡 GPS...' : '📍 Calibrer GPS'}
                      </button>

                      <button
                        type="button"
                        onClick={() => handleDeleteCheckpoint(cp)}
                        className="py-2 px-2.5 bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-red-300 rounded-xl text-xs font-semibold transition"
                      >
                        🗑️ Supprimer
                      </button>
                    </div>
                  </div>
                );
              })}
            </section>
          </div>
        )}

        {/* ONGLET 2 : CLASSEMENT LIVE & CONTROLE */}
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
                      gameState.is_frozen
                        ? 'bg-sky-500 text-slate-950'
                        : 'bg-slate-800 text-slate-400'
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
                onClick={() => handleToggleGameState('is_final_unlocked')}
                className={`p-4 rounded-2xl border text-left transition ${
                  gameState.is_final_unlocked
                    ? 'bg-orange-500/20 border-orange-400 text-orange-100'
                    : 'bg-slate-900 border-slate-800 text-slate-200 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="font-bold text-sm">🔥 Sprint Final (14h30)</span>
                  <span
                    className={`text-xs font-bold px-2 py-0.5 rounded-full ${
                      gameState.is_final_unlocked
                        ? 'bg-orange-500 text-slate-950'
                        : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {gameState.is_final_unlocked ? 'ON' : 'OFF'}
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
                  <p className="p-4 text-sm text-slate-400 text-center">
                    Aucune équipe enregistrée.
                  </p>
                ) : (
                  teams.map((t, index) => (
                    <div key={t.id} className="px-4 py-3 flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <span className="w-6 text-center font-bold text-sm text-slate-400">
                          {index === 0
                            ? '🥇'
                            : index === 1
                              ? '🥈'
                              : index === 2
                                ? '🥉'
                                : `${index + 1}.`}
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
                  <p className="p-4 text-sm text-slate-400 text-center">
                    Aucun scan pour le moment.
                  </p>
                ) : (
                  recentScans.map((scan) => (
                    <div
                      key={scan.id}
                      className="px-4 py-2.5 flex items-center justify-between text-xs"
                    >
                      <div>
                        <span className="font-semibold text-white">
                          {scan.teams?.name || 'Équipe'}
                        </span>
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
      </main>

      <AdminQrModal
        checkpoint={qrTarget}
        revealedTargetName={qrRevealedTargetName}
        onClose={() => setQrTarget(null)}
      />
    </div>
  );
}
