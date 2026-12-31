'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import AdminQrModal from '@/components/AdminQrModal';
import AdminQrPrintSheet from '@/components/AdminQrPrintSheet';
import type { AdminMapMode } from '@/components/AdminBeaconsMap';
import {
  ActivityIcon,
  AlertTriangleIcon,
  CheckCircleIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  ClockIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  FlagIcon,
  LocateIcon,
  LockIcon,
  LogOutIcon,
  MapPinIcon,
  MountainIcon,
  MoveIcon,
  PlusIcon,
  PrinterIcon,
  QrCodeIcon,
  RefreshIcon,
  SaveIcon,
  ShieldAlertIcon,
  ShuffleIcon,
  SkipForwardIcon,
  TicketIcon,
  TrashIcon,
  UsersIcon,
  XIcon,
} from '@/components/Icons';
import { formatDistance } from '@/lib/distance';
import { plural } from '@/lib/format';
import { formatTimeShortFR, getBeaconZoneStatus } from '@/lib/san-sicario';
import type {
  AdminBeacon,
  AdminClue,
  AdminGpsAlert,
  AdminTeam,
  GameSettings,
  GameState,
  GameStatus,
} from '@/lib/types';

const AdminBeaconsMap = dynamic(() => import('@/components/AdminBeaconsMap'), {
  ssr: false,
  loading: () => (
    <div
      className="w-full h-[380px] sm:h-[460px] rounded-2xl border border-slate-700 bg-slate-950 animate-pulse flex items-center justify-center text-sm font-medium text-slate-400"
      aria-label="Chargement de la carte des balises"
    >
      Chargement de la carte des balises…
    </div>
  ),
});

function toLocalDateTimeInput(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function fromLocalDateTimeInput(val: string): string | null {
  if (!val.trim()) return null;
  const date = new Date(val);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

const AUTO_REFRESH_INTERVAL_MS = 18000;

type AdminTab = 'live' | 'beacons' | 'clues' | 'teams';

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
  const [authorized, setAuthorized] = useState(false);
  const [loading, setLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [loginPassword, setLoginPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [loginError, setLoginError] = useState('');
  const [submittingLogin, setSubmittingLogin] = useState(false);

  const [activeTab, setActiveTab] = useState<AdminTab>('live');
  const [refreshing, setRefreshing] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<{
    text: string;
    tone: 'success' | 'warning' | 'error' | 'info';
  } | null>(null);

  const [beacons, setBeacons] = useState<AdminBeacon[]>([]);
  const [clues, setClues] = useState<AdminClue[]>([]);
  const [teams, setTeams] = useState<AdminTeam[]>([]);
  const [gpsAlerts, setGpsAlerts] = useState<AdminGpsAlert[]>([]);
  const [scansCount, setScansCount] = useState(0);
  const [testScansCount, setTestScansCount] = useState(0);
  const [gameState, setGameState] = useState<GameState>({
    status: 'running',
    updated_at: null,
  });
  const [gameSettings, setGameSettings] = useState<GameSettings>({
    planned_start_time: null,
    is_started: false,
    registrations_open: true,
    updated_at: null,
  });
  const [plannedStartInput, setPlannedStartInput] = useState('');
  const [savingSettings, setSavingSettings] = useState(false);
  const [togglingTeamTestId, setTogglingTeamTestId] = useState<string | null>(null);

  // Balises
  const [newBeaconName, setNewBeaconName] = useState('');
  const [newBeaconLat, setNewBeaconLat] = useState('');
  const [newBeaconLng, setNewBeaconLng] = useState('');
  const [creatingBeacon, setCreatingBeacon] = useState(false);
  const [gpsEdits, setGpsEdits] = useState<Record<string, { lat: string; lng: string }>>({});
  const [dirtyGpsIds, setDirtyGpsIds] = useState<Record<string, boolean>>({});
  const [calibrationInfo, setCalibrationInfo] = useState<Record<string, number>>({});
  const [expandedBeaconIds, setExpandedBeaconIds] = useState<Record<string, boolean>>({});
  const [selectedBeaconId, setSelectedBeaconId] = useState<string | null>(null);
  const [mapMode, setMapMode] = useState<AdminMapMode>({ type: 'view' });
  const [mapFocusRequest, setMapFocusRequest] = useState<{ beaconId: string; seq: number } | null>(
    null
  );
  const [savingBeaconId, setSavingBeaconId] = useState<string | null>(null);
  const [qrBeacon, setQrBeacon] = useState<AdminBeacon | null>(null);
  const [showPrintSheet, setShowPrintSheet] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Indices
  const [newClueContent, setNewClueContent] = useState('');
  const [creatingClue, setCreatingClue] = useState(false);
  const [clueEdits, setClueEdits] = useState<Record<string, string>>({});
  const [dirtyClueIds, setDirtyClueIds] = useState<Record<string, boolean>>({});

  // Parcours, contrôle & modale danger RESET
  const [generatingRoutes, setGeneratingRoutes] = useState(false);
  const [assigningTeamId, setAssigningTeamId] = useState<string | null>(null);
  const [advancingTeamId, setAdvancingTeamId] = useState<string | null>(null);
  const [updatingGameStatus, setUpdatingGameStatus] = useState(false);
  const [showResetModal, setShowResetModal] = useState(false);
  const [resetConfirmText, setResetConfirmText] = useState('');
  const [resettingGame, setResettingGame] = useState(false);

  const dirtyGpsIdsRef = useRef<Set<string>>(new Set());
  const dirtyClueIdsRef = useRef<Set<string>>(new Set());
  const initializedAccordionRef = useRef(false);
  const plannedStartDirtyRef = useRef(false);
  const beaconsMapAnchorRef = useRef<HTMLDivElement | null>(null);
  const newBeaconNameInputRef = useRef<HTMLInputElement | null>(null);
  const mapFocusSeqRef = useRef(0);

  const notify = useCallback(
    (text: string, tone: 'success' | 'warning' | 'error' | 'info' = 'info') => {
      setStatusMsg({ text, tone });
    },
    []
  );

  const fetchAdminData = useCallback(
    async (options?: { silent?: boolean }) => {
      const silent = options?.silent ?? false;
      if (!silent) setRefreshing(true);

      try {
        const res = await fetch('/api/admin', { cache: 'no-store' });
        if (res.status === 401) {
          const authData = (await res.json().catch(() => ({}))) as {
            needsSetup?: boolean;
          };
          setAuthorized(false);
          if (typeof authData.needsSetup === 'boolean') {
            setNeedsSetup(authData.needsSetup);
          }
          return;
        }
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (!silent) notify(data.error || 'Erreur de chargement des données admin.', 'error');
          return;
        }

        setAuthorized(true);
        const loadedBeacons = (data.beacons || []) as AdminBeacon[];
        const loadedClues = (data.clues || []) as AdminClue[];
        setBeacons(loadedBeacons);
        setClues(loadedClues);
        setTeams((data.teams || []) as AdminTeam[]);
        setGpsAlerts((data.gpsAlerts || []) as AdminGpsAlert[]);
        if (typeof data.scansCount === 'number') {
          setScansCount(data.scansCount);
        }
        if (typeof data.testScansCount === 'number') {
          setTestScansCount(data.testScansCount);
        }
        if (data.gameState) {
          setGameState(data.gameState as GameState);
        }
        if (data.gameSettings) {
          const loadedSettings = data.gameSettings as GameSettings;
          setGameSettings(loadedSettings);
          if (!plannedStartDirtyRef.current) {
            setPlannedStartInput(toLocalDateTimeInput(loadedSettings.planned_start_time));
          }
        }
        setLastUpdatedAt(new Date().toISOString());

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
        if (!silent) notify('Impossible de contacter le serveur.', 'error');
      } finally {
        setLoading(false);
        if (!silent) setRefreshing(false);
      }
    },
    [notify]
  );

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

  // Auto-refresh léger (18s) quand l'onglet est visible + refresh immédiat sur visibilitychange
  useEffect(() => {
    if (!authorized || !autoRefresh || showPrintSheet || qrBeacon) return;
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void fetchAdminData({ silent: true });
    }, AUTO_REFRESH_INTERVAL_MS);

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void fetchAdminData({ silent: true });
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [authorized, autoRefresh, showPrintSheet, qrBeacon, fetchAdminData]);

  const handleAdminLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError('');
    setSubmittingLogin(true);
    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: needsSetup ? 'setup' : 'login',
          password: loginPassword,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        needsSetup?: boolean;
      };
      if (!res.ok) {
        if (typeof data.needsSetup === 'boolean') setNeedsSetup(data.needsSetup);
        setLoginError(data.error || 'Mot de passe admin incorrect.');
        return;
      }
      setLoginPassword('');
      setLoading(true);
      await fetchAdminData();
    } catch {
      setLoginError('Erreur réseau lors de la connexion admin.');
    } finally {
      setSubmittingLogin(false);
    }
  };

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
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify(data.error || "Impossible de modifier l'état de la partie.", 'error');
        return;
      }
      if (data.gameState) {
        setGameState(data.gameState as GameState);
      }
      if (typeof data.isStarted === 'boolean' || typeof data.registrationsOpen === 'boolean') {
        setGameSettings((prev) => ({
          ...prev,
          is_started: typeof data.isStarted === 'boolean' ? data.isStarted : prev.is_started,
          registrations_open:
            typeof data.registrationsOpen === 'boolean'
              ? data.registrationsOpen
              : prev.registrations_open,
        }));
      }
      const label = GAME_STATUS_OPTIONS.find((o) => o.value === nextStatus)?.label ?? nextStatus;
      notify(`État de la partie défini sur : ${label}.`, 'success');
    } catch {
      notify("Erreur réseau lors du changement d'état.", 'error');
    } finally {
      setUpdatingGameStatus(false);
    }
  };

  const handleUpdateGameSettings = async (
    payload: {
      isStarted?: boolean;
      registrationsOpen?: boolean;
      plannedStartTime?: string | null;
    },
    successMessage: string
  ) => {
    setSavingSettings(true);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update_game_settings',
          ...payload,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify(data.error || 'Impossible de mettre à jour les paramètres du lobby.', 'error');
        return;
      }
      if (data.gameSettings) {
        const nextSettings = data.gameSettings as GameSettings;
        setGameSettings(nextSettings);
        if ('plannedStartTime' in payload) {
          plannedStartDirtyRef.current = false;
          setPlannedStartInput(toLocalDateTimeInput(nextSettings.planned_start_time));
        }
      }
      if (data.gameState) {
        setGameState(data.gameState as GameState);
      }
      notify(successMessage, 'success');
    } catch {
      notify('Erreur réseau lors de la mise à jour du lobby.', 'error');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleToggleTeamIsTest = async (team: AdminTeam) => {
    const nextIsTest = !team.is_test;
    setTogglingTeamTestId(team.id);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'set_team_is_test',
          teamId: team.id,
          isTest: nextIsTest,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify(data.error || "Impossible de modifier le statut d'équipe test.", 'error');
        return;
      }
      setTeams((prev) =>
        prev.map((item) => (item.id === team.id ? { ...item, is_test: nextIsTest } : item))
      );
      notify(
        nextIsTest
          ? `« ${team.name} » a été déplacée dans la section Équipes de test.`
          : `« ${team.name} » a été remise dans la section Équipes du jeu.`,
        'success'
      );
      await fetchAdminData({ silent: true });
    } catch {
      notify('Erreur réseau lors du changement de statut test.', 'error');
    } finally {
      setTogglingTeamTestId(null);
    }
  };

  const handleResetGameConfirmed = async () => {
    if (resetConfirmText.trim().toUpperCase() !== 'RESET') return;

    setResettingGame(true);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reset_game' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify(data.error || 'Réinitialisation globale impossible.', 'error');
        return;
      }
      setShowResetModal(false);
      setResetConfirmText('');
      notify(
        `Partie réinitialisée : ${plural(Number(data.resetTeams ?? 0), 'équipe remise', 'équipes remises')} à 0, ${plural(Number(data.deletedScans ?? 0), 'scan supprimé', 'scans supprimés')}.`,
        'success'
      );
      await fetchAdminData();
    } catch {
      notify('Erreur réseau lors de la réinitialisation globale.', 'error');
    } finally {
      setResettingGame(false);
    }
  };

  // --- BALISES ---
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
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify(data.error || 'Impossible de créer la balise.', 'error');
        return;
      }

      setNewBeaconName('');
      setNewBeaconLat('');
      setNewBeaconLng('');
      setMapMode({ type: 'view' });
      setSelectedBeaconId(data.beacon.id);
      setExpandedBeaconIds((prev) => ({ ...prev, [data.beacon.id]: true }));
      notify(`Balise « ${data.beacon.name} » ajoutée.`, 'success');
      await fetchAdminData();
    } catch {
      notify('Erreur réseau lors de la création de la balise.', 'error');
    } finally {
      setCreatingBeacon(false);
    }
  };

  const handleFocusBeaconOnMap = useCallback((beaconId: string) => {
    setSelectedBeaconId(beaconId);
    mapFocusSeqRef.current += 1;
    setMapFocusRequest({ beaconId, seq: mapFocusSeqRef.current });
    beaconsMapAnchorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, []);

  const handleStartMoveBeaconOnMap = useCallback((beaconId: string) => {
    setSelectedBeaconId(beaconId);
    setMapMode({ type: 'move', beaconId });
    beaconsMapAnchorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, []);

  const handlePickNewBeaconCoords = useCallback((lat: number, lng: number) => {
    setNewBeaconLat(String(lat));
    setNewBeaconLng(String(lng));
    setTimeout(() => {
      if (newBeaconNameInputRef.current && !newBeaconNameInputRef.current.value.trim()) {
        newBeaconNameInputRef.current.focus();
      }
    }, 80);
  }, []);

  const handlePickMoveBeaconCoords = useCallback((beaconId: string, lat: number, lng: number) => {
    dirtyGpsIdsRef.current.add(beaconId);
    setDirtyGpsIds((prev) => ({ ...prev, [beaconId]: true }));
    setGpsEdits((prev) => ({
      ...prev,
      [beaconId]: { lat: String(lat), lng: String(lng) },
    }));
  }, []);

  const handleCancelBeaconEdit = useCallback(
    (beaconId: string) => {
      const original = beacons.find((b) => b.id === beaconId);
      dirtyGpsIdsRef.current.delete(beaconId);
      setDirtyGpsIds((prev) => ({ ...prev, [beaconId]: false }));
      if (original) {
        setGpsEdits((prev) => ({
          ...prev,
          [beaconId]: {
            lat: original.latitude != null ? String(original.latitude) : '',
            lng: original.longitude != null ? String(original.longitude) : '',
          },
        }));
      }
    },
    [beacons]
  );

  const handleSelectBeaconFromMap = useCallback((beaconId: string) => {
    setSelectedBeaconId(beaconId);
    setExpandedBeaconIds((prev) => ({ ...prev, [beaconId]: true }));
  }, []);

  const handleSaveBeaconGps = async (beaconId: string) => {
    const coords = gpsEdits[beaconId] || { lat: '', lng: '' };
    const latitude = coords.lat.trim() === '' ? null : Number(coords.lat);
    const longitude = coords.lng.trim() === '' ? null : Number(coords.lng);

    if (
      (latitude !== null && Number.isNaN(latitude)) ||
      (longitude !== null && Number.isNaN(longitude))
    ) {
      notify('Coordonnées GPS invalides.', 'error');
      return;
    }

    setSavingBeaconId(beaconId);
    try {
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
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify(data.error || 'Erreur lors de la mise à jour GPS.', 'error');
        return;
      }

      dirtyGpsIdsRef.current.delete(beaconId);
      setDirtyGpsIds((prev) => ({ ...prev, [beaconId]: false }));
      setMapMode((prev) => (prev.type === 'move' && prev.beaconId === beaconId ? { type: 'view' } : prev));
      setSelectedBeaconId(beaconId);
      const zone = getBeaconZoneStatus(latitude, longitude);
      if (zone.hasCoords && !zone.inZone && zone.distanceMeters != null) {
        notify(
          `GPS enregistré pour « ${data.beacon.name} » (hors zone San Sicario : ${formatDistance(zone.distanceMeters)}).`,
          'warning'
        );
      } else {
        notify(`GPS mis à jour pour « ${data.beacon.name} ».`, 'success');
      }
      await fetchAdminData();
    } catch {
      notify('Erreur réseau lors de la mise à jour GPS.', 'error');
    } finally {
      setSavingBeaconId(null);
    }
  };

  const handleCalibrateBeaconGps = (beacon: AdminBeacon) => {
    if (!navigator.geolocation) {
      notify('Géolocalisation indisponible sur cet appareil.', 'error');
      return;
    }

    const hasExistingCoords = beacon.latitude != null && beacon.longitude != null;
    if (
      hasExistingCoords &&
      !window.confirm(
        `Remplacer les coordonnées GPS existantes de « ${beacon.name} » par ta position actuelle ?`
      )
    ) {
      return;
    }

    notify(`Acquisition GPS pour « ${beacon.name} »…`, 'info');

    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const latitude = Number(pos.coords.latitude.toFixed(6));
        const longitude = Number(pos.coords.longitude.toFixed(6));
        const accuracy = Math.round(pos.coords.accuracy);
        setCalibrationInfo((prev) => ({ ...prev, [beacon.id]: accuracy }));

        try {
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
            setDirtyGpsIds((prev) => ({ ...prev, [beacon.id]: false }));
            const zone = getBeaconZoneStatus(latitude, longitude);
            const accuracyWarning = accuracy > 25 ? ' (précision faible > 25 m)' : '';
            const zoneNote =
              zone.hasCoords && !zone.inZone && zone.distanceMeters != null
                ? ` • Hors zone (${formatDistance(zone.distanceMeters)})`
                : '';
            notify(
              `« ${beacon.name} » calibrée (${latitude}, ${longitude} — ±${accuracy} m)${accuracyWarning}${zoneNote}.`,
              accuracy > 25 || (zone.hasCoords && !zone.inZone) ? 'warning' : 'success'
            );
            await fetchAdminData();
          } else {
            const data = await res.json().catch(() => ({}));
            notify(data.error || 'Erreur lors de la sauvegarde GPS.', 'error');
          }
        } catch {
          notify('Erreur réseau lors de la sauvegarde GPS.', 'error');
        }
      },
      () => notify('Impossible de récupérer le signal GPS.', 'error'),
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
    );
  };

  const handleCopyNfcUrl = async (beacon: AdminBeacon) => {
    try {
      const url = `${window.location.origin}/scan?token=${encodeURIComponent(beacon.token)}`;
      await navigator.clipboard.writeText(url);
      setCopiedId(beacon.id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      notify('Impossible de copier le lien NFC dans le presse-papiers.', 'error');
    }
  };

  const handleDeleteBeacon = async (beacon: AdminBeacon) => {
    if (!window.confirm(`Supprimer définitivement la balise « ${beacon.name} » ?`)) return;

    try {
      const res = await fetch(`/api/admin?type=beacon&id=${encodeURIComponent(beacon.id)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        dirtyGpsIdsRef.current.delete(beacon.id);
        setSelectedBeaconId((prev) => (prev === beacon.id ? null : prev));
        setMapMode((prev) =>
          prev.type === 'move' && prev.beaconId === beacon.id ? { type: 'view' } : prev
        );
        notify(`Balise « ${beacon.name} » supprimée.`, 'success');
        await fetchAdminData();
      } else {
        const data = await res.json().catch(() => ({}));
        notify(data.error || 'Impossible de supprimer la balise.', 'error');
      }
    } catch {
      notify('Erreur réseau lors de la suppression de la balise.', 'error');
    }
  };

  // --- INDICES ---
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
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify(data.error || "Impossible d'ajouter l'indice.", 'error');
        return;
      }
      setNewClueContent('');
      notify(`Indice #${String(data.clue.step_number).padStart(2, '0')} ajouté.`, 'success');
      await fetchAdminData();
    } catch {
      notify("Erreur réseau lors de l'ajout de l'indice.", 'error');
    } finally {
      setCreatingClue(false);
    }
  };

  const handleSaveClue = async (clueId: string, stepNumber: number) => {
    const content = (clueEdits[clueId] || '').trim();
    if (!content) return;

    try {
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
        setDirtyClueIds((prev) => ({ ...prev, [clueId]: false }));
        notify(`Indice #${String(stepNumber).padStart(2, '0')} enregistré.`, 'success');
        await fetchAdminData();
      } else {
        const data = await res.json().catch(() => ({}));
        notify(data.error || "Impossible de mettre à jour l'indice.", 'error');
      }
    } catch {
      notify("Erreur réseau lors de la mise à jour de l'indice.", 'error');
    }
  };

  const handleReorderClue = async (clueId: string, direction: 'up' | 'down') => {
    try {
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
        notify("Ordre des indices mis à jour.", 'success');
        await fetchAdminData();
      } else {
        const data = await res.json().catch(() => ({}));
        notify(data.error || "Déplacement de l'indice impossible.", 'error');
      }
    } catch {
      notify('Erreur réseau lors du réordonnancement.', 'error');
    }
  };

  const handleDeleteClue = async (clue: AdminClue) => {
    if (!window.confirm(`Supprimer l'Indice #${String(clue.step_number).padStart(2, '0')} ?`))
      return;

    try {
      const res = await fetch(`/api/admin?type=clue&id=${encodeURIComponent(clue.id)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        dirtyClueIdsRef.current.delete(clue.id);
        setDirtyClueIds((prev) => ({ ...prev, [clue.id]: false }));
        notify(`Indice #${String(clue.step_number).padStart(2, '0')} supprimé.`, 'success');
        await fetchAdminData();
      } else {
        const data = await res.json().catch(() => ({}));
        notify(data.error || "Impossible de supprimer l'indice.", 'error');
      }
    } catch {
      notify("Erreur réseau lors de la suppression de l'indice.", 'error');
    }
  };

  // --- ÉQUIPES & GÉNÉRATION DES PARCOURS ---
  const handleGenerateRoutes = async () => {
    if (gameState.status === 'running') {
      notify(
        "Impossible de régénérer les parcours pendant une partie en cours. Passe d'abord en attente ou réinitialise la partie.",
        'error'
      );
      return;
    }
    if (scansCount > 0) {
      notify(
        `Impossible de régénérer les parcours : ${plural(scansCount, 'scan déjà enregistré', 'scans déjà enregistrés')}. Réinitialise la partie d'abord.`,
        'error'
      );
      return;
    }

    const officialTeams = teams.filter((t) => !t.is_test);
    const hasExistingRoutes = officialTeams.some(
      (t) => (t.beacon_order && t.beacon_order.length > 0) || t.current_step > 0
    );
    if (
      hasExistingRoutes &&
      !window.confirm(
        'Des parcours existent déjà pour les équipes du jeu. Générer de nouveaux parcours va réinitialiser leur progression à 0 (les équipes de test ne sont pas impactées). Continuer ?'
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
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify(data.error || 'Impossible de générer les parcours.', 'error');
        return;
      }
      notify(
        `Parcours uniques générés pour ${plural(Number(data.teamsCount ?? 0), 'équipe')} sur ${plural(Number(data.beaconsCount ?? 0), 'balise')}.`,
        'success'
      );
      await fetchAdminData();
    } catch {
      notify('Erreur réseau lors de la génération des parcours.', 'error');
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
        `Valider manuellement l'étape ${nextStep}/${total}${targetLabel} pour l'équipe « ${team.name} » ?`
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
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify(data.error || 'Impossible de valider cette étape.', 'error');
        return;
      }
      notify(
        `Étape ${data.stepNumber}/${data.totalSteps} (${data.beaconName}) validée pour « ${team.name} ».`,
        'success'
      );
      await fetchAdminData();
    } catch {
      notify('Erreur réseau lors de la validation manuelle.', 'error');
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
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify(data.error || 'Impossible de générer ce parcours.', 'error');
        return;
      }
      notify(
        `Parcours généré pour « ${team.name} » (${plural(Number(data.beaconsCount ?? 0), 'balise')}) sans impacter les autres équipes.`,
        'success'
      );
      await fetchAdminData();
    } catch {
      notify('Erreur réseau lors de la génération du parcours.', 'error');
    } finally {
      setAssigningTeamId(null);
    }
  };

  const handleAdminLogout = async () => {
    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'logout' }),
      });
      if (!res.ok) {
        notify('Erreur lors de la déconnexion admin.', 'error');
        return;
      }
    } catch {
      notify('Erreur réseau lors de la déconnexion admin.', 'error');
      return;
    }
    setAuthorized(false);
    setLoginPassword('');
  };

  if (loading) {
    return (
      <div className="min-h-dvh bg-slate-950 text-slate-300 flex items-center justify-center gap-2.5 text-sm font-semibold">
        <RefreshIcon size={18} className="animate-spin text-blue-400" />
        Vérification des droits organisateur…
      </div>
    );
  }

  // Écran de connexion direct /admin (mode sombre OLED)
  if (!authorized) {
    return (
      <div className="min-h-dvh bg-slate-950 text-white flex items-center justify-center px-4 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        <div className="max-w-sm w-full bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-5 shadow-2xl">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-blue-600/20 border border-blue-500/40 text-blue-400 flex items-center justify-center shrink-0">
              <LockIcon size={20} />
            </div>
            <div>
              <h1 className="text-lg font-extrabold leading-tight">
                {needsSetup ? 'Configuration Admin' : 'Espace Organisateur'}
              </h1>
              <p className="text-xs text-slate-400">Rallye des Neiges — San Sicario</p>
            </div>
          </div>

          {needsSetup && (
            <p className="text-xs text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-xl p-3">
              Aucun mot de passe admin configuré en environnement : définis le mot de passe
              organisateur (6 caractères minimum).
            </p>
          )}

          <form onSubmit={handleAdminLogin} className="space-y-4">
            <div>
              <label
                htmlFor="admin-password-input"
                className="block text-xs font-bold uppercase tracking-wider text-slate-400 mb-1.5"
              >
                Mot de passe admin
              </label>
              <div className="relative">
                <input
                  id="admin-password-input"
                  type={showLoginPassword ? 'text' : 'password'}
                  required
                  minLength={needsSetup ? 6 : 1}
                  autoComplete={needsSetup ? 'new-password' : 'current-password'}
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full min-h-[48px] pl-4 pr-12 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-white text-base focus:border-blue-500 outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowLoginPassword((v) => !v)}
                  aria-label={
                    showLoginPassword ? 'Masquer le mot de passe' : 'Afficher le mot de passe'
                  }
                  className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-400 hover:text-white rounded-lg"
                >
                  {showLoginPassword ? <EyeOffIcon size={18} /> : <EyeIcon size={18} />}
                </button>
              </div>
            </div>

            {loginError && (
              <p
                role="alert"
                className="text-xs font-semibold text-red-300 bg-red-500/10 border border-red-500/30 rounded-xl px-3 py-2"
              >
                {loginError}
              </p>
            )}

            <button
              type="submit"
              disabled={submittingLogin}
              className="w-full min-h-[48px] bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-xl text-sm font-bold transition flex items-center justify-center gap-2"
            >
              {submittingLogin ? (
                <>
                  <RefreshIcon size={16} className="animate-spin" />
                  Vérification…
                </>
              ) : needsSetup ? (
                'Configurer et ouvrir'
              ) : (
                'Ouvrir la console'
              )}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const gameTeams = teams.filter((t) => !t.is_test);
  const testTeams = teams.filter((t) => Boolean(t.is_test));
  const testTeamIds = new Set(testTeams.map((t) => t.id));
  const gameGpsAlerts = gpsAlerts.filter((a) => !testTeamIds.has(a.team_id));
  const testGpsAlerts = gpsAlerts.filter((a) => testTeamIds.has(a.team_id));

  const outOfZoneCount = beacons.filter((b) => {
    const z = getBeaconZoneStatus(b.latitude, b.longitude);
    return z.hasCoords && !z.inZone;
  }).length;

  const canGenerateRoutes = gameState.status !== 'running' && scansCount === 0;
  const startDistribution = beacons
    .map((b) => {
      const count = gameTeams.filter(
        (t) => Array.isArray(t.beacon_order) && t.beacon_order[0] === b.id
      ).length;
      return { id: b.id, name: b.name, count };
    })
    .filter((item) => item.count > 0);

  const tabs: Array<{ id: AdminTab; label: string; badge?: number; icon: React.ReactNode }> = [
    {
      id: 'live',
      label: 'Live',
      badge: gameGpsAlerts.length > 0 ? gameGpsAlerts.length : undefined,
      icon: <ActivityIcon size={15} />,
    },
    {
      id: 'beacons',
      label: 'Balises',
      badge: beacons.length,
      icon: <MapPinIcon size={15} />,
    },
    {
      id: 'clues',
      label: 'Indices',
      badge: clues.length,
      icon: <TicketIcon size={15} />,
    },
    {
      id: 'teams',
      label: 'Équipes',
      badge: gameTeams.length,
      icon: <UsersIcon size={15} />,
    },
  ];

  const completedTeamsCount = gameTeams.filter((t) => {
    const total = Array.isArray(t.beacon_order) ? t.beacon_order.length : 0;
    return total > 0 && t.current_step >= total;
  }).length;

  return (
    <div className="min-h-dvh bg-slate-950 text-white pb-[max(4rem,env(safe-area-inset-bottom))] print:min-h-0 print:bg-white print:pb-0">
      {/* Header sticky OLED */}
      <header
        className={`sticky top-0 z-40 w-full bg-slate-950 border-b border-slate-800 px-4 pt-[max(0.75rem,env(safe-area-inset-top))] ${
          showPrintSheet ? 'print:hidden' : ''
        }`}
      >
        <div className="max-w-3xl mx-auto space-y-2.5 pb-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-blue-600/20 border border-blue-500/40 text-blue-400 flex items-center justify-center shrink-0">
                <MountainIcon size={18} />
              </div>
              <div className="min-w-0">
                <h1 className="font-extrabold text-sm sm:text-base text-white truncate">
                  <span className="sm:hidden inline-flex items-center gap-1">
                    Admin
                    <button
                      type="button"
                      onClick={() => setAutoRefresh((v) => !v)}
                      aria-label={autoRefresh ? 'Mettre en pause le suivi' : 'Reprendre le suivi'}
                      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full"
                    >
                      <span
                        className={`h-2 w-2 rounded-full ${
                          autoRefresh ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'
                        }`}
                      />
                    </button>
                  </span>
                  <span className="hidden sm:inline">Admin — Rallye des Neiges</span>
                </h1>
                <p className="text-[11px] text-slate-400 tabular-nums">
                  {plural(beacons.length, 'balise')} • {plural(clues.length, 'indice')} •{' '}
                  {plural(gameTeams.length, 'équipe')}
                  {testTeams.length > 0 && (
                    <span className="text-indigo-300">
                      {' '}
                      (+{testTeams.length} test)
                    </span>
                  )}
                  {lastUpdatedAt && (
                    <span className="hidden sm:inline">
                      {' '}
                      • Màj {new Date(lastUpdatedAt).toLocaleTimeString('fr-FR')}
                    </span>
                  )}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setAutoRefresh((v) => !v)}
                aria-label={autoRefresh ? 'Mettre en pause le suivi' : 'Reprendre le suivi'}
                className={`hidden sm:flex min-h-[44px] px-2.5 rounded-xl text-[11px] font-bold border transition items-center gap-1.5 ${
                  autoRefresh
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                    : 'bg-slate-900 text-slate-400 border-slate-700'
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    autoRefresh ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'
                  }`}
                />
                <span className="tabular-nums">{autoRefresh ? 'Live 18s' : 'Pause'}
                </span>
              </button>
              <button
                type="button"
                disabled={refreshing}
                onClick={() => void fetchAdminData()}
                aria-label="Rafraîchir les données"
                className="min-h-[44px] min-w-[44px] px-2.5 bg-slate-900 hover:bg-slate-800 border border-slate-800 disabled:opacity-60 rounded-xl flex items-center justify-center"
              >
                <RefreshIcon size={16} className={refreshing ? 'animate-spin' : ''} />
              </button>
              <button
                type="button"
                onClick={() => void handleAdminLogout()}
                aria-label="Quitter l'admin"
                title="Quitter"
                className="min-h-[44px] min-w-[44px] px-2.5 bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-400 hover:text-white rounded-xl flex items-center justify-center"
              >
                <LogOutIcon size={16} />
              </button>
            </div>
          </div>

          {/* Onglets de navigation */}
          <nav
            aria-label="Sections administration"
            className="grid grid-cols-4 gap-1"
          >
            {tabs.map((tab) => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`min-h-[44px] px-1 sm:px-2 rounded-xl text-[11px] sm:text-xs font-bold border transition flex items-center justify-center gap-1 whitespace-nowrap ${
                    isActive
                      ? 'bg-blue-600 text-white border-blue-500'
                      : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-white hover:border-slate-700'
                  }`}
                >
                  <span className="shrink-0">{tab.icon}</span>
                  <span>{tab.label}</span>
                  {tab.badge !== undefined && (
                    <span
                      className={`hidden sm:inline-flex px-1.5 py-0.5 rounded-md text-[10px] font-bold tabular-nums ${
                        tab.id === 'live' && gpsAlerts.length > 0
                          ? 'bg-amber-500/25 text-amber-200'
                          : isActive
                            ? 'bg-white/20 text-white'
                            : 'bg-slate-800 text-slate-300'
                      }`}
                    >
                      {tab.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>
      </header>

      <main
        className={`max-w-3xl mx-auto p-4 space-y-5 ${showPrintSheet ? 'print:hidden' : ''}`}
      >
        {/* Notification toast inline */}
        {statusMsg && (
          <div
            role="status"
            className={`rounded-2xl px-4 py-3 text-sm flex justify-between items-center gap-3 border ${
              statusMsg.tone === 'error'
                ? 'bg-red-500/10 border-red-500/40 text-red-200'
                : statusMsg.tone === 'warning'
                  ? 'bg-amber-500/10 border-amber-500/40 text-amber-200'
                  : statusMsg.tone === 'success'
                    ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-200'
                    : 'bg-slate-900 border-slate-700 text-slate-200'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {statusMsg.tone === 'success' ? (
                <CheckCircleIcon size={16} className="shrink-0" />
              ) : statusMsg.tone === 'error' || statusMsg.tone === 'warning' ? (
                <AlertTriangleIcon size={16} className="shrink-0" />
              ) : null}
              <span>{statusMsg.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setStatusMsg(null)}
              aria-label="Fermer le message"
              className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center text-slate-400 hover:text-white shrink-0"
            >
              <XIcon size={15} />
            </button>
          </div>
        )}

        {/* ONGLET 1 : SUIVI LIVE */}
        {activeTab === 'live' && (
          <div className="space-y-5">
            {/* KPI rapides */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-3.5">
                <p className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
                  Équipes
                </p>
                <p className="text-2xl font-extrabold text-white mt-1 tabular-nums">
                  {gameTeams.length}
                </p>
                {testTeams.length > 0 && (
                  <p className="text-[10px] text-indigo-300 font-medium mt-0.5 tabular-nums">
                    +{plural(testTeams.length, 'équipe test', 'équipes test')}
                  </p>
                )}
              </div>
              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-3.5">
                <p className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
                  Terminées
                </p>
                <p className="text-2xl font-extrabold text-emerald-400 mt-1 tabular-nums">
                  {completedTeamsCount}
                </p>
              </div>
              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-3.5">
                <p className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
                  Scans validés
                </p>
                <p className="text-2xl font-extrabold text-blue-400 mt-1 tabular-nums">
                  {scansCount}
                </p>
                {testScansCount > 0 && (
                  <p className="text-[10px] text-indigo-300 font-medium mt-0.5 tabular-nums">
                    +{plural(testScansCount, 'scan test', 'scans test')}
                  </p>
                )}
              </div>
              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-3.5">
                <p className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
                  Alertes GPS
                </p>
                <p
                  className={`text-2xl font-extrabold mt-1 tabular-nums ${
                    gameGpsAlerts.length > 0 ? 'text-amber-400' : 'text-slate-400'
                  }`}
                >
                  {gameGpsAlerts.length}
                </p>
                {testGpsAlerts.length > 0 && (
                  <p className="text-[10px] text-indigo-300 font-medium mt-0.5 tabular-nums">
                    +{plural(testGpsAlerts.length, 'alerte test', 'alertes test')}
                  </p>
                )}
              </div>
            </div>

            {/* Salle d'attente & Départ (game_settings) */}
            <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold flex items-center gap-2">
                    <ClockIcon size={17} className="text-blue-400" />
                    Salle d&apos;attente &amp; Départ
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Le jeu ne démarre jamais seul à la fin du chrono : seul ton clic libère la
                    carte pour toutes les équipes.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className={`text-[11px] font-bold px-2.5 py-1 rounded-full border ${
                      gameSettings.is_started
                        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                        : 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                    }`}
                  >
                    {gameSettings.is_started ? 'Course lancée' : 'Lobby actif'}
                  </span>
                  <Link
                    href="/lobby"
                    className="min-h-[36px] px-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] font-semibold text-slate-200 inline-flex items-center"
                  >
                    Voir lobby
                  </Link>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {gameState.status === 'finished' ? (
                  <div className="min-h-[48px] px-4 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 text-sm font-bold flex items-center justify-center">
                    Partie terminée
                  </div>
                ) : gameSettings.is_started ? (
                  <button
                    type="button"
                    disabled={savingSettings}
                    onClick={() =>
                      void handleUpdateGameSettings(
                        { isStarted: false },
                        'Jeu remis en attente : les équipes hors test sont redirigées vers le lobby.'
                      )
                    }
                    className="min-h-[48px] px-4 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-60 text-white text-sm font-bold transition flex items-center justify-center gap-2"
                  >
                    <ClockIcon size={16} />
                    Mettre en attente / pause
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={savingSettings}
                    onClick={() =>
                      void handleUpdateGameSettings(
                        { isStarted: true },
                        'Top départ envoyé : toutes les équipes accèdent désormais à la carte.'
                      )
                    }
                    className="min-h-[48px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-sm font-bold transition flex items-center justify-center gap-2"
                  >
                    <FlagIcon size={16} />
                    Lancer le jeu maintenant
                  </button>
                )}

                <button
                  type="button"
                  disabled={savingSettings}
                  onClick={() => {
                    const nextOpen = !gameSettings.registrations_open;
                    void handleUpdateGameSettings(
                      { registrationsOpen: nextOpen },
                      nextOpen
                        ? 'Inscriptions rouvertes pour les nouvelles équipes.'
                        : 'Inscriptions fermées : aucune nouvelle équipe ne peut être créée.'
                    );
                  }}
                  className={`min-h-[48px] px-4 rounded-xl border text-sm font-bold transition disabled:opacity-60 flex items-center justify-center gap-2 ${
                    gameSettings.registrations_open
                      ? 'bg-slate-950 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10'
                      : 'bg-red-500/10 border-red-500/40 text-red-200 hover:bg-red-500/20'
                  }`}
                >
                  <LockIcon size={15} />
                  {gameSettings.registrations_open
                    ? 'Inscriptions ouvertes'
                    : 'Inscriptions fermées'}
                </button>
              </div>

              <div className="bg-slate-950 border border-slate-800 rounded-xl p-3.5 space-y-2">
                <label
                  htmlFor="planned-start-input"
                  className="block text-[11px] uppercase tracking-wider font-semibold text-slate-400"
                >
                  Heure de départ prévue (indicative)
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    id="planned-start-input"
                    type="datetime-local"
                    value={plannedStartInput}
                    onChange={(e) => {
                      plannedStartDirtyRef.current = true;
                      setPlannedStartInput(e.target.value);
                    }}
                    className="flex-1 min-h-[44px] px-3 rounded-lg bg-slate-900 border border-slate-800 text-sm text-white outline-none focus:border-blue-500"
                  />
                  <button
                    type="button"
                    disabled={savingSettings}
                    onClick={() => {
                      const iso = plannedStartInput ? fromLocalDateTimeInput(plannedStartInput) : null;
                      if (plannedStartInput && !iso) {
                        notify('Heure de départ invalide.', 'error');
                        return;
                      }
                      void handleUpdateGameSettings(
                        { plannedStartTime: iso },
                        iso
                          ? 'Heure de départ prévue mise à jour.'
                          : 'Heure de départ prévue effacée.'
                      );
                    }}
                    className="min-h-[44px] px-3.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-xs font-bold inline-flex items-center justify-center gap-1.5"
                  >
                    <SaveIcon size={14} /> Enregistrer
                  </button>
                  <button
                    type="button"
                    disabled={savingSettings || (!plannedStartInput && !gameSettings.planned_start_time)}
                    onClick={() =>
                      void handleUpdateGameSettings(
                        { plannedStartTime: null },
                        'Heure de départ prévue effacée.'
                      )
                    }
                    className="min-h-[44px] px-3 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-xs font-semibold text-slate-300"
                  >
                    Effacer
                  </button>
                </div>
              </div>
            </section>

            {/* État global de la partie (séparé de la Zone Danger) */}
            <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-bold">Statut global de la partie</h2>
                <span className="text-xs text-slate-400">
                  {gameState.status === 'running'
                    ? 'Scans ouverts'
                    : 'Scans bloqués'}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2">
                {GAME_STATUS_OPTIONS.map((opt) => {
                  const isActive = gameState.status === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={updatingGameStatus}
                      onClick={() => void handleSetGameStatus(opt.value)}
                      className={`min-h-[46px] px-3 rounded-xl text-xs sm:text-sm font-bold border transition disabled:opacity-60 ${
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
            </section>

            {/* Alertes GPS (équipes du jeu uniquement) */}
            {gameGpsAlerts.length > 0 && (
              <section className="bg-amber-950/35 border border-amber-500/40 rounded-2xl p-4 sm:p-5 space-y-3">
                <div className="flex items-start gap-2.5">
                  <AlertTriangleIcon size={18} className="text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <h2 className="text-base font-bold text-amber-200 tabular-nums">
                      Alertes GPS à vérifier ({gameGpsAlerts.length})
                    </h2>
                    <p className="text-xs text-amber-200/75">
                      Scans validés sans bloquer le joueur mais signalés (distance, précision ou
                      horodatage).
                    </p>
                  </div>
                </div>
                <div className="space-y-2">
                  {gameGpsAlerts.map((alert) => (
                    <div
                      key={alert.id}
                      className="bg-slate-950/90 border border-amber-500/25 rounded-xl px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-xs"
                    >
                      <div>
                        <span className="font-bold text-white">{alert.team_name}</span>{' '}
                        <span className="text-slate-400 tabular-nums">
                          • Étape {alert.step_number ?? '?'} ({alert.beacon_name})
                        </span>
                        <p className="text-amber-300 font-semibold mt-0.5 tabular-nums">
                          {alert.gps_alert_reason || 'Alerte GPS'}
                        </p>
                      </div>
                      <span className="text-[11px] font-mono text-slate-400 tabular-nums shrink-0">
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

            {/* Classement en direct (équipes du jeu uniquement) */}
            <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-bold tabular-nums">
                  Classement en direct ({gameTeams.length})
                </h2>
                <button
                  type="button"
                  onClick={() => setActiveTab('teams')}
                  className="min-h-[44px] px-3 text-xs font-semibold text-blue-400 hover:text-blue-300"
                >
                  Gérer les équipes
                </button>
              </div>
              {gameTeams.length === 0 ? (
                <p className="text-sm text-slate-400 text-center py-6">
                  Aucune équipe du jeu inscrite pour le moment.
                </p>
              ) : (
                <div className="bg-slate-950 border border-slate-800 rounded-xl divide-y divide-slate-800/80 overflow-hidden">
                  {gameTeams.map((t, idx) => {
                    const total = Array.isArray(t.beacon_order) ? t.beacon_order.length : 0;
                    const isDone = total > 0 && t.current_step >= total;
                    return (
                      <Link
                        key={t.id}
                        href={`/admin/teams/${t.id}`}
                        className="min-h-[52px] px-4 py-3 flex items-center justify-between gap-3 hover:bg-slate-900/70 transition"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span
                            className={`text-xs font-bold px-2 py-0.5 rounded-md border tabular-nums shrink-0 ${
                              t.current_step > 0 && idx === 0
                                ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                                : t.current_step > 0 && idx === 1
                                  ? 'bg-slate-400/20 text-slate-200 border-slate-400/40'
                                  : t.current_step > 0 && idx === 2
                                    ? 'bg-orange-500/20 text-orange-300 border-orange-500/40'
                                    : 'bg-slate-900 text-slate-400 border-slate-700'
                            }`}
                          >
                            #{idx + 1}
                          </span>
                          <div className="min-w-0">
                            <p className="text-sm font-bold text-white truncate">{t.name}</p>
                            <p className="text-[11px] text-slate-500 tabular-nums">
                              {t.last_scan_at
                                ? `Dernier scan à ${formatTimeShortFR(t.last_scan_at)}`
                                : 'Aucun scan'}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <span
                            className={`text-xs font-bold px-2.5 py-1 rounded-lg border tabular-nums ${
                              total === 0
                                ? 'bg-slate-900 border-slate-700 text-slate-400'
                                : isDone
                                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                                  : 'bg-blue-500/15 border-blue-500/40 text-blue-300'
                            }`}
                          >
                            {total === 0 ? 'Attente' : `${t.current_step}/${total}`}
                          </span>
                          <ChevronRightIcon size={16} className="text-slate-600" />
                        </div>
                      </Link>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Zone danger isolée en bas du suivi live */}
            <section className="bg-red-950/20 border border-red-500/30 rounded-2xl p-4 sm:p-5 space-y-3 mt-8">
              <div className="flex items-start gap-2.5">
                <ShieldAlertIcon size={19} className="text-red-400 shrink-0 mt-0.5" />
                <div>
                  <h2 className="text-sm font-bold text-red-200 uppercase tracking-wider">
                    Zone danger
                  </h2>
                  <p className="text-xs text-red-200/75 mt-0.5">
                    Action irréversible : supprime tous les scans et remet toutes les équipes à 0
                    (les équipes, balises, indices et parcours sont conservés).
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={resettingGame || teams.length === 0}
                onClick={() => {
                  setResetConfirmText('');
                  setShowResetModal(true);
                }}
                className="min-h-[46px] px-4 bg-red-600/20 hover:bg-red-600/35 disabled:opacity-40 border border-red-500/50 text-red-200 rounded-xl text-xs sm:text-sm font-bold transition"
              >
                Réinitialiser la partie
              </button>
            </section>
          </div>
        )}

        {/* ONGLET 2 : BALISES & QR */}
        {activeTab === 'beacons' && (
          <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold tabular-nums">
                  Balises &amp; QR ({beacons.length})
                </h2>
                <p className="text-xs text-slate-400">
                  Visualise toutes tes balises sur la carte, clique pour placer ou déplacer, et la
                  vue s&apos;ajuste automatiquement.
                </p>
                {outOfZoneCount > 0 && (
                  <p className="text-xs text-orange-300 mt-1 tabular-nums">
                    {plural(outOfZoneCount, 'balise hors zone', 'balises hors zone')} San Sicario
                    (rayon 15 km).
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {beacons.length > 0 && (
                  <button
                    type="button"
                    onClick={toggleAllBeacons}
                    className="min-h-[44px] px-3 bg-slate-800 hover:bg-slate-700 rounded-xl text-xs font-semibold flex items-center gap-1.5"
                  >
                    {allBeaconsExpanded ? (
                      <>
                        <ChevronUpIcon size={14} /> Tout replier
                      </>
                    ) : (
                      <>
                        <ChevronDownIcon size={14} /> Tout déplier
                      </>
                    )}
                  </button>
                )}
                <button
                  type="button"
                  disabled={beacons.length === 0}
                  onClick={() => setShowPrintSheet(true)}
                  className="min-h-[44px] px-3.5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 rounded-xl text-xs font-bold transition flex items-center gap-1.5"
                >
                  <PrinterIcon size={15} /> Planche A4 QR
                </button>
              </div>
            </div>

            {/* Carte interactive des balises (héros de l'onglet) */}
            <div ref={beaconsMapAnchorRef} className="scroll-mt-32">
              <AdminBeaconsMap
                beacons={beacons}
                gpsEdits={gpsEdits}
                dirtyGpsIds={dirtyGpsIds}
                selectedBeaconId={selectedBeaconId}
                focusRequest={mapFocusRequest}
                mapMode={mapMode}
                newBeaconDraft={{
                  name: newBeaconName,
                  lat:
                    newBeaconLat.trim() !== '' && Number.isFinite(Number(newBeaconLat))
                      ? Number(newBeaconLat)
                      : null,
                  lng:
                    newBeaconLng.trim() !== '' && Number.isFinite(Number(newBeaconLng))
                      ? Number(newBeaconLng)
                      : null,
                }}
                savingBeaconId={savingBeaconId}
                onMapModeChange={setMapMode}
                onSelectBeacon={handleSelectBeaconFromMap}
                onPickNewCoords={handlePickNewBeaconCoords}
                onPickMoveCoords={handlePickMoveBeaconCoords}
                onSaveBeaconGps={handleSaveBeaconGps}
                onCancelBeaconEdit={handleCancelBeaconEdit}
                onOpenQr={(b) => setQrBeacon(b)}
              />
            </div>

            {/* Formulaire d'ajout de balise synchronisé avec la carte */}
            <form
              onSubmit={handleCreateBeacon}
              className={`bg-slate-950 border rounded-xl p-4 space-y-3 transition ${
                mapMode.type === 'new' ? 'border-cyan-500/60' : 'border-slate-800'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-white">Ajouter une balise</h3>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const nextMode: AdminMapMode =
                        mapMode.type === 'new' ? { type: 'view' } : { type: 'new' };
                      setMapMode(nextMode);
                      if (nextMode.type === 'new') {
                        beaconsMapAnchorRef.current?.scrollIntoView({
                          behavior: 'smooth',
                          block: 'nearest',
                        });
                      }
                    }}
                    className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold border transition inline-flex items-center gap-1.5 ${
                      mapMode.type === 'new'
                        ? 'bg-cyan-600 text-white border-cyan-400'
                        : 'bg-slate-900 hover:bg-slate-800 text-cyan-300 border-cyan-500/35'
                    }`}
                  >
                    <MapPinIcon size={13} />
                    {mapMode.type === 'new' ? 'Placement actif sur la carte' : 'Choisir sur la carte'}
                  </button>
                  {(newBeaconLat || newBeaconLng) && (
                    <button
                      type="button"
                      onClick={() => {
                        setNewBeaconLat('');
                        setNewBeaconLng('');
                      }}
                      className="min-h-[36px] px-2.5 rounded-lg text-xs font-semibold text-slate-400 hover:text-white bg-slate-900 border border-slate-800"
                    >
                      Effacer coords
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] uppercase text-slate-400 mb-1">
                    Nom / Numéro *
                  </label>
                  <input
                    ref={newBeaconNameInputRef}
                    type="text"
                    required
                    value={newBeaconName}
                    onChange={(e) => setNewBeaconName(e.target.value)}
                    placeholder="Ex : Balise Sapin"
                    className="w-full min-h-[44px] px-3 py-2 rounded-lg bg-slate-900 border border-slate-800 text-sm focus:border-blue-500 outline-none"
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
                    className="w-full min-h-[44px] px-3 py-2 rounded-lg bg-slate-900 border border-slate-800 text-sm font-mono tabular-nums outline-none focus:border-cyan-500"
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
                    className="w-full min-h-[44px] px-3 py-2 rounded-lg bg-slate-900 border border-slate-800 text-sm font-mono tabular-nums outline-none focus:border-cyan-500"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={creatingBeacon}
                className="min-h-[44px] px-4 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded-xl text-xs font-bold transition inline-flex items-center gap-1.5"
              >
                <PlusIcon size={15} />
                {creatingBeacon ? 'Ajout…' : 'Ajouter la balise'}
              </button>
            </form>

            <div className="space-y-2.5">
              {beacons.length === 0 ? (
                <p className="text-sm text-slate-400 text-center py-6">
                  Aucune balise créée pour le moment.
                </p>
              ) : (
                beacons.map((b, idx) => {
                  const edit = gpsEdits[b.id] || { lat: '', lng: '' };
                  const zone = getBeaconZoneStatus(b.latitude, b.longitude);
                  const isExpanded = Boolean(expandedBeaconIds[b.id]);
                  const isSelected = selectedBeaconId === b.id;
                  const isMovingThis = mapMode.type === 'move' && mapMode.beaconId === b.id;
                  const isGpsDirty = Boolean(dirtyGpsIds[b.id]);
                  const lastAccuracy = calibrationInfo[b.id];

                  return (
                    <div
                      key={b.id}
                      className={`bg-slate-950 border rounded-xl overflow-hidden transition ${
                        isMovingThis
                          ? 'border-blue-400/80'
                          : isGpsDirty
                            ? 'border-amber-500/60'
                            : isSelected
                              ? 'border-blue-500/60'
                              : zone.hasCoords && !zone.inZone
                                ? 'border-orange-500/45'
                                : 'border-slate-800'
                      }`}
                    >
                      <div className="p-3.5 flex flex-wrap items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedBeaconId(b.id);
                            toggleBeaconExpanded(b.id);
                          }}
                          className="min-h-[44px] flex flex-wrap items-center gap-2 text-left min-w-0 flex-1"
                          aria-expanded={isExpanded}
                        >
                          <span className="text-slate-500 shrink-0">
                            {isExpanded ? (
                              <ChevronDownIcon size={15} />
                            ) : (
                              <ChevronRightIcon size={15} />
                            )}
                          </span>
                          <span
                            className={`w-6 h-6 rounded-full text-[11px] font-extrabold inline-flex items-center justify-center shrink-0 tabular-nums ${
                              isGpsDirty
                                ? 'bg-amber-600 text-white'
                                : !zone.hasCoords
                                  ? 'bg-slate-800 text-slate-300 border border-slate-600'
                                  : zone.inZone
                                    ? 'bg-emerald-600 text-white'
                                    : 'bg-orange-600 text-white'
                            }`}
                          >
                            {idx + 1}
                          </span>
                          <span className="font-bold text-sm text-white truncate">{b.name}</span>
                          {isGpsDirty && (
                            <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full border bg-amber-500/20 text-amber-200 border-amber-500/50">
                              Non enregistré
                            </span>
                          )}
                          {!zone.hasCoords ? (
                            <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full border bg-amber-500/15 text-amber-300 border-amber-500/40">
                              GPS en attente
                            </span>
                          ) : zone.inZone ? (
                            <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full border bg-emerald-500/15 text-emerald-300 border-emerald-500/40">
                              GPS OK
                            </span>
                          ) : (
                            <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full border bg-orange-500/20 text-orange-300 border-orange-500/50 tabular-nums">
                              Hors zone (
                              {zone.distanceMeters != null
                                ? formatDistance(zone.distanceMeters)
                                : '—'}
                              )
                            </span>
                          )}
                        </button>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              zone.hasCoords
                                ? handleFocusBeaconOnMap(b.id)
                                : handleStartMoveBeaconOnMap(b.id)
                            }
                            title={
                              zone.hasCoords
                                ? 'Centrer cette balise sur la carte'
                                : 'Placer cette balise sur la carte'
                            }
                            className={`min-h-[44px] px-2.5 rounded-xl text-xs font-semibold border inline-flex items-center gap-1 transition ${
                              isMovingThis
                                ? 'bg-blue-600 text-white border-blue-400'
                                : zone.hasCoords
                                  ? 'bg-slate-800 hover:bg-slate-700 text-slate-200 border-slate-700'
                                  : 'bg-amber-600/20 hover:bg-amber-600/30 text-amber-200 border-amber-500/40'
                            }`}
                          >
                            <MapPinIcon size={14} />
                            <span className="hidden sm:inline">
                              {zone.hasCoords ? 'Carte' : 'Placer'}
                            </span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setQrBeacon(b)}
                            className="min-h-[44px] px-3 bg-indigo-600 hover:bg-indigo-500 rounded-xl text-xs font-bold inline-flex items-center gap-1.5"
                          >
                            <QrCodeIcon size={14} /> QR
                          </button>
                        </div>
                      </div>

                      {isExpanded && (
                        <div className="px-3.5 pb-4 pt-3 border-t border-slate-800/80 space-y-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void handleCopyNfcUrl(b)}
                              className="min-h-[44px] px-3 bg-slate-800 hover:bg-slate-700 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
                            >
                              {copiedId === b.id ? (
                                <>
                                  <CheckIcon size={14} className="text-emerald-400" /> Copié
                                </>
                              ) : (
                                <>
                                  <CopyIcon size={14} /> Copier URL NFC
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleStartMoveBeaconOnMap(b.id)}
                              className={`min-h-[44px] px-3 border rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition ${
                                isMovingThis
                                  ? 'bg-blue-600 text-white border-blue-400'
                                  : 'bg-cyan-600/20 hover:bg-cyan-600/30 border-cyan-500/40 text-cyan-200'
                              }`}
                            >
                              <MoveIcon size={14} />
                              {isMovingThis
                                ? 'Déplacement actif'
                                : zone.hasCoords
                                  ? 'Déplacer sur la carte'
                                  : 'Placer sur la carte'}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCalibrateBeaconGps(b)}
                              className="min-h-[44px] px-3 bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/40 text-blue-200 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
                            >
                              <LocateIcon size={14} /> Calibrer ici
                            </button>
                            {lastAccuracy !== undefined && (
                              <span
                                className={`text-[11px] font-bold px-2.5 py-1 rounded-lg border tabular-nums ${
                                  lastAccuracy > 25
                                    ? 'bg-red-500/15 text-red-300 border-red-500/40'
                                    : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                                }`}
                              >
                                Précision ±{lastAccuracy} m
                                {lastAccuracy > 25 ? ' (faible)' : ''}
                              </span>
                            )}
                          </div>

                          <p className="text-[11px] font-mono text-slate-400 break-all bg-slate-900/70 px-2.5 py-1.5 rounded-lg">
                            /scan?token={b.token}
                          </p>

                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                            <input
                              type="number"
                              step="any"
                              value={edit.lat}
                              onChange={(e) => {
                                dirtyGpsIdsRef.current.add(b.id);
                                setDirtyGpsIds((prev) => ({ ...prev, [b.id]: true }));
                                setGpsEdits((prev) => ({
                                  ...prev,
                                  [b.id]: { ...edit, lat: e.target.value },
                                }));
                              }}
                              placeholder="Latitude"
                              className="min-h-[44px] px-3 rounded-lg bg-slate-900 border border-slate-800 text-xs font-mono tabular-nums outline-none"
                            />
                            <input
                              type="number"
                              step="any"
                              value={edit.lng}
                              onChange={(e) => {
                                dirtyGpsIdsRef.current.add(b.id);
                                setDirtyGpsIds((prev) => ({ ...prev, [b.id]: true }));
                                setGpsEdits((prev) => ({
                                  ...prev,
                                  [b.id]: { ...edit, lng: e.target.value },
                                }));
                              }}
                              placeholder="Longitude"
                              className="min-h-[44px] px-3 rounded-lg bg-slate-900 border border-slate-800 text-xs font-mono tabular-nums outline-none"
                            />
                            <button
                              type="button"
                              disabled={savingBeaconId === b.id}
                              onClick={() => void handleSaveBeaconGps(b.id)}
                              className={`min-h-[44px] px-3 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 transition disabled:opacity-50 ${
                                isGpsDirty
                                  ? 'bg-amber-600 hover:bg-amber-500 text-white'
                                  : 'bg-slate-800 hover:bg-slate-700 text-slate-200'
                              }`}
                            >
                              <SaveIcon size={14} />{' '}
                              {savingBeaconId === b.id ? 'Enregistrement…' : 'Enregistrer GPS'}
                            </button>
                          </div>

                          {/* Suppression séparée visuellement (anti-missclick) */}
                          <div className="pt-3 mt-2 border-t border-slate-800/80 flex items-center justify-between gap-2">
                            {isGpsDirty ? (
                              <button
                                type="button"
                                onClick={() => handleCancelBeaconEdit(b.id)}
                                className="min-h-[44px] px-3 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-semibold"
                              >
                                Annuler modification GPS
                              </button>
                            ) : (
                              <span />
                            )}
                            <button
                              type="button"
                              onClick={() => void handleDeleteBeacon(b)}
                              className="min-h-[44px] px-3 bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 text-red-300 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
                            >
                              <TrashIcon size={14} /> Supprimer la balise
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
        )}

        {/* ONGLET 3 : INDICES */}
        {activeTab === 'clues' && (
          <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
            <div>
              <h2 className="text-lg font-bold tabular-nums">Indices ({clues.length})</h2>
              <p className="text-xs text-slate-400">
                Ordre global indépendant des balises : l&apos;Indice #01 est débloqué à la 1ère
                balise scannée par chaque équipe.
              </p>
              {beacons.length > clues.length && (
                <p className="text-xs text-amber-300 mt-1 tabular-nums">
                  {plural(beacons.length, 'balise')} pour {plural(clues.length, 'indice')} —
                  ajoute {plural(beacons.length - clues.length, 'indice')} pour couvrir tout le
                  parcours.
                </p>
              )}
            </div>

            <form onSubmit={handleCreateClue} className="flex gap-2">
              <input
                type="text"
                required
                value={newClueContent}
                onChange={(e) => setNewClueContent(e.target.value)}
                placeholder={`Texte de l'Indice #${String(clues.length + 1).padStart(2, '0')}…`}
                className="flex-1 min-h-[46px] px-3.5 rounded-xl bg-slate-950 border border-slate-800 text-sm focus:border-blue-500 outline-none"
              />
              <button
                type="submit"
                disabled={creatingClue}
                className="min-h-[46px] px-4 bg-orange-600 hover:bg-orange-500 disabled:opacity-50 rounded-xl text-xs font-bold transition inline-flex items-center gap-1.5 shrink-0"
              >
                <PlusIcon size={15} />
                {creatingClue ? '…' : 'Ajouter'}
              </button>
            </form>

            <div className="space-y-2.5">
              {clues.length === 0 ? (
                <p className="text-sm text-slate-400 text-center py-6">
                  Aucun indice configuré pour le moment.
                </p>
              ) : (
                clues.map((c, idx) => {
                  const isDirty = Boolean(dirtyClueIds[c.id]);
                  const padded = String(c.step_number).padStart(2, '0');
                  return (
                    <div
                      key={c.id}
                      className={`bg-slate-950 border rounded-xl p-3 space-y-2.5 transition ${
                        isDirty ? 'border-amber-500/70' : 'border-slate-800'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-extrabold uppercase tracking-wider text-orange-400 tabular-nums">
                            Indice #{padded}
                          </span>
                          {isDirty && (
                            <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-200 border border-amber-500/50">
                              Non enregistré
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => void handleReorderClue(c.id, 'up')}
                            aria-label="Monter l'indice"
                            className="min-h-[44px] min-w-[44px] bg-slate-900 hover:bg-slate-800 border border-slate-800 disabled:opacity-30 rounded-lg flex items-center justify-center"
                          >
                            <ChevronUpIcon size={15} />
                          </button>
                          <button
                            type="button"
                            disabled={idx === clues.length - 1}
                            onClick={() => void handleReorderClue(c.id, 'down')}
                            aria-label="Descendre l'indice"
                            className="min-h-[44px] min-w-[44px] bg-slate-900 hover:bg-slate-800 border border-slate-800 disabled:opacity-30 rounded-lg flex items-center justify-center"
                          >
                            <ChevronDownIcon size={15} />
                          </button>
                        </div>
                      </div>

                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          type="text"
                          value={clueEdits[c.id] ?? c.content}
                          onChange={(e) => {
                            const nextVal = e.target.value;
                            const changed = nextVal !== c.content;
                            if (changed) {
                              dirtyClueIdsRef.current.add(c.id);
                            } else {
                              dirtyClueIdsRef.current.delete(c.id);
                            }
                            setDirtyClueIds((prev) => ({ ...prev, [c.id]: changed }));
                            setClueEdits((prev) => ({ ...prev, [c.id]: nextVal }));
                          }}
                          className="flex-1 min-h-[44px] px-3 rounded-lg bg-slate-900 border border-slate-800 text-sm outline-none focus:border-blue-500"
                        />
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => void handleSaveClue(c.id, c.step_number)}
                            className={`min-h-[44px] px-3.5 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 transition ${
                              isDirty
                                ? 'bg-amber-600 hover:bg-amber-500 text-white'
                                : 'bg-slate-800 hover:bg-slate-700 text-slate-200'
                            }`}
                          >
                            <SaveIcon size={14} /> Enregistrer
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteClue(c)}
                            aria-label={`Supprimer l'indice ${padded}`}
                            className="min-h-[44px] min-w-[44px] bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 text-red-300 rounded-xl flex items-center justify-center"
                          >
                            <TrashIcon size={14} />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </section>
        )}

        {/* ONGLET 4 : ÉQUIPES DU JEU & ÉQUIPES DE TEST */}
        {activeTab === 'teams' && (
          <div className="space-y-5">
            {/* Section 1 : Équipes du jeu */}
            <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-bold tabular-nums">
                    Équipes du jeu ({gameTeams.length})
                  </h2>
                  <p className="text-xs text-slate-400">
                    Ouvre une fiche équipe pour réinitialiser sa progression ou la supprimer.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={
                    generatingRoutes ||
                    beacons.length === 0 ||
                    gameTeams.length === 0 ||
                    !canGenerateRoutes
                  }
                  onClick={() => void handleGenerateRoutes()}
                  title={
                    !canGenerateRoutes
                      ? 'Désactivé pendant une partie en cours ou lorsque des scans existent déjà.'
                      : undefined
                  }
                  className="min-h-[46px] px-4 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 rounded-xl text-xs sm:text-sm font-bold transition inline-flex items-center justify-center gap-2 shrink-0"
                >
                  <ShuffleIcon size={16} />
                  {generatingRoutes
                    ? 'Génération…'
                    : 'Générer liste unique pour chaque équipe'}
                </button>
              </div>

              {!canGenerateRoutes && (
                <p className="text-xs text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-xl px-3.5 py-2.5 flex items-center gap-2 tabular-nums">
                  <LockIcon size={14} className="shrink-0 text-amber-400" />
                  <span>
                    Régénération verrouillée (
                    {gameState.status === 'running'
                      ? 'partie en cours'
                      : plural(scansCount, 'scan enregistré', 'scans enregistrés')}
                    ). Utilise la Zone danger (Suivi Live) pour réinitialiser la partie.
                  </span>
                </p>
              )}

              {startDistribution.length > 0 && (
                <div className="text-xs text-slate-300 bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 tabular-nums">
                  <span className="font-bold text-slate-200">Départs :</span>{' '}
                  {startDistribution.map((s) => `${s.name} (${s.count})`).join(', ')}
                </div>
              )}

              <div className="bg-slate-950 border border-slate-800 rounded-xl divide-y divide-slate-800 overflow-hidden">
                {gameTeams.length === 0 ? (
                  <p className="p-6 text-sm text-slate-400 text-center">
                    Aucune équipe du jeu inscrite pour le moment.
                  </p>
                ) : (
                  gameTeams.map((t, idx) => {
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
                        className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="flex items-start gap-3 min-w-0">
                          <span className="text-[11px] font-bold px-2 py-0.5 rounded-md border bg-slate-900 text-slate-400 border-slate-700 tabular-nums shrink-0 mt-0.5">
                            #{idx + 1}
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <Link
                                href={`/admin/teams/${t.id}`}
                                className="font-bold text-sm text-white hover:text-blue-400 inline-flex items-center gap-1 transition"
                              >
                                <span className="truncate">{t.name}</span>
                                <ChevronRightIcon size={14} className="text-slate-500" />
                              </Link>
                              {teamAlerts.length > 0 && (
                                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-500/40 text-amber-300 tabular-nums">
                                  {plural(teamAlerts.length, 'alerte GPS', 'alertes GPS')}
                                </span>
                              )}
                            </div>
                            {activeBeaconName && (
                              <p className="text-xs text-slate-400 mt-0.5">
                                Cible :{' '}
                                <span className="text-orange-300 font-medium">
                                  {activeBeaconName}
                                </span>
                              </p>
                            )}
                            <p className="text-[11px] text-slate-500 tabular-nums mt-0.5">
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
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <span
                            className={`text-xs font-bold px-2.5 py-1 rounded-lg border tabular-nums ${
                              total === 0
                                ? 'bg-slate-900 border-slate-700 text-slate-400'
                                : isDone
                                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                                  : 'bg-blue-500/15 border-blue-500/40 text-blue-300'
                            }`}
                          >
                            {total === 0
                              ? 'Sans parcours'
                              : `${t.current_step} / ${total}`}
                          </span>

                          {total === 0 && (
                            <button
                              type="button"
                              disabled={beacons.length === 0 || assigningTeamId === t.id}
                              onClick={() => void handleAssignSingleTeamRoute(t)}
                              className="min-h-[44px] px-3 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white rounded-xl text-xs font-bold transition inline-flex items-center gap-1.5"
                            >
                              <ShuffleIcon size={14} />
                              {assigningTeamId === t.id ? 'Génération…' : 'Attribuer parcours'}
                            </button>
                          )}

                          {total > 0 && t.current_step < total && (
                            <button
                              type="button"
                              disabled={advancingTeamId === t.id}
                              onClick={() => void handleForceAdvanceStep(t, activeBeaconName)}
                              className="min-h-[44px] px-3 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold transition inline-flex items-center gap-1.5"
                            >
                              <SkipForwardIcon size={14} />
                              {advancingTeamId === t.id ? '…' : "Valider l'étape"}
                            </button>
                          )}

                          <button
                            type="button"
                            disabled={togglingTeamTestId === t.id}
                            onClick={() => void handleToggleTeamIsTest(t)}
                            className="min-h-[44px] px-3 rounded-xl text-xs font-semibold border transition disabled:opacity-50 bg-slate-900 border-slate-700 text-slate-300 hover:bg-indigo-600/20 hover:border-indigo-400/50 hover:text-indigo-200"
                          >
                            {togglingTeamTestId === t.id ? '…' : 'Passer en test'}
                          </button>

                          <Link
                            href={`/admin/teams/${t.id}`}
                            className="min-h-[44px] px-3 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-xs font-semibold inline-flex items-center gap-1"
                          >
                            Fiche <ChevronRightIcon size={14} />
                          </Link>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </section>

            {/* Section 2 : Équipes de test (hors classement & hors salle d'attente) */}
            <section className="bg-slate-900 border border-indigo-500/35 rounded-2xl p-4 sm:p-5 space-y-4">
              <div>
                <h2 className="text-lg font-bold text-indigo-100 tabular-nums">
                  Équipes de test ({testTeams.length})
                </h2>
                <p className="text-xs text-indigo-200/75 mt-0.5">
                  Hors classement, hors salle d&apos;attente et exclues des compteurs du live. Elles
                  accèdent à la carte et aux scans même avant le top départ.
                </p>
              </div>

              <div className="bg-slate-950 border border-indigo-500/25 rounded-xl divide-y divide-slate-800 overflow-hidden">
                {testTeams.length === 0 ? (
                  <p className="p-5 text-sm text-slate-400 text-center">
                    Aucune équipe de test. Utilise « Passer en test » sur une équipe ci-dessus pour
                    tester le parcours avant le départ.
                  </p>
                ) : (
                  testTeams.map((t) => {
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
                        className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="flex items-start gap-3 min-w-0">
                          <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-md border bg-indigo-500/20 text-indigo-200 border-indigo-400/40 shrink-0 mt-0.5">
                            Test
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <Link
                                href={`/admin/teams/${t.id}`}
                                className="font-bold text-sm text-white hover:text-indigo-300 inline-flex items-center gap-1 transition"
                              >
                                <span className="truncate">{t.name}</span>
                                <ChevronRightIcon size={14} className="text-slate-500" />
                              </Link>
                              {teamAlerts.length > 0 && (
                                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-500/40 text-amber-300 tabular-nums">
                                  {plural(teamAlerts.length, 'alerte GPS', 'alertes GPS')}
                                </span>
                              )}
                            </div>
                            {activeBeaconName && (
                              <p className="text-xs text-slate-400 mt-0.5">
                                Cible :{' '}
                                <span className="text-orange-300 font-medium">
                                  {activeBeaconName}
                                </span>
                              </p>
                            )}
                            <p className="text-[11px] text-slate-500 tabular-nums mt-0.5">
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
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <span
                            className={`text-xs font-bold px-2.5 py-1 rounded-lg border tabular-nums ${
                              total === 0
                                ? 'bg-slate-900 border-slate-700 text-slate-400'
                                : isDone
                                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                                  : 'bg-indigo-500/15 border-indigo-400/40 text-indigo-200'
                            }`}
                          >
                            {total === 0
                              ? 'Sans parcours'
                              : `${t.current_step} / ${total}`}
                          </span>

                          {total === 0 && (
                            <button
                              type="button"
                              disabled={beacons.length === 0 || assigningTeamId === t.id}
                              onClick={() => void handleAssignSingleTeamRoute(t)}
                              className="min-h-[44px] px-3 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white rounded-xl text-xs font-bold transition inline-flex items-center gap-1.5"
                            >
                              <ShuffleIcon size={14} />
                              {assigningTeamId === t.id ? 'Génération…' : 'Attribuer parcours'}
                            </button>
                          )}

                          {total > 0 && t.current_step < total && (
                            <button
                              type="button"
                              disabled={advancingTeamId === t.id}
                              onClick={() => void handleForceAdvanceStep(t, activeBeaconName)}
                              className="min-h-[44px] px-3 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold transition inline-flex items-center gap-1.5"
                            >
                              <SkipForwardIcon size={14} />
                              {advancingTeamId === t.id ? '…' : "Valider l'étape"}
                            </button>
                          )}

                          <button
                            type="button"
                            disabled={togglingTeamTestId === t.id}
                            onClick={() => void handleToggleTeamIsTest(t)}
                            className="min-h-[44px] px-3 rounded-xl text-xs font-semibold border transition disabled:opacity-50 bg-indigo-600/25 border-indigo-400/50 text-indigo-200 hover:bg-indigo-600/35"
                          >
                            {togglingTeamTestId === t.id ? '…' : 'Remettre dans le jeu'}
                          </button>

                          <Link
                            href={`/admin/teams/${t.id}`}
                            className="min-h-[44px] px-3 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-xs font-semibold inline-flex items-center gap-1"
                          >
                            Fiche <ChevronRightIcon size={14} />
                          </Link>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </section>
          </div>
        )}
      </main>

      {/* Modale Zone Danger : confirmation par saisie RESET */}
      {showResetModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="reset-dialog-title"
          className="fixed inset-0 z-[80] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="bg-slate-900 border border-red-500/40 rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-red-500/15 border border-red-500/40 text-red-400 flex items-center justify-center shrink-0">
                <ShieldAlertIcon size={20} />
              </div>
              <div>
                <h3 id="reset-dialog-title" className="text-lg font-extrabold text-white">
                  Réinitialiser toute la partie
                </h3>
                <p className="text-xs text-slate-300 mt-1 leading-relaxed">
                  Tous les scans seront supprimés et toutes les équipes reviendront à 0. Les
                  équipes, balises, indices et parcours sont conservés.
                </p>
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="reset-confirm-input"
                className="block text-xs font-bold text-slate-300"
              >
                Tape <span className="font-mono text-red-300">RESET</span> pour confirmer :
              </label>
              <input
                id="reset-confirm-input"
                type="text"
                autoComplete="off"
                value={resetConfirmText}
                onChange={(e) => setResetConfirmText(e.target.value)}
                placeholder="RESET"
                className="w-full min-h-[46px] px-3.5 rounded-xl bg-slate-950 border border-slate-700 text-white font-mono text-sm focus:border-red-500 outline-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={resettingGame}
                onClick={() => setShowResetModal(false)}
                className="min-h-[46px] px-4 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-sm font-bold"
              >
                Annuler
              </button>
              <button
                type="button"
                disabled={resettingGame || resetConfirmText.trim().toUpperCase() !== 'RESET'}
                onClick={() => void handleResetGameConfirmed()}
                className="min-h-[46px] px-4 bg-red-600 hover:bg-red-500 disabled:opacity-40 text-white rounded-xl text-sm font-bold transition"
              >
                {resettingGame ? 'Réinitialisation…' : 'Confirmer RESET'}
              </button>
            </div>
          </div>
        </div>
      )}

      <AdminQrModal beacon={qrBeacon} onClose={() => setQrBeacon(null)} />
      <AdminQrPrintSheet
        open={showPrintSheet}
        beacons={beacons}
        onClose={() => setShowPrintSheet(false)}
      />
    </div>
  );
}
