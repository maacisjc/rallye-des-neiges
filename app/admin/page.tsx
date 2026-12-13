'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import AdminQrModal from '@/components/AdminQrModal';
import type { AdminBeacon, AdminClue, AdminGpsAlert, AdminTeam } from '@/lib/types';

export default function AdminPage() {
  const router = useRouter();

  const [authorized, setAuthorized] = useState(false);
  const [loading, setLoading] = useState(true);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const [beacons, setBeacons] = useState<AdminBeacon[]>([]);
  const [clues, setClues] = useState<AdminClue[]>([]);
  const [teams, setTeams] = useState<AdminTeam[]>([]);
  const [gpsAlerts, setGpsAlerts] = useState<AdminGpsAlert[]>([]);

  // Bloc 1 : Création & édition GPS des balises
  const [newBeaconName, setNewBeaconName] = useState('');
  const [newBeaconLat, setNewBeaconLat] = useState('');
  const [newBeaconLng, setNewBeaconLng] = useState('');
  const [creatingBeacon, setCreatingBeacon] = useState(false);
  const [gpsEdits, setGpsEdits] = useState<Record<string, { lat: string; lng: string }>>({});
  const [qrBeacon, setQrBeacon] = useState<AdminBeacon | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Bloc 2 : Création & édition des indices
  const [newClueContent, setNewClueContent] = useState('');
  const [creatingClue, setCreatingClue] = useState(false);
  const [clueEdits, setClueEdits] = useState<Record<string, string>>({});

  // Bloc 3 : Génération des parcours & validation manuelle
  const [generatingRoutes, setGeneratingRoutes] = useState(false);
  const [assigningTeamId, setAssigningTeamId] = useState<string | null>(null);
  const [advancingTeamId, setAdvancingTeamId] = useState<string | null>(null);

  const fetchAdminData = useCallback(async () => {
    try {
      const res = await fetch('/api/admin', { cache: 'no-store' });
      if (res.status === 401) {
        router.replace('/');
        return;
      }
      const data = await res.json();
      if (!res.ok) {
        setStatusMsg(`❌ ${data.error || 'Erreur de chargement'}`);
        return;
      }

      setAuthorized(true);
      const loadedBeacons = (data.beacons || []) as AdminBeacon[];
      const loadedClues = (data.clues || []) as AdminClue[];
      setBeacons(loadedBeacons);
      setClues(loadedClues);
      setTeams((data.teams || []) as AdminTeam[]);
      setGpsAlerts((data.gpsAlerts || []) as AdminGpsAlert[]);

      const nextGps: Record<string, { lat: string; lng: string }> = {};
      for (const b of loadedBeacons) {
        nextGps[b.id] = {
          lat: b.latitude != null ? String(b.latitude) : '',
          lng: b.longitude != null ? String(b.longitude) : '',
        };
      }
      setGpsEdits(nextGps);

      const nextClues: Record<string, string> = {};
      for (const c of loadedClues) {
        nextClues[c.id] = c.content;
      }
      setClueEdits(nextClues);
    } catch {
      setStatusMsg('❌ Impossible de contacter le serveur.');
    } finally {
      setLoading(false);
    }
  }, [router]);

  // Protection serveur de /admin : vérifie le cookie HttpOnly signé via GET /api/admin
  useEffect(() => {
    let active = true;
    (async () => {
      await Promise.resolve();
      if (!active) return;
      await fetchAdminData();
    })();
    return () => {
      active = false;
    };
  }, [fetchAdminData]);

  // --- BLOC 1 : BALISES ---
  const handleCreateBeacon = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBeaconName.trim()) return;
    setCreatingBeacon(true);
    setStatusMsg(null);

    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create_beacon',
          name: newBeaconName.trim(),
          latitude: newBeaconLat.trim() === '' ? null : Number(newBeaconLat),
          longitude: newBeaconLng.trim() === '' ? null : Number(newBeaconLng),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatusMsg(`❌ ${data.error}`);
        return;
      }

      setNewBeaconName('');
      setNewBeaconLat('');
      setNewBeaconLng('');
      setStatusMsg(`✅ Balise "${data.beacon.name}" ajoutée.`);
      await fetchAdminData();
    } finally {
      setCreatingBeacon(false);
    }
  };

  const handleSaveBeaconGps = async (beaconId: string) => {
    const coords = gpsEdits[beaconId] || { lat: '', lng: '' };
    const latitude = coords.lat.trim() === '' ? null : Number(coords.lat);
    const longitude = coords.lng.trim() === '' ? null : Number(coords.lng);

    if ((latitude !== null && Number.isNaN(latitude)) || (longitude !== null && Number.isNaN(longitude))) {
      setStatusMsg('❌ Coordonnées GPS invalides.');
      return;
    }

    const res = await fetch('/api/admin', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'update_beacon',
        id: beaconId,
        latitude,
        longitude,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setStatusMsg(`❌ ${data.error}`);
      return;
    }

    setStatusMsg(`✅ GPS mis à jour pour "${data.beacon.name}".`);
    await fetchAdminData();
  };

  const handleCalibrateBeaconGps = (beacon: AdminBeacon) => {
    if (!navigator.geolocation) {
      setStatusMsg('❌ Géolocalisation indisponible sur cet appareil.');
      return;
    }
    setStatusMsg(`📡 Acquisition GPS pour "${beacon.name}"...`);

    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const latitude = Number(pos.coords.latitude.toFixed(6));
        const longitude = Number(pos.coords.longitude.toFixed(6));
        const res = await fetch('/api/admin', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'update_beacon',
            id: beacon.id,
            latitude,
            longitude,
          }),
        });
        if (res.ok) {
          setStatusMsg(
            `✅ "${beacon.name}" calibrée (${latitude}, ${longitude} — ±${Math.round(pos.coords.accuracy)}m)`
          );
          await fetchAdminData();
        } else {
          setStatusMsg('❌ Erreur lors de la sauvegarde GPS.');
        }
      },
      () => setStatusMsg('❌ Impossible de récupérer le GPS.'),
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
    );
  };

  const handleCopyNfcUrl = async (beacon: AdminBeacon) => {
    const url = `${window.location.origin}/scan?token=${encodeURIComponent(beacon.token)}`;
    await navigator.clipboard.writeText(url);
    setCopiedId(beacon.id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const handleDeleteBeacon = async (beacon: AdminBeacon) => {
    if (!window.confirm(`Supprimer la balise "${beacon.name}" ?`)) return;

    const res = await fetch(`/api/admin?type=beacon&id=${encodeURIComponent(beacon.id)}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      setStatusMsg(`🗑️ Balise "${beacon.name}" supprimée.`);
      await fetchAdminData();
    } else {
      const data = await res.json();
      setStatusMsg(`❌ ${data.error}`);
    }
  };

  // --- BLOC 2 : INDICES ---
  const handleCreateClue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newClueContent.trim()) return;
    setCreatingClue(true);

    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create_clue',
          content: newClueContent.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatusMsg(`❌ ${data.error}`);
        return;
      }
      setNewClueContent('');
      setStatusMsg(`✅ Indice n°${data.clue.step_number} ajouté.`);
      await fetchAdminData();
    } finally {
      setCreatingClue(false);
    }
  };

  const handleSaveClue = async (clueId: string) => {
    const content = (clueEdits[clueId] || '').trim();
    if (!content) return;

    const res = await fetch('/api/admin', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'update_clue',
        id: clueId,
        content,
      }),
    });
    if (res.ok) {
      setStatusMsg('✅ Indice mis à jour.');
      await fetchAdminData();
    }
  };

  const handleReorderClue = async (clueId: string, direction: 'up' | 'down') => {
    const res = await fetch('/api/admin', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'reorder_clue',
        id: clueId,
        direction,
      }),
    });
    if (res.ok) {
      await fetchAdminData();
    }
  };

  const handleDeleteClue = async (clue: AdminClue) => {
    if (!window.confirm(`Supprimer l'Indice n°${clue.step_number} ?`)) return;

    const res = await fetch(`/api/admin?type=clue&id=${encodeURIComponent(clue.id)}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      setStatusMsg(`🗑️ Indice n°${clue.step_number} supprimé.`);
      await fetchAdminData();
    }
  };

  // --- BLOC 3 : ÉQUIPES & GÉNÉRATION DES PARCOURS ---
  const handleGenerateRoutes = async () => {
    const hasExistingRoutes = teams.some(
      (t) => (t.beacon_order && t.beacon_order.length > 0) || t.current_step > 0
    );
    if (
      hasExistingRoutes &&
      !window.confirm(
        'Des parcours existent déjà. Générer de nouveaux parcours va réinitialiser la progression de toutes les équipes à 0. Continuer ?'
      )
    ) {
      return;
    }

    setGeneratingRoutes(true);
    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'generate_routes' }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatusMsg(`❌ ${data.error}`);
        return;
      }
      setStatusMsg(
        `🎲 Parcours uniques générés pour ${data.teamsCount} équipe(s) sur ${data.beaconsCount} balise(s) !`
      );
      await fetchAdminData();
    } finally {
      setGeneratingRoutes(false);
    }
  };

  const handleForceAdvanceStep = async (team: AdminTeam, activeBeaconName?: string) => {
    const total = Array.isArray(team.beacon_order) ? team.beacon_order.length : 0;
    const nextStep = team.current_step + 1;
    const targetLabel = activeBeaconName ? ` (${activeBeaconName})` : '';

    if (
      !window.confirm(
        `Valider manuellement l'étape ${nextStep}/${total}${targetLabel} pour l'équipe "${team.name}" ?`
      )
    ) {
      return;
    }

    setAdvancingTeamId(team.id);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'force_advance_step',
          teamId: team.id,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatusMsg(`❌ ${data.error || 'Impossible de valider cette étape.'}`);
        return;
      }
      setStatusMsg(
        `⏭️ Étape ${data.stepNumber}/${data.totalSteps} (${data.beaconName}) validée pour "${team.name}" !`
      );
      await fetchAdminData();
    } catch {
      setStatusMsg('❌ Erreur réseau lors de la validation manuelle.');
    } finally {
      setAdvancingTeamId(null);
    }
  };

  const handleAssignSingleTeamRoute = async (team: AdminTeam) => {
    setAssigningTeamId(team.id);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'assign_single_team_route',
          teamId: team.id,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatusMsg(`❌ ${data.error || 'Impossible de générer ce parcours.'}`);
        return;
      }
      setStatusMsg(
        `🎲 Parcours unique généré pour "${team.name}" (${data.beaconsCount} balises) sans impacter les autres équipes !`
      );
      await fetchAdminData();
    } catch {
      setStatusMsg('❌ Erreur réseau lors de la génération du parcours.');
    } finally {
      setAssigningTeamId(null);
    }
  };

  const handleAdminLogout = async () => {
    await fetch('/api/admin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'logout' }),
    });
    router.replace('/');
  };

  if (loading || !authorized) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex items-center justify-center">
        Vérification des droits admin...
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-white pb-16">
      <header className="bg-slate-900 border-b border-slate-800 px-4 py-3.5 sticky top-0 z-20">
        <div className="max-w-3xl mx-auto flex items-center justify-between gap-2">
          <div>
            <h1 className="font-bold text-base sm:text-lg">🛠️ Admin — Rallye des Neiges</h1>
            <p className="text-xs text-slate-400">
              {beacons.length} balise(s) • {clues.length} indice(s) • {teams.length} équipe(s)
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void fetchAdminData()}
              className="px-3 py-1.5 text-xs bg-slate-800 hover:bg-slate-700 rounded-lg font-medium"
            >
              🔄 Actualiser
            </button>
            <button
              type="button"
              onClick={handleAdminLogout}
              className="px-3 py-1.5 text-xs text-slate-400 hover:text-white bg-slate-800/60 rounded-lg"
            >
              Quitter
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-3xl mx-auto p-4 space-y-8">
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

        {gpsAlerts.length > 0 && (
          <section className="bg-amber-950/40 border border-amber-500/50 rounded-2xl p-5 space-y-3">
            <div>
              <h2 className="text-base font-bold text-amber-200">
                ⚠️ Alertes GPS à vérifier ({gpsAlerts.length})
              </h2>
              <p className="text-xs text-amber-200/80">
                Scans validés sans bloquer le joueur mais signalés (distance &gt; 200 m + précision
                ou GPS indisponible).
              </p>
            </div>
            <div className="space-y-2">
              {gpsAlerts.map((alert) => (
                <div
                  key={alert.id}
                  className="bg-slate-950/90 border border-amber-500/30 rounded-xl px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-xs"
                >
                  <div>
                    <span className="font-bold text-white">{alert.team_name}</span>{' '}
                    <span className="text-slate-400">
                      • Étape {alert.step_number ?? '?'} ({alert.beacon_name})
                    </span>
                    <p className="text-amber-300 font-semibold mt-0.5">
                      {alert.gps_alert_reason || 'Alerte GPS'}
                    </p>
                  </div>
                  <span className="text-[11px] font-mono text-slate-400 shrink-0">
                    {new Date(alert.scanned_at).toLocaleTimeString('fr-FR', {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* BLOC 1 : GESTION DES BALISES */}
        <section className="bg-slate-900/60 border border-slate-800 rounded-2xl p-5 space-y-5">
          <div>
            <h2 className="text-lg font-bold">1. Gestion des Balises ({beacons.length})</h2>
            <p className="text-xs text-slate-400">
              Crée tes balises avec un simple nom (le GPS est optionnel et modifiable sur le terrain).
              Copie l&apos;URL sur ta puce NFC ou utilise le QR Code de secours.
            </p>
          </div>

          <form
            onSubmit={handleCreateBeacon}
            className="bg-slate-950 border border-slate-800 rounded-xl p-4 space-y-3"
          >
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-1">
                <label className="block text-[11px] uppercase text-slate-400 mb-1">
                  Nom / Numéro *
                </label>
                <input
                  type="text"
                  required
                  value={newBeaconName}
                  onChange={(e) => setNewBeaconName(e.target.value)}
                  placeholder="Ex: Balise Sapin"
                  className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-800 text-sm focus:border-blue-500 outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] uppercase text-slate-400 mb-1">
                  Latitude (optionnel)
                </label>
                <input
                  type="number"
                  step="any"
                  value={newBeaconLat}
                  onChange={(e) => setNewBeaconLat(e.target.value)}
                  placeholder="44.9580"
                  className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-800 text-sm font-mono outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] uppercase text-slate-400 mb-1">
                  Longitude (optionnel)
                </label>
                <input
                  type="number"
                  step="any"
                  value={newBeaconLng}
                  onChange={(e) => setNewBeaconLng(e.target.value)}
                  placeholder="6.8030"
                  className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-800 text-sm font-mono outline-none"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={creatingBeacon}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded-xl text-xs font-bold transition"
            >
              {creatingBeacon ? 'Ajout...' : '➕ Ajouter la balise'}
            </button>
          </form>

          <div className="space-y-3">
            {beacons.length === 0 ? (
              <p className="text-sm text-slate-400 text-center py-4">
                Aucune balise créée pour le moment.
              </p>
            ) : (
              beacons.map((b) => {
                const edit = gpsEdits[b.id] || { lat: '', lng: '' };
                const hasCoords = b.latitude != null && b.longitude != null;

                return (
                  <div
                    key={b.id}
                    className="bg-slate-950 border border-slate-800 rounded-xl p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-sm text-white">{b.name}</span>
                        <span
                          className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full border ${
                            hasCoords
                              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                              : 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                          }`}
                        >
                          {hasCoords ? 'GPS OK' : 'GPS en attente'}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleCopyNfcUrl(b)}
                          className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 rounded-lg text-xs font-semibold"
                        >
                          {copiedId === b.id ? '✅ Copié !' : '📋 Copier URL NFC'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setQrBeacon(b)}
                          className="px-2.5 py-1.5 bg-indigo-600 hover:bg-indigo-500 rounded-lg text-xs font-semibold"
                        >
                          📱 QR Code
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteBeacon(b)}
                          className="px-2.5 py-1.5 bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-red-300 rounded-lg text-xs font-semibold"
                        >
                          🗑️
                        </button>
                      </div>
                    </div>

                    <p className="text-[11px] font-mono text-slate-400 break-all bg-slate-900/70 px-2.5 py-1.5 rounded-lg">
                      /scan?token={b.token}
                    </p>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 items-center">
                      <input
                        type="number"
                        step="any"
                        value={edit.lat}
                        onChange={(e) =>
                          setGpsEdits((prev) => ({
                            ...prev,
                            [b.id]: { ...edit, lat: e.target.value },
                          }))
                        }
                        placeholder="Latitude"
                        className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-xs font-mono outline-none"
                      />
                      <input
                        type="number"
                        step="any"
                        value={edit.lng}
                        onChange={(e) =>
                          setGpsEdits((prev) => ({
                            ...prev,
                            [b.id]: { ...edit, lng: e.target.value },
                          }))
                        }
                        placeholder="Longitude"
                        className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-xs font-mono outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => handleSaveBeaconGps(b.id)}
                        className="py-1.5 px-2.5 bg-slate-800 hover:bg-slate-700 rounded-lg text-xs font-semibold"
                      >
                        💾 Enregistrer GPS
                      </button>
                      <button
                        type="button"
                        onClick={() => handleCalibrateBeaconGps(b)}
                        className="py-1.5 px-2.5 bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/40 text-blue-200 rounded-lg text-xs font-semibold"
                      >
                        📍 Calibrer ici
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* BLOC 2 : GESTION DES INDICES INDÉPENDANTS */}
        <section className="bg-slate-900/60 border border-slate-800 rounded-2xl p-5 space-y-4">
          <div>
            <h2 className="text-lg font-bold">2. Gestion des Indices ({clues.length})</h2>
            <p className="text-xs text-slate-400">
              Ordre global indépendant des balises : l&apos;Indice 1 est débloqué à la 1ère balise
              scannée par chaque équipe, l&apos;Indice 2 à la 2ème, etc.
            </p>
            {beacons.length > clues.length && (
              <p className="text-xs text-amber-300 mt-1">
                ⚠️ Tu as {beacons.length} balise(s) mais seulement {clues.length} indice(s). Ajoute{' '}
                {beacons.length - clues.length} indice(s) pour couvrir toutes les étapes.
              </p>
            )}
          </div>

          <form onSubmit={handleCreateClue} className="flex gap-2">
            <input
              type="text"
              required
              value={newClueContent}
              onChange={(e) => setNewClueContent(e.target.value)}
              placeholder={`Texte de l'Indice n°${clues.length + 1}...`}
              className="flex-1 px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm focus:border-blue-500 outline-none"
            />
            <button
              type="submit"
              disabled={creatingClue}
              className="px-4 py-2 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 rounded-xl text-xs font-bold transition"
            >
              {creatingClue ? '...' : '➕ Ajouter'}
            </button>
          </form>

          <div className="space-y-2.5">
            {clues.length === 0 ? (
              <p className="text-sm text-slate-400 text-center py-4">
                Aucun indice configuré pour le moment.
              </p>
            ) : (
              clues.map((c, idx) => (
                <div
                  key={c.id}
                  className="bg-slate-950 border border-slate-800 rounded-xl p-3 flex flex-col sm:flex-row sm:items-center gap-2"
                >
                  <span className="text-xs font-bold text-amber-400 w-20 shrink-0">
                    Indice {c.step_number}
                  </span>
                  <input
                    type="text"
                    value={clueEdits[c.id] ?? c.content}
                    onChange={(e) =>
                      setClueEdits((prev) => ({ ...prev, [c.id]: e.target.value }))
                    }
                    className="flex-1 px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-sm outline-none"
                  />
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => handleReorderClue(c.id, 'up')}
                      className="px-2 py-1.5 bg-slate-800 hover:bg-slate-700 disabled:opacity-30 rounded-lg text-xs"
                      title="Monter"
                    >
                      ⬆️
                    </button>
                    <button
                      type="button"
                      disabled={idx === clues.length - 1}
                      onClick={() => handleReorderClue(c.id, 'down')}
                      className="px-2 py-1.5 bg-slate-800 hover:bg-slate-700 disabled:opacity-30 rounded-lg text-xs"
                      title="Descendre"
                    >
                      ⬇️
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSaveClue(c.id)}
                      className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 rounded-lg text-xs font-semibold"
                    >
                      💾
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteClue(c)}
                      className="px-2.5 py-1.5 bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-red-300 rounded-lg text-xs"
                    >
                      🗑️
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>

        {/* BLOC 3 : GESTION DES ÉQUIPES & GÉNÉRATION DES PARCOURS */}
        <section className="bg-slate-900/60 border border-slate-800 rounded-2xl p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-bold">
                3. Équipes & Génération des parcours ({teams.length})
              </h2>
              <p className="text-xs text-slate-400">
                Répartit équitablement la 1ère balise de départ puis génère un ordre aléatoire
                unique pour chaque équipe (progression remise à 0).
              </p>
            </div>
            <button
              type="button"
              disabled={generatingRoutes || beacons.length === 0 || teams.length === 0}
              onClick={handleGenerateRoutes}
              className="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 rounded-xl text-xs sm:text-sm font-bold transition shrink-0"
            >
              {generatingRoutes
                ? 'Génération...'
                : '🎲 Générer liste unique pour chaque équipe'}
            </button>
          </div>

          <div className="bg-slate-950 border border-slate-800 rounded-xl divide-y divide-slate-800">
            {teams.length === 0 ? (
              <p className="p-4 text-sm text-slate-400 text-center">
                Aucune équipe inscrite pour le moment. Les joueurs peuvent créer leur équipe depuis
                la page d&apos;accueil.
              </p>
            ) : (
              teams.map((t) => {
                const total = Array.isArray(t.beacon_order) ? t.beacon_order.length : 0;
                const isDone = total > 0 && t.current_step >= total;
                const activeBeaconId =
                  total > 0 && !isDone ? t.beacon_order[t.current_step] : null;
                const activeBeaconName = activeBeaconId
                  ? beacons.find((b) => b.id === activeBeaconId)?.name
                  : undefined;
                const teamAlerts = gpsAlerts.filter((a) => a.team_id === t.id);

                return (
                  <div
                    key={t.id}
                    className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-sm"
                  >
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold text-white">{t.name}</span>
                        {teamAlerts.length > 0 && (
                          <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-500/40 text-amber-300">
                            ⚠️ {teamAlerts.length} alerte{teamAlerts.length > 1 ? 's' : ''} GPS
                          </span>
                        )}
                      </div>
                      {activeBeaconName && (
                        <p className="text-xs text-slate-400">
                          Cible actuelle : <span className="text-orange-300">{activeBeaconName}</span>
                        </p>
                      )}
                      {teamAlerts.length > 0 && (
                        <p className="text-xs text-amber-300/90 mt-0.5">
                          Dernière alerte : Étape {teamAlerts[0].step_number ?? '?'} —{' '}
                          {teamAlerts[0].gps_alert_reason}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`text-xs font-bold px-2.5 py-1 rounded-lg border ${
                          total === 0
                            ? 'bg-slate-900 border-slate-700 text-slate-400'
                            : isDone
                              ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                              : 'bg-blue-500/15 border-blue-500/40 text-blue-300'
                        }`}
                      >
                        {total === 0 ? 'Parcours non généré' : `${t.current_step} / ${total} balises`}
                      </span>

                      {total === 0 && (
                        <button
                          type="button"
                          disabled={beacons.length === 0 || assigningTeamId === t.id}
                          onClick={() => void handleAssignSingleTeamRoute(t)}
                          className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white rounded-lg text-xs font-bold transition"
                        >
                          {assigningTeamId === t.id
                            ? 'Génération...'
                            : '🎲 Générer son parcours'}
                        </button>
                      )}

                      {total > 0 && t.current_step < total && (
                        <button
                          type="button"
                          disabled={advancingTeamId === t.id}
                          onClick={() => void handleForceAdvanceStep(t, activeBeaconName)}
                          className="px-3 py-1.5 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white rounded-lg text-xs font-bold transition"
                        >
                          {advancingTeamId === t.id ? 'Validation...' : "⏭️ Valider l'étape"}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      </main>

      <AdminQrModal beacon={qrBeacon} onClose={() => setQrBeacon(null)} />
    </div>
  );
}
