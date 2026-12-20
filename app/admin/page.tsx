'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import AdminQrModal from '@/components/AdminQrModal';
import AdminQrPrintSheet from '@/components/AdminQrPrintSheet';
import { formatDistance } from '@/lib/distance';
import { formatTimeShortFR, getBeaconZoneStatus } from '@/lib/san-sicario';
import type {
  AdminBeacon,
  AdminClue,
  AdminGpsAlert,
  AdminTeam,
  GameState,
  GameStatus,
} from '@/lib/types';

const AUTO_REFRESH_INTERVAL_MS = 18000;

const GAME_STATUS_OPTIONS: Array<{
  value: GameStatus;
  label: string;
  activeClass: string;
}> = [
  {
    value: 'waiting',
    label: 'En attente',
    activeClass: 'bg-amber-600 text-white border-amber-400',
  },
  {
    value: 'running',
    label: 'En cours',
    activeClass: 'bg-emerald-600 text-white border-emerald-400',
  },
  {
    value: 'finished',
    label: 'Terminé',
    activeClass: 'bg-slate-600 text-white border-slate-400',
  },
];

export default function AdminPage() {
  const router = useRouter();

  const [authorized, setAuthorized] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const [beacons, setBeacons] = useState<AdminBeacon[]>([]);
  const [clues, setClues] = useState<AdminClue[]>([]);
  const [teams, setTeams] = useState<AdminTeam[]>([]);
  const [gpsAlerts, setGpsAlerts] = useState<AdminGpsAlert[]>([]);
  const [gameState, setGameState] = useState<GameState>({
    status: 'running',
    updated_at: null,
  });

  // Bloc 1 : Création, accordéon, impression A4 & édition GPS des balises
  const [newBeaconName, setNewBeaconName] = useState('');
  const [newBeaconLat, setNewBeaconLat] = useState('');
  const [newBeaconLng, setNewBeaconLng] = useState('');
  const [creatingBeacon, setCreatingBeacon] = useState(false);
  const [gpsEdits, setGpsEdits] = useState<Record<string, { lat: string; lng: string }>>({});
  const [expandedBeaconIds, setExpandedBeaconIds] = useState<Record<string, boolean>>({});
  const [qrBeacon, setQrBeacon] = useState<AdminBeacon | null>(null);
  const [showPrintSheet, setShowPrintSheet] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Bloc 2 : Création & édition des indices
  const [newClueContent, setNewClueContent] = useState('');
  const [creatingClue, setCreatingClue] = useState(false);
  const [clueEdits, setClueEdits] = useState<Record<string, string>>({});

  // Bloc 3 : Génération des parcours, contrôle d'état & actions équipes
  const [generatingRoutes, setGeneratingRoutes] = useState(false);
  const [assigningTeamId, setAssigningTeamId] = useState<string | null>(null);
  const [advancingTeamId, setAdvancingTeamId] = useState<string | null>(null);
  const [resettingTeamId, setResettingTeamId] = useState<string | null>(null);
  const [deletingTeamId, setDeletingTeamId] = useState<string | null>(null);
  const [updatingGameStatus, setUpdatingGameStatus] = useState(false);
  const [resettingGame, setResettingGame] = useState(false);

  // Préserver les champs en cours d'édition pendant l'auto-refresh
  const dirtyGpsIdsRef = useRef<Set<string>>(new Set());
  const dirtyClueIdsRef = useRef<Set<string>>(new Set());
  const initializedAccordionRef = useRef(false);

  const fetchAdminData = useCallback(
    async (options?: { silent?: boolean }) => {
      const silent = options?.silent ?? false;
      if (!silent) setRefreshing(true);

      try {
        const res = await fetch('/api/admin', { cache: 'no-store' });
        if (res.status === 401) {
          router.replace('/');
          return;
        }
        const data = await res.json();
        if (!res.ok) {
          if (!silent) setStatusMsg(`❌ ${data.error || 'Erreur de chargement'}`);
          return;
        }

        setAuthorized(true);
        const loadedBeacons = (data.beacons || []) as AdminBeacon[];
        const loadedClues = (data.clues || []) as AdminClue[];
        setBeacons(loadedBeacons);
        setClues(loadedClues);
        setTeams((data.teams || []) as AdminTeam[]);
        setGpsAlerts((data.gpsAlerts || []) as AdminGpsAlert[]);
        if (data.gameState) {
          setGameState(data.gameState as GameState);
        }
        setLastUpdatedAt(new Date().toISOString());

        // Par défaut : replié s'il y a 5+ balises pour éviter le scroll excessif sur téléphone
        if (!initializedAccordionRef.current && loadedBeacons.length > 0) {
          const initialExpanded: Record<string, boolean> = {};
          const shouldExpandByDefault = loadedBeacons.length < 5;
          for (const b of loadedBeacons) {
            initialExpanded[b.id] = shouldExpandByDefault;
          }
          setExpandedBeaconIds(initialExpanded);
          initializedAccordionRef.current = true;
        }

        setGpsEdits((prev) => {
          const next: Record<string, { lat: string; lng: string }> = {};
          for (const b of loadedBeacons) {
            if (dirtyGpsIdsRef.current.has(b.id) && prev[b.id]) {
              next[b.id] = prev[b.id];
            } else {
              next[b.id] = {
                lat: b.latitude != null ? String(b.latitude) : '',
                lng: b.longitude != null ? String(b.longitude) : '',
              };
            }
          }
          return next;
        });

        setClueEdits((prev) => {
          const next: Record<string, string> = {};
          for (const c of loadedClues) {
            if (dirtyClueIdsRef.current.has(c.id) && prev[c.id] !== undefined) {
              next[c.id] = prev[c.id];
            } else {
              next[c.id] = c.content;
            }
          }
          return next;
        });
      } catch {
        if (!silent) setStatusMsg('❌ Impossible de contacter le serveur.');
      } finally {
        setLoading(false);
        if (!silent) setRefreshing(false);
      }
    },
    [router]
  );

  // Chargement initial + protection serveur via cookie HttpOnly signé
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

  // Auto-refresh léger (18s) quand l'onglet est visible et aucun modal/print ouvert
  useEffect(() => {
    if (!authorized || !autoRefresh || showPrintSheet || qrBeacon) return;
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void fetchAdminData({ silent: true });
    }, AUTO_REFRESH_INTERVAL_MS);

    return () => clearInterval(interval);
  }, [authorized, autoRefresh, showPrintSheet, qrBeacon, fetchAdminData]);

  // --- CONTRÔLE GLOBAL DE LA PARTIE ---
  const handleSetGameStatus = async (nextStatus: GameStatus) => {
    if (nextStatus === gameState.status) return;
    setUpdatingGameStatus(true);
    setStatusMsg(null);

    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'set_game_status', status: nextStatus }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatusMsg(`❌ ${data.error || "Impossible de modifier l'état."}`);
        return;
      }
      if (data.gameState) {
        setGameState(data.gameState as GameState);
      }
      const label = GAME_STATUS_OPTIONS.find((o) => o.value === nextStatus)?.label ?? nextStatus;
      setStatusMsg(`🎛️ État de la partie défini sur : ${label}.`);
    } catch {
      setStatusMsg('❌ Erreur réseau lors du changement d’état.');
    } finally {
      setUpdatingGameStatus(false);
    }
  };

  const handleResetGame = async () => {
    if (
      !window.confirm(
        'Réinitialiser toute la partie ? Tous les scans seront supprimés et la progression de TOUTES les équipes reviendra à 0 (les équipes, balises, indices et parcours sont conservés).'
      )
    ) {
      return;
    }

    setResettingGame(true);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reset_game' }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatusMsg(`❌ ${data.error || 'Réinitialisation globale impossible.'}`);
        return;
      }
      setStatusMsg(
        `♻️ Partie réinitialisée : ${data.resetTeams} équipe(s) remise(s) à 0, ${data.deletedScans} scan(s) supprimé(s).`
      );
      await fetchAdminData();
    } catch {
      setStatusMsg('❌ Erreur réseau lors de la réinitialisation globale.');
    } finally {
      setResettingGame(false);
    }
  };

  // --- BLOC 1 : BALISES ---
  const toggleBeaconExpanded = (beaconId: string) => {
    setExpandedBeaconIds((prev) => ({
      ...prev,
      [beaconId]: !prev[beaconId],
    }));
  };

  const allBeaconsExpanded =
    beacons.length > 0 && beacons.every((b) => Boolean(expandedBeaconIds[b.id]));

  const toggleAllBeacons = () => {
    const nextValue = !allBeaconsExpanded;
    const nextState: Record<string, boolean> = {};
    for (const b of beacons) {
      nextState[b.id] = nextValue;
    }
    setExpandedBeaconIds(nextState);
  };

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
      setExpandedBeaconIds((prev) => ({ ...prev, [data.beacon.id]: true }));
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

    dirtyGpsIdsRef.current.delete(beaconId);
    const zone = getBeaconZoneStatus(latitude, longitude);
    if (zone.hasCoords && !zone.inZone && zone.distanceMeters != null) {
      setStatusMsg(
        `✅ GPS enregistré pour "${data.beacon.name}" (⚠️ hors zone San Sicario : ${formatDistance(zone.distanceMeters)}).`
      );
    } else {
      setStatusMsg(`✅ GPS mis à jour pour "${data.beacon.name}".`);
    }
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
          dirtyGpsIdsRef.current.delete(beacon.id);
          const zone = getBeaconZoneStatus(latitude, longitude);
          const zoneNote =
            zone.hasCoords && !zone.inZone && zone.distanceMeters != null
              ? ` • ⚠️ Hors zone (${formatDistance(zone.distanceMeters)})`
              : '';
          setStatusMsg(
            `✅ "${beacon.name}" calibrée (${latitude}, ${longitude} — ±${Math.round(pos.coords.accuracy)}m)${zoneNote}`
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
      dirtyGpsIdsRef.current.delete(beacon.id);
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
      dirtyClueIdsRef.current.delete(clueId);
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
      dirtyClueIdsRef.current.delete(clue.id);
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

  const handleResetTeam = async (team: AdminTeam) => {
    if (
      !window.confirm(
        `Réinitialiser la progression de "${team.name}" à 0 et supprimer ses scans ? Les autres équipes ne seront pas touchées.`
      )
    ) {
      return;
    }

    setResettingTeamId(team.id);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'reset_team',
          teamId: team.id,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatusMsg(`❌ ${data.error || "Impossible de réinitialiser l'équipe."}`);
        return;
      }
      setStatusMsg(
        `↺ "${team.name}" remise à 0 (${data.deletedScans ?? 0} scan(s) supprimé(s)).`
      );
      await fetchAdminData();
    } catch {
      setStatusMsg('❌ Erreur réseau lors de la réinitialisation.');
    } finally {
      setResettingTeamId(null);
    }
  };

  const handleDeleteTeam = async (team: AdminTeam) => {
    if (
      !window.confirm(
        `Supprimer définitivement l'équipe "${team.name}" ainsi que tout son historique de scans ?`
      )
    ) {
      return;
    }

    setDeletingTeamId(team.id);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/admin?type=team&id=${encodeURIComponent(team.id)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) {
        setStatusMsg(`❌ ${data.error || "Impossible de supprimer l'équipe."}`);
        return;
      }
      setStatusMsg(`🗑️ Équipe "${team.name}" supprimée.`);
      await fetchAdminData();
    } catch {
      setStatusMsg('❌ Erreur réseau lors de la suppression.');
    } finally {
      setDeletingTeamId(null);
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

  const outOfZoneCount = beacons.filter((b) => {
    const z = getBeaconZoneStatus(b.latitude, b.longitude);
    return z.hasCoords && !z.inZone;
  }).length;

  return (
    <div className="min-h-screen bg-slate-950 text-white pb-16 print:min-h-0 print:bg-white print:pb-0">
      <header
        className={`sticky top-0 z-50 w-full bg-slate-900/95 backdrop-blur border-b border-slate-800 px-4 pb-3 pt-[max(0.875rem,env(safe-area-inset-top))] ${
          showPrintSheet ? 'print:hidden' : ''
        }`}
      >
        <div className="max-w-3xl mx-auto flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h1 className="font-bold text-base sm:text-lg truncate">
              🛠️ Admin — Rallye des Neiges
            </h1>
            <p className="text-[11px] sm:text-xs text-slate-400">
              {beacons.length} balise(s) • {clues.length} indice(s) • {teams.length} équipe(s)
              {lastUpdatedAt && (
                <span className="hidden sm:inline">
                  {' '}
                  • Màj {new Date(lastUpdatedAt).toLocaleTimeString('fr-FR')}
                </span>
              )}
            </p>
          </div>
          <div className="flex items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={() => setAutoRefresh((v) => !v)}
              title={
                autoRefresh
                  ? 'Auto-rafraîchissement actif (18s) — cliquer pour mettre en pause'
                  : 'Auto-rafraîchissement en pause — cliquer pour reprendre'
              }
              className={`px-2.5 py-1.5 text-[11px] rounded-lg font-semibold border transition ${
                autoRefresh
                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                  : 'bg-slate-800 text-slate-400 border-slate-700'
              }`}
            >
              {autoRefresh ? '● Live 18s' : '❚❚ Pause'}
            </button>
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void fetchAdminData()}
              className="px-3 py-1.5 text-xs bg-slate-800 hover:bg-slate-700 disabled:opacity-60 rounded-lg font-medium"
            >
              {refreshing ? '⟳ ...' : '🔄 Rafraîchir'}
            </button>
            <button
              type="button"
              onClick={handleAdminLogout}
              className="px-2.5 py-1.5 text-xs text-slate-400 hover:text-white bg-slate-800/60 rounded-lg"
            >
              Quitter
            </button>
          </div>
        </div>
      </header>

      <main
        className={`max-w-3xl mx-auto p-4 space-y-6 ${showPrintSheet ? 'print:hidden' : ''}`}
      >
        {statusMsg && (
          <div className="bg-slate-900 border border-slate-700 rounded-xl px-4 py-3 text-sm text-slate-200 flex justify-between items-center gap-3">
            <span>{statusMsg}</span>
            <button
              type="button"
              onClick={() => setStatusMsg(null)}
              className="text-slate-500 hover:text-white text-xs shrink-0"
            >
              ✕
            </button>
          </div>
        )}

        {/* CONTRÔLE GLOBAL DE LA PARTIE */}
        <section className="bg-slate-900/60 border border-slate-800 rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-2">
            <h2 className="text-sm font-bold text-slate-200">🎛️ Contrôle de la partie</h2>
            <div className="inline-flex flex-wrap gap-1.5">
              {GAME_STATUS_OPTIONS.map((opt) => {
                const isActive = gameState.status === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={updatingGameStatus}
                    onClick={() => void handleSetGameStatus(opt.value)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition disabled:opacity-60 ${
                      isActive
                        ? opt.activeClass
                        : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white hover:border-slate-600'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <button
            type="button"
            disabled={resettingGame || teams.length === 0}
            onClick={() => void handleResetGame()}
            className="px-3.5 py-2 bg-red-500/15 hover:bg-red-500/25 disabled:opacity-40 border border-red-500/40 text-red-200 rounded-xl text-xs font-bold transition shrink-0"
          >
            {resettingGame ? 'Réinitialisation...' : '♻️ Réinitialiser la partie'}
          </button>
        </section>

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
        <section className="bg-slate-900/60 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-bold">1. Gestion des Balises ({beacons.length})</h2>
              <p className="text-xs text-slate-400">
                Crée tes balises avec un simple nom (le GPS est optionnel et modifiable sur le terrain).
              </p>
              {outOfZoneCount > 0 && (
                <p className="text-xs text-orange-300 mt-1">
                  ⚠️ {outOfZoneCount} balise(s) ont des coordonnées hors de la zone de San Sicario (rayon 15 km).
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {beacons.length > 0 && (
                <button
                  type="button"
                  onClick={toggleAllBeacons}
                  className="px-3 py-2 bg-slate-800 hover:bg-slate-700 rounded-xl text-xs font-semibold"
                >
                  {allBeaconsExpanded ? '▲ Tout replier' : '▼ Tout déplier'}
                </button>
              )}
              <button
                type="button"
                disabled={beacons.length === 0}
                onClick={() => setShowPrintSheet(true)}
                className="px-3.5 py-2 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 rounded-xl text-xs font-bold transition"
              >
                🖨️ Imprimer tous les QR codes (A4)
              </button>
            </div>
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

          <div className="space-y-2.5">
            {beacons.length === 0 ? (
              <p className="text-sm text-slate-400 text-center py-4">
                Aucune balise créée pour le moment.
              </p>
            ) : (
              beacons.map((b) => {
                const edit = gpsEdits[b.id] || { lat: '', lng: '' };
                const zone = getBeaconZoneStatus(b.latitude, b.longitude);
                const isExpanded = Boolean(expandedBeaconIds[b.id]);

                return (
                  <div
                    key={b.id}
                    className={`bg-slate-950 border rounded-xl overflow-hidden transition ${
                      zone.hasCoords && !zone.inZone
                        ? 'border-orange-500/45'
                        : 'border-slate-800'
                    }`}
                  >
                    <div className="p-3.5 flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => toggleBeaconExpanded(b.id)}
                        className="flex flex-wrap items-center gap-2 text-left min-w-0 flex-1"
                        aria-expanded={isExpanded}
                      >
                        <span className="text-xs text-slate-500 w-4 shrink-0">
                          {isExpanded ? '▼' : '▶'}
                        </span>
                        <span className="font-bold text-sm text-white truncate">{b.name}</span>
                        {!zone.hasCoords ? (
                          <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full border bg-amber-500/15 text-amber-300 border-amber-500/40">
                            GPS en attente
                          </span>
                        ) : zone.inZone ? (
                          <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full border bg-emerald-500/15 text-emerald-300 border-emerald-500/40">
                            GPS OK
                          </span>
                        ) : (
                          <span
                            title="Coordonnées situées à plus de 15 km de San Sicario (44.958, 6.803). Coordonnées de test autorisées."
                            className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full border bg-orange-500/20 text-orange-300 border-orange-500/50"
                          >
                            ⚠️ Hors zone ({zone.distanceMeters != null ? formatDistance(zone.distanceMeters) : '—'})
                          </span>
                        )}
                      </button>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => setQrBeacon(b)}
                          className="px-2.5 py-1.5 bg-indigo-600 hover:bg-indigo-500 rounded-lg text-xs font-semibold"
                        >
                          📱 QR
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleBeaconExpanded(b.id)}
                          className="px-2 py-1.5 bg-slate-800 hover:bg-slate-700 rounded-lg text-xs text-slate-300"
                        >
                          {isExpanded ? 'Replier' : 'Détails'}
                        </button>
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="px-3.5 pb-3.5 pt-2 border-t border-slate-800/80 space-y-3">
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
                            onClick={() => handleDeleteBeacon(b)}
                            className="px-2.5 py-1.5 bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-red-300 rounded-lg text-xs font-semibold"
                          >
                            🗑️ Supprimer la balise
                          </button>
                        </div>

                        <p className="text-[11px] font-mono text-slate-400 break-all bg-slate-900/70 px-2.5 py-1.5 rounded-lg">
                          /scan?token={b.token}
                        </p>

                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 items-center">
                          <input
                            type="number"
                            step="any"
                            value={edit.lat}
                            onChange={(e) => {
                              dirtyGpsIdsRef.current.add(b.id);
                              setGpsEdits((prev) => ({
                                ...prev,
                                [b.id]: { ...edit, lat: e.target.value },
                              }));
                            }}
                            placeholder="Latitude"
                            className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-xs font-mono outline-none"
                          />
                          <input
                            type="number"
                            step="any"
                            value={edit.lng}
                            onChange={(e) => {
                              dirtyGpsIdsRef.current.add(b.id);
                              setGpsEdits((prev) => ({
                                ...prev,
                                [b.id]: { ...edit, lng: e.target.value },
                              }));
                            }}
                            placeholder="Longitude"
                            className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-xs font-mono outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => void handleSaveBeaconGps(b.id)}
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
                    )}
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* BLOC 2 : GESTION DES INDICES INDÉPENDANTS */}
        <section className="bg-slate-900/60 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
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
                    onChange={(e) => {
                      dirtyClueIdsRef.current.add(c.id);
                      setClueEdits((prev) => ({ ...prev, [c.id]: e.target.value }));
                    }}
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

        {/* BLOC 3 : GESTION DES ÉQUIPES & CLASSEMENT EN DIRECT */}
        <section className="bg-slate-900/60 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-bold">
                3. Équipes & Classement en direct ({teams.length})
              </h2>
              <p className="text-xs text-slate-400">
                Trié par avancement (puis validation la plus rapide en cas d&apos;égalité). Clique
                sur une équipe pour ouvrir sa fiche complète.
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
              teams.map((t, idx) => {
                const total = Array.isArray(t.beacon_order) ? t.beacon_order.length : 0;
                const isDone = total > 0 && t.current_step >= total;
                const activeBeaconId =
                  total > 0 && !isDone ? t.beacon_order[t.current_step] : null;
                const activeBeaconName = activeBeaconId
                  ? beacons.find((b) => b.id === activeBeaconId)?.name
                  : undefined;
                const teamAlerts = gpsAlerts.filter((a) => a.team_id === t.id);

                const rankClass =
                  t.current_step > 0 && idx === 0
                    ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                    : t.current_step > 0 && idx === 1
                      ? 'bg-slate-400/20 text-slate-200 border-slate-400/40'
                      : t.current_step > 0 && idx === 2
                        ? 'bg-orange-500/20 text-orange-300 border-orange-500/40'
                        : 'bg-slate-900 text-slate-400 border-slate-700';

                return (
                  <div
                    key={t.id}
                    className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm"
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <span
                        className={`text-[11px] font-bold px-2 py-0.5 rounded-md border shrink-0 mt-0.5 ${rankClass}`}
                      >
                        #{idx + 1}
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <Link
                            href={`/admin/teams/${t.id}`}
                            className="font-semibold text-white hover:text-blue-300 underline-offset-2 hover:underline transition inline-flex items-center gap-1"
                          >
                            <span className="truncate">{t.name}</span>
                            <span className="text-xs text-slate-500">›</span>
                          </Link>
                          {teamAlerts.length > 0 && (
                            <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-500/40 text-amber-300">
                              ⚠️ {teamAlerts.length} alerte{teamAlerts.length > 1 ? 's' : ''} GPS
                            </span>
                          )}
                        </div>
                        {activeBeaconName && (
                          <p className="text-xs text-slate-400">
                            Cible actuelle :{' '}
                            <span className="text-orange-300 font-medium">{activeBeaconName}</span>
                          </p>
                        )}
                        <p className="text-[11px] text-slate-500">
                          {t.last_scan_at ? (
                            <>
                              Dernier scan :{' '}
                              <span className="text-slate-300">
                                {t.last_beacon_name || 'Balise'}
                              </span>{' '}
                              à {formatTimeShortFR(t.last_scan_at)}
                              {t.last_beacon_validated_by_admin && (
                                <span className="ml-1 text-amber-400">(admin)</span>
                              )}
                            </>
                          ) : (
                            'Aucun scan'
                          )}
                        </p>
                        {teamAlerts.length > 0 && (
                          <p className="text-xs text-amber-300/90 mt-0.5">
                            Dernière alerte : Étape {teamAlerts[0].step_number ?? '?'} —{' '}
                            {teamAlerts[0].gps_alert_reason}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 shrink-0">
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
                          className="px-2.5 py-1.5 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white rounded-lg text-xs font-bold transition"
                        >
                          {advancingTeamId === t.id ? '...' : "⏭️ Valider l'étape"}
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={resettingTeamId === t.id}
                        onClick={() => void handleResetTeam(t)}
                        title="Réinitialiser la progression de cette équipe"
                        className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 rounded-lg text-xs font-semibold transition"
                      >
                        {resettingTeamId === t.id ? '...' : '↺ Reset'}
                      </button>

                      <button
                        type="button"
                        disabled={deletingTeamId === t.id}
                        onClick={() => void handleDeleteTeam(t)}
                        title="Supprimer cette équipe"
                        className="px-2.5 py-1.5 bg-red-500/15 hover:bg-red-500/25 disabled:opacity-50 border border-red-500/30 text-red-300 rounded-lg text-xs font-semibold transition"
                      >
                        {deletingTeamId === t.id ? '...' : '🗑️'}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      </main>

      <AdminQrModal beacon={qrBeacon} onClose={() => setQrBeacon(null)} />
      <AdminQrPrintSheet
        open={showPrintSheet}
        beacons={beacons}
        onClose={() => setShowPrintSheet(false)}
      />
    </div>
  );
}
