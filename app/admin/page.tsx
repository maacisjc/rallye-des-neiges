'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import CseMirusLogo from '@/components/CseMirusLogo';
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
  FastForwardIcon,
  FlagIcon,
  LocateIcon,
  LockIcon,
  LogOutIcon,
  MapPinIcon,
  MegaphoneIcon,
  MoveIcon,
  PlusIcon,
  PrinterIcon,
  QrCodeIcon,
  RefreshIcon,
  SaveIcon,
  ShieldAlertIcon,
  ShuffleIcon,
  SkipForwardIcon,
  StarIcon,
  TicketIcon,
  TrashIcon,
  TrophyIcon,
  UsersIcon,
  XIcon,
} from '@/components/Icons';
import { formatDistance } from '@/lib/distance';
import { plural } from '@/lib/format';
import { detectRouteDirection } from '@/lib/routes';
import { formatDurationFR, formatTimeShortFR, getBeaconZoneStatus } from '@/lib/san-sicario';
import type {
  AdminBeacon,
  AdminClue,
  AdminGpsAlert,
  AdminTeam,
  ClueCategory,
  GamePhase,
  GameSettings,
  GameState,
} from '@/lib/types';

const AdminQrModal = dynamic(() => import('@/components/AdminQrModal'), {
  ssr: false,
});

const AdminQrPrintSheet = dynamic(() => import('@/components/AdminQrPrintSheet'), {
  ssr: false,
});

const AdminBeaconsMap = dynamic(() => import('@/components/AdminBeaconsMap'), {
  ssr: false,
  loading: () => (
    <div
      className="w-full h-[380px] sm:h-[460px] rounded-lg border border-white/[0.08] bg-[#111214] animate-pulse flex items-center justify-center text-sm font-medium text-neutral-400"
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

const GAME_PHASE_STEPS: Array<{
  value: GamePhase;
  label: string;
  shortLabel: string;
  activeClass: string;
}> = [
  {
    value: 'preparation',
    label: 'Préparation',
    shortLabel: 'Prép.',
    activeClass: 'bg-[#2A2D36] text-white border-white/25',
  },
  {
    value: 'lobby',
    label: 'Lobby ouvert',
    shortLabel: 'Lobby',
    activeClass: 'bg-amber-600 text-white border-amber-500',
  },
  {
    value: 'running',
    label: 'En course',
    shortLabel: 'Course',
    activeClass: 'bg-[#FF3B00] text-white border-[#FF3B00]',
  },
  {
    value: 'finished',
    label: 'Terminé',
    shortLabel: 'Fin',
    activeClass: 'bg-neutral-700 text-white border-neutral-500',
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
    phase: 'lobby',
    planned_start_time: null,
    planned_end_time: null,
    is_started: false,
    registrations_open: true,
    allow_reverse: true,
    broadcast_message: null,
    broadcast_updated_at: null,
    gps_penalty_minutes: 10,
    updated_at: null,
  });
  const [plannedStartInput, setPlannedStartInput] = useState('');
  const [plannedEndInput, setPlannedEndInput] = useState('');
  const [broadcastInput, setBroadcastInput] = useState('');
  const [gpsPenaltyInput, setGpsPenaltyInput] = useState('10');
  const [savingSettings, setSavingSettings] = useState(false);
  const [togglingTeamTestId, setTogglingTeamTestId] = useState<string | null>(null);
  const [updatingAlertId, setUpdatingAlertId] = useState<string | null>(null);
  const [customAlertPenalties, setCustomAlertPenalties] = useState<Record<string, string>>({});

  // Balises
  const [newBeaconName, setNewBeaconName] = useState('');
  const [newBeaconLat, setNewBeaconLat] = useState('');
  const [newBeaconLng, setNewBeaconLng] = useState('');
  const [newBeaconAlt, setNewBeaconAlt] = useState('');
  const [creatingBeacon, setCreatingBeacon] = useState(false);
  const [creatingArrival, setCreatingArrival] = useState(false);
  const [togglingStartId, setTogglingStartId] = useState<string | null>(null);
  const [reorderingBeaconId, setReorderingBeaconId] = useState<string | null>(null);
  const [gpsEdits, setGpsEdits] = useState<
    Record<string, { lat: string; lng: string; alt: string }>
  >({});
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
  const [newClueCategory, setNewClueCategory] = useState<ClueCategory>('detail');
  const [creatingClue, setCreatingClue] = useState(false);
  const [clueEdits, setClueEdits] = useState<Record<string, string>>({});
  const [clueCategoryEdits, setClueCategoryEdits] = useState<Record<string, ClueCategory>>({});
  const [dirtyClueIds, setDirtyClueIds] = useState<Record<string, boolean>>({});

  // Parcours, contrôle & modale danger RESET
  const [generatingRoutes, setGeneratingRoutes] = useState(false);
  const [assigningTeamId, setAssigningTeamId] = useState<string | null>(null);
  const [advancingTeamId, setAdvancingTeamId] = useState<string | null>(null);
  const [validatingArrivalTeamId, setValidatingArrivalTeamId] = useState<string | null>(null);
  const [skippingTeamId, setSkippingTeamId] = useState<string | null>(null);
  const [updatingGameStatus, setUpdatingGameStatus] = useState(false);
  const [showResetModal, setShowResetModal] = useState(false);
  const [resetConfirmText, setResetConfirmText] = useState('');
  const [resettingGame, setResettingGame] = useState(false);

  const dirtyGpsIdsRef = useRef<Set<string>>(new Set());
  const dirtyClueIdsRef = useRef<Set<string>>(new Set());
  const initializedAccordionRef = useRef(false);
  const plannedStartDirtyRef = useRef(false);
  const plannedEndDirtyRef = useRef(false);
  const broadcastDirtyRef = useRef(false);
  const gpsPenaltyDirtyRef = useRef(false);
  const beaconsMapAnchorRef = useRef<HTMLDivElement | null>(null);
  const newBeaconNameInputRef = useRef<HTMLInputElement | null>(null);
  const mapFocusSeqRef = useRef(0);
  const adminEtagRef = useRef<string | null>(null);
  const inFlightAdminFetchRef = useRef<Promise<void> | null>(null);

  const notify = useCallback(
    (text: string, tone: 'success' | 'warning' | 'error' | 'info' = 'info') => {
      setStatusMsg({ text, tone });
    },
    []
  );

  const fetchAdminData = useCallback(
    async (options?: { silent?: boolean }) => {
      const silent = options?.silent ?? false;
      if (inFlightAdminFetchRef.current && silent) {
        return inFlightAdminFetchRef.current;
      }
      if (!silent) setRefreshing(true);

      const task = (async () => {
        try {
          const headers: HeadersInit = {};
          if (silent && adminEtagRef.current) {
            headers['If-None-Match'] = adminEtagRef.current;
          }

          const res = await fetch('/api/admin', {
            cache: 'no-store',
            headers,
          });
          if (res.status === 304) {
            setAuthorized(true);
            return;
          }
          if (res.status === 401) {
            adminEtagRef.current = null;
            const authData = (await res.json().catch(() => ({}))) as {
              needsSetup?: boolean;
            };
            setAuthorized(false);
            if (typeof authData.needsSetup === 'boolean') {
              setNeedsSetup(authData.needsSetup);
            }
            return;
          }
          const nextEtag = res.headers.get('etag');
          if (nextEtag) adminEtagRef.current = nextEtag;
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
            if (!plannedEndDirtyRef.current) {
              setPlannedEndInput(toLocalDateTimeInput(loadedSettings.planned_end_time ?? null));
            }
            if (!broadcastDirtyRef.current) {
              setBroadcastInput(loadedSettings.broadcast_message ?? '');
            }
            if (!gpsPenaltyDirtyRef.current) {
              setGpsPenaltyInput(String(loadedSettings.gps_penalty_minutes ?? 10));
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
            const next: Record<string, { lat: string; lng: string; alt: string }> = {};
            for (const b of loadedBeacons) {
              if (dirtyGpsIdsRef.current.has(b.id) && prev[b.id]) {
                next[b.id] = prev[b.id];
              } else {
                next[b.id] = {
                  lat: b.latitude != null ? String(b.latitude) : '',
                  lng: b.longitude != null ? String(b.longitude) : '',
                  alt: b.altitude != null ? String(b.altitude) : '',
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

          setClueCategoryEdits((prev) => {
            const next: Record<string, ClueCategory> = {};
            for (const c of loadedClues) {
              if (dirtyClueIdsRef.current.has(c.id) && prev[c.id] !== undefined) {
                next[c.id] = prev[c.id];
              } else {
                next[c.id] = c.category === 'zone' ? 'zone' : 'detail';
              }
            }
            return next;
          });
        } catch {
          if (!silent) notify('Impossible de contacter le serveur.', 'error');
        } finally {
          setLoading(false);
          if (!silent) setRefreshing(false);
          inFlightAdminFetchRef.current = null;
        }
      })();

      inFlightAdminFetchRef.current = task;
      return task;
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

  // Auto-refresh léger (18s avec ETag 304) quand l'onglet est visible et en ligne
  useEffect(() => {
    if (!authorized || !autoRefresh || showPrintSheet || qrBeacon) return;
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      void fetchAdminData({ silent: true });
    }, AUTO_REFRESH_INTERVAL_MS);

    const onVisibilityChange = () => {
      if (
        document.visibilityState === 'visible' &&
        (typeof navigator === 'undefined' || navigator.onLine)
      ) {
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

  // --- CONTRÔLE GLOBAL DE LA PARTIE (CYCLE UNIFIÉ) ---
  const handleSetGamePhase = async (nextPhase: GamePhase, warnings?: string[]) => {
    if (nextPhase === 'running' && warnings && warnings.length > 0) {
      const ok = window.confirm(
        `Certains points de préparation ne sont pas verts :\n\n• ${warnings.join('\n• ')}\n\nLancer la course quand même ?`
      );
      if (!ok) return;
    }
    if (nextPhase === 'finished') {
      const ok = window.confirm(
        'Clôturer définitivement le rallye ? Les scans seront bloqués pour toutes les équipes.'
      );
      if (!ok) return;
    }

    setUpdatingGameStatus(true);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'set_game_phase', phase: nextPhase }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify(data.error || 'Impossible de changer la phase de la partie.', 'error');
        return;
      }
      if (data.gameState) {
        setGameState(data.gameState as GameState);
      }
      if (data.gameSettings) {
        setGameSettings((prev) => ({ ...prev, ...(data.gameSettings as Partial<GameSettings>) }));
      }
      const label = GAME_PHASE_STEPS.find((o) => o.value === nextPhase)?.label ?? nextPhase;
      notify(`Phase de la partie : ${label}.`, 'success');
      await fetchAdminData({ silent: true });
    } catch {
      notify('Erreur réseau lors du changement de phase.', 'error');
    } finally {
      setUpdatingGameStatus(false);
    }
  };

  const handleUpdateGameSettings = async (
    payload: {
      phase?: GamePhase;
      isStarted?: boolean;
      registrationsOpen?: boolean;
      plannedStartTime?: string | null;
      plannedEndTime?: string | null;
      allowReverse?: boolean;
      broadcastMessage?: string | null;
      gpsPenaltyMinutes?: number;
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
        notify(data.error || 'Impossible de mettre à jour les paramètres.', 'error');
        return;
      }
      if (data.gameSettings) {
        const nextSettings = data.gameSettings as GameSettings;
        setGameSettings(nextSettings);
        if ('plannedStartTime' in payload) {
          plannedStartDirtyRef.current = false;
          setPlannedStartInput(toLocalDateTimeInput(nextSettings.planned_start_time));
        }
        if ('plannedEndTime' in payload) {
          plannedEndDirtyRef.current = false;
          setPlannedEndInput(toLocalDateTimeInput(nextSettings.planned_end_time ?? null));
        }
        if ('broadcastMessage' in payload) {
          broadcastDirtyRef.current = false;
          setBroadcastInput(nextSettings.broadcast_message ?? '');
        }
        if ('gpsPenaltyMinutes' in payload) {
          gpsPenaltyDirtyRef.current = false;
          setGpsPenaltyInput(String(nextSettings.gps_penalty_minutes ?? 10));
        }
      }
      if (data.gameState) {
        setGameState(data.gameState as GameState);
      }
      notify(successMessage, 'success');
    } catch {
      notify('Erreur réseau lors de la mise à jour des paramètres.', 'error');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleConfirmGpsAlert = async (
    scanId: string,
    confirmed: boolean,
    customMinutes?: number
  ) => {
    const defaultPen = gameSettings.gps_penalty_minutes ?? 10;
    const appliedPenalty = confirmed
      ? Math.max(0, Math.min(180, Math.round(customMinutes ?? defaultPen)))
      : 0;
    setUpdatingAlertId(scanId);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'confirm_gps_alert',
          scanId,
          confirmed,
          penaltyMinutes: appliedPenalty,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify(data.error || 'Impossible de mettre à jour la pénalité GPS.', 'error');
        return;
      }
      notify(
        confirmed
          ? `Alerte GPS confirmée : +${data.penaltyMinutes} min ajoutées au chrono.`
          : 'Pénalité GPS annulée.',
        'success'
      );
      await fetchAdminData({ silent: true });
    } catch {
      notify('Erreur réseau lors de la mise à jour de l’alerte GPS.', 'error');
    } finally {
      setUpdatingAlertId(null);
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
          altitude: newBeaconAlt.trim() === '' ? null : Number(newBeaconAlt),
          isArrival: false,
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
      setNewBeaconAlt('');
      setMapMode({ type: 'view' });
      setSelectedBeaconId(data.beacon.id);
      setExpandedBeaconIds((prev) => ({ ...prev, [data.beacon.id]: true }));
      notify(`Balise « ${data.beacon.name} » ajoutée à la boucle.`, 'success');
      await fetchAdminData();
    } catch {
      notify('Erreur réseau lors de la création de la balise.', 'error');
    } finally {
      setCreatingBeacon(false);
    }
  };

  const handleCreateArrivalBeacon = async () => {
    setCreatingArrival(true);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create_beacon',
          name: 'Arrivée — Le Fût',
          isArrival: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify(data.error || 'Impossible de créer la balise Arrivée.', 'error');
        return;
      }
      setExpandedBeaconIds((prev) => ({ ...prev, [data.beacon.id]: true }));
      notify('Balise Arrivée (Fût) créée — cachée sur la carte joueur, scannable à tout moment.', 'success');
      await fetchAdminData();
    } catch {
      notify('Erreur réseau lors de la création de la balise Arrivée.', 'error');
    } finally {
      setCreatingArrival(false);
    }
  };

  const handleToggleStartPoint = async (beacon: AdminBeacon) => {
    setTogglingStartId(beacon.id);
    setStatusMsg(null);
    try {
      const nextVal = !beacon.is_start_point;
      const res = await fetch('/api/admin', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update_beacon',
          id: beacon.id,
          isStartPoint: nextVal,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify(data.error || 'Impossible de modifier le point de départ.', 'error');
        return;
      }
      notify(
        nextVal
          ? `« ${beacon.name} » marquée comme point de départ de secteur.`
          : `« ${beacon.name} » retirée des points de départ.`,
        'success'
      );
      await fetchAdminData({ silent: true });
    } catch {
      notify('Erreur réseau lors de la modification du point de départ.', 'error');
    } finally {
      setTogglingStartId(null);
    }
  };

  const handleReorderBeacon = async (beaconId: string, direction: 'up' | 'down') => {
    setReorderingBeaconId(beaconId);
    try {
      const res = await fetch('/api/admin', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'reorder_beacon',
          id: beaconId,
          direction,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify(data.error || 'Réordonnancement de la boucle impossible.', 'error');
        return;
      }
      notify('Ordre de la boucle mis à jour.', 'success');
      await fetchAdminData({ silent: true });
    } catch {
      notify('Erreur réseau lors du réordonnancement de la boucle.', 'error');
    } finally {
      setReorderingBeaconId(null);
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
      [beaconId]: { lat: String(lat), lng: String(lng), alt: prev[beaconId]?.alt ?? '' },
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
            alt: original.altitude != null ? String(original.altitude) : '',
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
    const coords = gpsEdits[beaconId] || { lat: '', lng: '', alt: '' };
    const latitude = coords.lat.trim() === '' ? null : Number(coords.lat);
    const longitude = coords.lng.trim() === '' ? null : Number(coords.lng);
    const altitude = coords.alt.trim() === '' ? null : Number(coords.alt);

    if (
      (latitude !== null && Number.isNaN(latitude)) ||
      (longitude !== null && Number.isNaN(longitude)) ||
      (altitude !== null && Number.isNaN(altitude))
    ) {
      notify('Coordonnées GPS ou altitude invalides.', 'error');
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
          altitude,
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
        const altitude =
          typeof pos.coords.altitude === 'number' && Number.isFinite(pos.coords.altitude)
            ? Math.round(pos.coords.altitude)
            : beacon.altitude ?? null;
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
              altitude,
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
          category: newClueCategory,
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
    const category = clueCategoryEdits[clueId] ?? 'detail';
    if (!content) return;

    try {
      const res = await fetch('/api/admin', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update_clue',
          id: clueId,
          content,
          category,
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
        `Parcours en boucle générés pour ${plural(Number(data.teamsCount ?? 0), 'équipe')} sur ${plural(Number(data.beaconsCount ?? 0), 'balise')} (${data.flowsCount ?? 1} flux ${data.allowReverse ? 'horaire + anti-horaire' : 'horaire uniquement'}).`,
        'success'
      );
      await fetchAdminData();
    } catch {
      notify('Erreur réseau lors de la génération des parcours.', 'error');
    } finally {
      setGeneratingRoutes(false);
    }
  };

  const handleSkipBeacon = async (team: AdminTeam, activeBeaconName?: string) => {
    const targetLabel = activeBeaconName ? `« ${activeBeaconName} »` : 'la balise actuelle';
    if (
      !window.confirm(
        `Remontée fermée : déplacer ${targetLabel} en fin de parcours pour « ${team.name} » ?\n\nAucun indice ne sera débloqué gratuitement.`
      )
    ) {
      return;
    }

    setSkippingTeamId(team.id);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'skip_current_beacon',
          teamId: team.id,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify(data.error || 'Déplacement impossible.', 'error');
        return;
      }
      notify(
        `« ${data.skippedBeaconName} » reportée en fin de parcours pour « ${team.name} » → nouvelle cible : ${data.nextBeaconName}.`,
        'success'
      );
      await fetchAdminData();
    } catch {
      notify('Erreur réseau lors du report de balise.', 'error');
    } finally {
      setSkippingTeamId(null);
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

  const handleForceValidateArrival = async (team: AdminTeam) => {
    if (
      !window.confirm(
        `Valider manuellement l'Arrivée (Fût) pour « ${team.name} » ?\n\nCela arrête immédiatement leur chrono sans pénalité (cas batterie morte / balise abîmée).`
      )
    ) {
      return;
    }

    setValidatingArrivalTeamId(team.id);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'force_validate_arrival',
          teamId: team.id,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify(data.error || "Impossible de valider manuellement l'Arrivée.", 'error');
        return;
      }
      notify(
        `Arrivée (${data.beaconName || 'Fût'}) validée manuellement pour « ${team.name} ».`,
        'success'
      );
      await fetchAdminData();
    } catch {
      notify("Erreur réseau lors de la validation d'Arrivée.", 'error');
    } finally {
      setValidatingArrivalTeamId(null);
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
      <div className="min-h-dvh bg-[#111214] text-neutral-300 flex items-center justify-center gap-2.5 text-sm font-semibold">
        <RefreshIcon size={18} className="animate-spin text-[#FF3B00]" />
        Vérification des droits organisateur…
      </div>
    );
  }

  // Écran de connexion direct /admin (Carbone sobre Mirus Cor)
  if (!authorized) {
    return (
      <div className="min-h-dvh bg-[#111214] text-white flex items-center justify-center px-4 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        <div className="max-w-sm w-full bg-[#181A1F] border border-white/[0.1] rounded-lg overflow-hidden shadow-2xl">
          <div className="h-[3px] bg-[#FF3B00]" aria-hidden="true" />
          <div className="p-6 space-y-5">
            <div className="flex items-center gap-3">
              <CseMirusLogo variant="admin" className="w-11 h-7 shrink-0" />
              <div>
                <h1 className="text-lg font-extrabold leading-tight flex items-center gap-1.5">
                  <LockIcon size={16} className="text-[#FF3B00]" />
                  {needsSetup ? 'Configuration Admin' : 'Admin'}
                </h1>
                <p className="text-xs text-neutral-400">Rallye des Neiges — San Sicario</p>
              </div>
            </div>

            {needsSetup && (
              <p className="text-xs text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-md p-3">
                Aucun mot de passe admin configuré en environnement : définis le mot de passe
                organisateur (6 caractères minimum).
              </p>
            )}

            <form onSubmit={handleAdminLogin} className="space-y-4">
              <div>
                <label
                  htmlFor="admin-password-input"
                  className="block text-xs font-bold uppercase tracking-wider text-neutral-400 mb-1.5"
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
                    className="w-full min-h-[48px] pl-4 pr-12 py-2.5 rounded-md bg-[#111214] border border-white/10 text-white text-base focus:border-[#FF3B00] outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowLoginPassword((v) => !v)}
                    aria-label={
                      showLoginPassword ? 'Masquer le mot de passe' : 'Afficher le mot de passe'
                    }
                    className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[44px] min-w-[44px] flex items-center justify-center text-neutral-400 hover:text-white rounded-md"
                  >
                    {showLoginPassword ? <EyeOffIcon size={18} /> : <EyeIcon size={18} />}
                  </button>
                </div>
              </div>

              {loginError && (
                <p
                  role="alert"
                  className="text-xs font-semibold text-red-300 bg-red-500/10 border border-red-500/30 rounded-md px-3 py-2"
                >
                  {loginError}
                </p>
              )}

              <button
                type="submit"
                disabled={submittingLogin}
                className="w-full min-h-[48px] bg-[#FF3B00] hover:bg-[#D93200] disabled:opacity-50 text-white rounded-md text-sm font-bold transition flex items-center justify-center gap-2"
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
      </div>
    );
  }

  const gameTeams = teams.filter((t) => !t.is_test);
  const testTeams = teams.filter((t) => Boolean(t.is_test));
  const testTeamIds = new Set(testTeams.map((t) => t.id));
  const gameGpsAlerts = gpsAlerts.filter((a) => !testTeamIds.has(a.team_id));
  const testGpsAlerts = gpsAlerts.filter((a) => testTeamIds.has(a.team_id));

  const courseBeacons = beacons.filter((b) => !b.is_arrival);
  const arrivalBeacon = beacons.find((b) => Boolean(b.is_arrival)) ?? null;
  const startPointsCount = courseBeacons.filter((b) => Boolean(b.is_start_point)).length;
  const unassignedGameTeamsCount = gameTeams.filter(
    (t) => !Array.isArray(t.beacon_order) || t.beacon_order.length === 0
  ).length;
  const missingGpsCourseBeacons = courseBeacons.filter(
    (b) => !getBeaconZoneStatus(b.latitude, b.longitude).hasCoords
  ).length;

  const outOfZoneCount = courseBeacons.filter((b) => {
    const z = getBeaconZoneStatus(b.latitude, b.longitude);
    return z.hasCoords && !z.inZone;
  }).length;

  const currentPhase: GamePhase =
    gameSettings.phase ??
    (gameState.status === 'finished'
      ? 'finished'
      : gameSettings.is_started || gameState.status === 'running'
        ? 'running'
        : gameSettings.registrations_open
          ? 'lobby'
          : 'preparation');

  const canGenerateRoutes = currentPhase !== 'running' && scansCount === 0;
  const orderedCourseIds = courseBeacons.map((b) => b.id);

  const startDistribution = courseBeacons
    .map((b) => {
      const startingTeams = gameTeams.filter(
        (t) => Array.isArray(t.beacon_order) && t.beacon_order[0] === b.id
      );
      let cw = 0;
      let ccw = 0;
      for (const t of startingTeams) {
        const dir = detectRouteDirection(orderedCourseIds, t.beacon_order);
        if (dir === -1) ccw += 1;
        else cw += 1;
      }
      return { id: b.id, name: b.name, count: startingTeams.length, cw, ccw };
    })
    .filter((item) => item.count > 0);

  const arrivedTeamsCount = gameTeams.filter((t) => Boolean(t.finished_at)).length;

  const readinessChecks: Array<{
    id: string;
    label: string;
    detail: string;
    ok: boolean;
    severity: 'critical' | 'warning';
    tab?: AdminTab;
  }> = [
    {
      id: 'arrival',
      label: 'Balise Arrivée (Fût) créée',
      detail: arrivalBeacon ? arrivalBeacon.name : 'Manquante (onglet Balises)',
      ok: Boolean(arrivalBeacon),
      severity: 'critical',
      tab: 'beacons',
    },
    {
      id: 'gps',
      label: 'Balises de parcours avec GPS en zone San Sicario',
      detail:
        courseBeacons.length === 0
          ? 'Aucune balise de parcours'
          : missingGpsCourseBeacons > 0 || outOfZoneCount > 0
            ? `${missingGpsCourseBeacons} sans GPS, ${outOfZoneCount} hors zone`
            : `${plural(courseBeacons.length, 'balise')} OK`,
      ok: courseBeacons.length > 0 && missingGpsCourseBeacons === 0 && outOfZoneCount === 0,
      severity: 'critical',
      tab: 'beacons',
    },
    {
      id: 'starts',
      label: '4 points de départ équitables sur la boucle',
      detail:
        startPointsCount === 4
          ? '4/4 départs sélectionnés'
          : `${startPointsCount}/4 sélectionnés (fallback auto sinon)`,
      ok: startPointsCount === 4 || (courseBeacons.length < 4 && startPointsCount === courseBeacons.length && courseBeacons.length > 0),
      severity: 'warning',
      tab: 'beacons',
    },
    {
      id: 'clues',
      label: "Nombre d'indices ≥ balises de parcours",
      detail: `${clues.length} indices / ${courseBeacons.length} balises`,
      ok: courseBeacons.length > 0 && clues.length >= courseBeacons.length,
      severity: 'critical',
      tab: 'clues',
    },
    {
      id: 'routes',
      label: 'Toutes les équipes du jeu ont un parcours',
      detail:
        gameTeams.length === 0
          ? 'Aucune équipe inscrite'
          : unassignedGameTeamsCount === 0
            ? `${plural(gameTeams.length, 'équipe prête', 'équipes prêtes')}`
            : `${plural(unassignedGameTeamsCount, 'équipe')} sans parcours`,
      ok: gameTeams.length > 0 && unassignedGameTeamsCount === 0,
      severity: 'critical',
      tab: 'teams',
    },
    {
      id: 'clean_scans',
      label: "Aucun scan d'équipe du jeu avant départ",
      detail: scansCount === 0 ? '0 scan' : `${plural(scansCount, 'scan')} présent(s)`,
      ok: scansCount === 0,
      severity: 'critical',
    },
    {
      id: 'test_team',
      label: 'Scan de vérification effectué (équipe test)',
      detail: testScansCount > 0 ? `${plural(testScansCount, 'scan test', 'scans test')}` : 'Non testé',
      ok: testScansCount > 0,
      severity: 'warning',
      tab: 'teams',
    },
    {
      id: 'schedule',
      label: 'Horaires (départ & fin prévus) renseignés',
      detail:
        gameSettings.planned_start_time && gameSettings.planned_end_time
          ? `${formatTimeShortFR(gameSettings.planned_start_time)} → ${formatTimeShortFR(gameSettings.planned_end_time)}`
          : 'Optionnel mais recommandé',
      ok: Boolean(gameSettings.planned_start_time && gameSettings.planned_end_time),
      severity: 'warning',
    },
  ];

  const criticalReadinessWarnings = readinessChecks
    .filter((c) => c.severity === 'critical' && !c.ok)
    .map((c) => `${c.label} (${c.detail})`);

  const tabs: Array<{
    id: AdminTab;
    label: string;
    badge?: number;
    warnBadge?: number;
    icon: React.ReactNode;
  }> = [
    {
      id: 'live',
      label: 'Live',
      badge: gameGpsAlerts.length > 0 ? gameGpsAlerts.length : undefined,
      icon: <ActivityIcon size={15} />,
    },
    {
      id: 'beacons',
      label: 'Balises',
      badge: courseBeacons.length,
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
      warnBadge: unassignedGameTeamsCount > 0 ? unassignedGameTeamsCount : undefined,
      icon: <UsersIcon size={15} />,
    },
  ];

  const activePhasePill =
    currentPhase === 'running'
      ? { label: 'En course', cls: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30' }
      : currentPhase === 'lobby'
        ? { label: 'Lobby', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' }
        : currentPhase === 'finished'
          ? { label: 'Terminé', cls: 'bg-white/10 text-neutral-300 border-white/15' }
          : { label: 'Préparation', cls: 'bg-white/10 text-neutral-300 border-white/15' };

  return (
    <div className="min-h-dvh bg-[#111214] text-[#F3F4F6] pb-[max(4rem,env(safe-area-inset-bottom))] print:min-h-0 print:bg-white print:pb-0">
      {/* Header sticky sobre Carbone + filet Mirus Vermillon 3px */}
      <header
        className={`sticky top-0 z-40 w-full bg-[#16181C] border-b border-white/[0.08] pt-[env(safe-area-inset-top)] ${
          showPrintSheet ? 'print:hidden' : ''
        }`}
      >
        <div className="h-[3px] bg-[#FF3B00]" aria-hidden="true" />
        <div className="max-w-3xl mx-auto px-4 pt-3 space-y-2.5 pb-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <CseMirusLogo variant="admin" className="w-10 h-6 shrink-0" />
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h1 className="font-extrabold text-sm sm:text-base text-white truncate inline-flex items-center gap-1.5">
                    <span>Admin</span>
                    <button
                      type="button"
                      onClick={() => setAutoRefresh((v) => !v)}
                      aria-label={autoRefresh ? 'Mettre en pause le suivi' : 'Reprendre le suivi'}
                      className="sm:hidden inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full"
                    >
                      <span
                        className={`h-2 w-2 rounded-full ${
                          autoRefresh ? 'bg-emerald-400 animate-pulse' : 'bg-neutral-500'
                        }`}
                      />
                    </button>
                  </h1>
                  <span
                    className={`hidden sm:inline-flex items-center px-2 py-0.5 rounded text-[11px] font-mono font-semibold border ${activePhasePill.cls}`}
                  >
                    ● {activePhasePill.label}
                  </span>
                </div>
                <p className="text-[11px] text-neutral-400 tabular-nums">
                  {plural(courseBeacons.length, 'balise')} • {plural(clues.length, 'indice')} •{' '}
                  {plural(gameTeams.length, 'équipe')}
                  {testTeams.length > 0 && (
                    <span className="text-indigo-300"> (+{testTeams.length} test)</span>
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
                className={`hidden sm:flex min-h-[44px] px-2.5 rounded-md text-[11px] font-bold border transition items-center gap-1.5 ${
                  autoRefresh
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                    : 'bg-[#1E2026] text-neutral-400 border-white/10'
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    autoRefresh ? 'bg-emerald-400 animate-pulse' : 'bg-neutral-500'
                  }`}
                />
                <span className="tabular-nums">{autoRefresh ? 'Live 18s' : 'Pause'}</span>
              </button>
              <button
                type="button"
                disabled={refreshing}
                onClick={() => void fetchAdminData()}
                aria-label="Rafraîchir les données"
                className="min-h-[44px] min-w-[44px] px-2.5 bg-[#1E2026] hover:bg-[#272A32] border border-white/10 disabled:opacity-60 rounded-md flex items-center justify-center text-neutral-200 transition"
              >
                <RefreshIcon size={16} className={refreshing ? 'animate-spin' : ''} />
              </button>
              <button
                type="button"
                onClick={() => void handleAdminLogout()}
                aria-label="Quitter l'admin"
                title="Quitter"
                className="min-h-[44px] min-w-[44px] px-2.5 bg-[#1E2026] hover:bg-red-500/20 border border-white/10 text-neutral-400 hover:text-red-300 rounded-md flex items-center justify-center transition"
              >
                <LogOutIcon size={16} />
              </button>
            </div>
          </div>

          {/* Onglets de navigation sobres */}
          <nav aria-label="Sections administration" className="grid grid-cols-4 gap-1">
            {tabs.map((tab) => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`relative min-h-[44px] px-1 sm:px-2 rounded-md text-[11px] sm:text-xs font-bold border transition flex items-center justify-center gap-1 whitespace-nowrap ${
                    isActive
                      ? 'bg-[#FF3B00] text-white border-[#FF3B00]'
                      : 'bg-[#111214] text-neutral-400 border-white/[0.08] hover:text-white hover:border-white/20'
                  }`}
                >
                  <span className="shrink-0">{tab.icon}</span>
                  <span>{tab.label}</span>
                  {tab.warnBadge !== undefined ? (
                    <span
                      title={`${plural(tab.warnBadge, 'équipe')} sans parcours`}
                      className="inline-flex px-1.5 py-0.5 rounded text-[10px] font-extrabold tabular-nums bg-amber-500 text-[#0E0E0E]"
                    >
                      !{tab.warnBadge}
                    </span>
                  ) : (
                    tab.badge !== undefined && (
                      <span
                        className={`hidden sm:inline-flex px-1.5 py-0.5 rounded text-[10px] font-bold tabular-nums ${
                          tab.id === 'live' && gameGpsAlerts.length > 0
                            ? isActive
                              ? 'bg-black/25 text-white'
                              : 'bg-[#FF3B00]/20 text-[#FF7A52]'
                            : isActive
                              ? 'bg-white/20 text-white'
                              : 'bg-white/[0.08] text-neutral-300'
                        }`}
                      >
                        {tab.badge}
                      </span>
                    )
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
                    : 'bg-[#181A1F] border-white/[0.12] text-slate-200'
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
              <div className="bg-[#181A1F] border border-white/[0.08] rounded-2xl p-3.5">
                <p className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
                  Équipes
                </p>
                <p className="text-2xl font-extrabold text-white mt-1 tabular-nums">
                  {gameTeams.length}
                </p>
                {unassignedGameTeamsCount > 0 ? (
                  <p className="text-[10px] text-amber-300 font-bold mt-0.5 tabular-nums">
                    {unassignedGameTeamsCount} sans parcours
                  </p>
                ) : testTeams.length > 0 ? (
                  <p className="text-[10px] text-indigo-300 font-medium mt-0.5 tabular-nums">
                    +{plural(testTeams.length, 'équipe test', 'équipes test')}
                  </p>
                ) : null}
              </div>
              <div className="bg-[#181A1F] border border-white/[0.08] rounded-2xl p-3.5">
                <p className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
                  Arrivées (Fût)
                </p>
                <p className="text-2xl font-extrabold text-emerald-400 mt-1 tabular-nums">
                  {arrivedTeamsCount}
                </p>
              </div>
              <div className="bg-[#181A1F] border border-white/[0.08] rounded-2xl p-3.5">
                <p className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
                  Scans validés
                </p>
                <p className="text-2xl font-extrabold text-[#FF7A52] mt-1 tabular-nums">
                  {scansCount}
                </p>
                {testScansCount > 0 && (
                  <p className="text-[10px] text-indigo-300 font-medium mt-0.5 tabular-nums">
                    +{plural(testScansCount, 'scan test', 'scans test')}
                  </p>
                )}
              </div>
              <div className="bg-[#181A1F] border border-white/[0.08] rounded-2xl p-3.5">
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

            {/* Panneau « Prêt à lancer ? » (visible avant le top départ) */}
            {(currentPhase === 'preparation' || currentPhase === 'lobby') && (
              <section className="bg-[#181A1F] border border-white/[0.08] rounded-2xl p-4 sm:p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-bold flex items-center gap-2">
                      <CheckCircleIcon
                        size={17}
                        className={
                          criticalReadinessWarnings.length === 0
                            ? 'text-emerald-400'
                            : 'text-amber-400'
                        }
                      />
                      Prêt à lancer ?
                    </h2>
                    <p className="text-xs text-slate-400 mt-0.5">
                      {criticalReadinessWarnings.length === 0
                        ? 'Tous les voyants critiques sont au vert.'
                        : `${plural(criticalReadinessWarnings.length, 'point critique', 'points critiques')} à vérifier avant le départ.`}
                    </p>
                  </div>
                  <span
                    className={`text-[11px] font-bold px-2.5 py-1 rounded-full border tabular-nums ${
                      criticalReadinessWarnings.length === 0
                        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                        : 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                    }`}
                  >
                    {readinessChecks.filter((c) => c.ok).length}/{readinessChecks.length}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {readinessChecks.map((check) => {
                    const icon = check.ok ? '✅' : check.severity === 'critical' ? '❌' : '⚠️';
                    return (
                      <div
                        key={check.id}
                        className={`rounded-xl px-3 py-2.5 border text-xs flex items-center justify-between gap-2 ${
                          check.ok
                            ? 'bg-[#111214]/80 border-white/[0.08] text-slate-300'
                            : check.severity === 'critical'
                              ? 'bg-red-950/30 border-red-500/35 text-red-200'
                              : 'bg-amber-950/25 border-amber-500/30 text-amber-200'
                        }`}
                      >
                        <div className="min-w-0">
                          <p className="font-bold leading-snug">
                            <span className="mr-1.5">{icon}</span>
                            {check.label}
                          </p>
                          <p className="text-[11px] opacity-80 mt-0.5 truncate">{check.detail}</p>
                        </div>
                        {!check.ok && check.tab && (
                          <button
                            type="button"
                            onClick={() => setActiveTab(check.tab!)}
                            className="shrink-0 px-2.5 py-1.5 rounded-lg bg-[#23252C] hover:bg-[#2F323B] text-white text-[11px] font-bold"
                          >
                            Corriger
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* CYCLE DE VIE UNIFIÉ : Préparation → Lobby ouvert → En course → Terminé */}
            <section className="bg-[#181A1F] border border-white/[0.08] rounded-2xl p-4 sm:p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold flex items-center gap-2">
                    <FlagIcon size={17} className="text-[#FF7A52]" />
                    Pilotage de la partie
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Enchaînement unique : Préparation → Lobby ouvert → En course → Terminé.
                  </p>
                </div>
                <Link
                  href="/lobby?preview=1"
                  className="min-h-[36px] px-3 rounded-lg bg-[#23252C] hover:bg-[#2F323B] border border-white/[0.12] text-[11px] font-semibold text-slate-200 inline-flex items-center gap-1.5"
                >
                  <EyeIcon size={14} /> Aperçu lobby
                </Link>
              </div>

              {/* Stepper 4 étapes */}
              <div className="grid grid-cols-4 gap-1.5">
                {GAME_PHASE_STEPS.map((step, idx) => {
                  const isActive = currentPhase === step.value;
                  return (
                    <button
                      key={step.value}
                      type="button"
                      disabled={updatingGameStatus}
                      onClick={() =>
                        void handleSetGamePhase(
                          step.value,
                          step.value === 'running' ? criticalReadinessWarnings : undefined
                        )
                      }
                      className={`min-h-[46px] px-2 rounded-xl text-[11px] sm:text-xs font-bold border transition disabled:opacity-50 flex flex-col items-center justify-center ${
                        isActive
                          ? step.activeClass
                          : 'bg-[#111214] border-white/[0.08] text-slate-400 hover:text-white hover:border-slate-600'
                      }`}
                    >
                      <span className="text-[9px] opacity-75 tabular-nums">{idx + 1}/4</span>
                      <span className="sm:hidden">{step.shortLabel}</span>
                      <span className="hidden sm:inline">{step.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* Bouton d'action principal vers l'étape suivante + override inscriptions */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {currentPhase === 'preparation' && (
                  <button
                    type="button"
                    disabled={updatingGameStatus}
                    onClick={() => void handleSetGamePhase('lobby')}
                    className="min-h-[48px] px-4 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-60 text-white text-sm font-bold transition flex items-center justify-center gap-2"
                  >
                    <ClockIcon size={16} />
                    Ouvrir le lobby &amp; inscriptions
                  </button>
                )}
                {currentPhase === 'lobby' && (
                  <button
                    type="button"
                    disabled={updatingGameStatus}
                    onClick={() => void handleSetGamePhase('running', criticalReadinessWarnings)}
                    className="min-h-[48px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-sm font-bold transition flex items-center justify-center gap-2"
                  >
                    <FlagIcon size={16} />
                    {criticalReadinessWarnings.length === 0
                      ? 'Lancer la course maintenant'
                      : 'Lancer la course (vérifier)'}
                  </button>
                )}
                {currentPhase === 'running' && (
                  <button
                    type="button"
                    disabled={updatingGameStatus}
                    onClick={() => void handleSetGamePhase('finished')}
                    className="min-h-[48px] px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white text-sm font-bold transition flex items-center justify-center gap-2"
                  >
                    <TrophyIcon size={16} />
                    Clôturer le rallye (Terminé)
                  </button>
                )}
                {currentPhase === 'finished' && (
                  <div className="min-h-[48px] px-4 rounded-xl bg-[#23252C] border border-white/[0.12] text-slate-200 text-sm font-bold flex items-center justify-center gap-2">
                    <TrophyIcon size={16} className="text-amber-400" />
                    Rallye clôturé
                  </div>
                )}

                <button
                  type="button"
                  disabled={savingSettings}
                  onClick={() => {
                    const nextOpen = !gameSettings.registrations_open;
                    void handleUpdateGameSettings(
                      { registrationsOpen: nextOpen },
                      nextOpen
                        ? 'Inscriptions rouvertes.'
                        : 'Inscriptions fermées.'
                    );
                  }}
                  className={`min-h-[48px] px-4 rounded-xl border text-sm font-bold transition disabled:opacity-60 flex items-center justify-center gap-2 ${
                    gameSettings.registrations_open
                      ? 'bg-[#111214] border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10'
                      : 'bg-red-500/10 border-red-500/40 text-red-200 hover:bg-red-500/20'
                  }`}
                >
                  <LockIcon size={15} />
                  {gameSettings.registrations_open
                    ? 'Inscriptions ouvertes'
                    : 'Inscriptions fermées'}
                </button>
              </div>

              {/* Horaires (départ & fin) + Pénalité GPS */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="bg-[#111214] border border-white/[0.08] rounded-xl p-3 space-y-2">
                  <label
                    htmlFor="planned-start-input"
                    className="block text-[11px] uppercase tracking-wider font-semibold text-slate-400"
                  >
                    Départ prévu (indicatif)
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      id="planned-start-input"
                      type="datetime-local"
                      value={plannedStartInput}
                      onChange={(e) => {
                        plannedStartDirtyRef.current = true;
                        setPlannedStartInput(e.target.value);
                      }}
                      className="flex-1 min-w-0 min-h-[44px] px-2.5 rounded-lg bg-[#181A1F] border border-white/[0.08] text-xs text-white outline-none focus:border-[#FF3B00]"
                    />
                    <button
                      type="button"
                      disabled={savingSettings}
                      onClick={() => {
                        const iso = plannedStartInput
                          ? fromLocalDateTimeInput(plannedStartInput)
                          : null;
                        if (plannedStartInput && !iso) {
                          notify('Heure de départ invalide.', 'error');
                          return;
                        }
                        void handleUpdateGameSettings(
                          { plannedStartTime: iso },
                          iso ? 'Heure de départ mise à jour.' : 'Heure de départ effacée.'
                        );
                      }}
                      aria-label="Enregistrer heure de départ"
                      className="min-h-[44px] min-w-[44px] px-3 rounded-lg bg-[#FF3B00] hover:bg-[#D93200] disabled:opacity-60 text-xs font-bold shrink-0 inline-flex items-center justify-center"
                    >
                      <SaveIcon size={14} />
                    </button>
                  </div>
                </div>

                <div className="bg-[#111214] border border-white/[0.08] rounded-xl p-3 space-y-2">
                  <label
                    htmlFor="planned-end-input"
                    className="block text-[11px] uppercase tracking-wider font-semibold text-slate-400"
                  >
                    Heure de fin prévue (affichée en jeu)
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      id="planned-end-input"
                      type="datetime-local"
                      value={plannedEndInput}
                      onChange={(e) => {
                        plannedEndDirtyRef.current = true;
                        setPlannedEndInput(e.target.value);
                      }}
                      className="flex-1 min-w-0 min-h-[44px] px-2.5 rounded-lg bg-[#181A1F] border border-white/[0.08] text-xs text-white outline-none focus:border-[#FF3B00]"
                    />
                    <button
                      type="button"
                      disabled={savingSettings}
                      onClick={() => {
                        const iso = plannedEndInput
                          ? fromLocalDateTimeInput(plannedEndInput)
                          : null;
                        if (plannedEndInput && !iso) {
                          notify('Heure de fin invalide.', 'error');
                          return;
                        }
                        void handleUpdateGameSettings(
                          { plannedEndTime: iso },
                          iso ? 'Heure de fin mise à jour.' : 'Heure de fin effacée.'
                        );
                      }}
                      aria-label="Enregistrer heure de fin"
                      className="min-h-[44px] min-w-[44px] px-3 rounded-lg bg-[#FF3B00] hover:bg-[#D93200] disabled:opacity-60 text-xs font-bold shrink-0 inline-flex items-center justify-center"
                    >
                      <SaveIcon size={14} />
                    </button>
                  </div>
                </div>
              </div>

              <div className="bg-[#111214] border border-white/[0.08] rounded-xl p-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <label
                    htmlFor="gps-penalty-input"
                    className="block text-[11px] uppercase tracking-wider font-semibold text-slate-400"
                  >
                    Pénalité GPS par défaut (minutes)
                  </label>
                  <p className="text-[11px] text-slate-500">
                    Appliquée uniquement si tu confirmes une alerte GPS (0 pénalité sur aide manuelle).
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    id="gps-penalty-input"
                    type="number"
                    min={0}
                    max={180}
                    value={gpsPenaltyInput}
                    onChange={(e) => {
                      gpsPenaltyDirtyRef.current = true;
                      setGpsPenaltyInput(e.target.value);
                    }}
                    className="w-20 min-h-[44px] px-2.5 rounded-lg bg-[#181A1F] border border-white/[0.08] text-sm font-mono text-white text-center outline-none focus:border-[#FF3B00]"
                  />
                  <button
                    type="button"
                    disabled={savingSettings}
                    onClick={() => {
                      const mins = Number(gpsPenaltyInput);
                      if (!Number.isInteger(mins) || mins < 0 || mins > 180) {
                        notify('Saisis un entier entre 0 et 180 minutes.', 'error');
                        return;
                      }
                      void handleUpdateGameSettings(
                        { gpsPenaltyMinutes: mins },
                        `Pénalité GPS par défaut réglée à +${mins} min.`
                      );
                    }}
                    className="min-h-[44px] px-3 rounded-lg bg-[#23252C] hover:bg-[#2F323B] text-xs font-bold"
                  >
                    Enregistrer
                  </button>
                </div>
              </div>
            </section>

            {/* Diffusion d'annonce en live (Broadcast) */}
            <section className="bg-[#181A1F] border border-white/[0.08] rounded-2xl p-4 sm:p-5 space-y-3">
              <div>
                <h2 className="text-base font-bold flex items-center gap-2">
                  <MegaphoneIcon size={17} className="text-orange-400" />
                  Annonce diffusée à toutes les équipes
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  S&apos;affiche instantanément en bandeau sur le téléphone de toutes les équipes
                  (remontée fermée, rappel d&apos;horaire, sécurité).
                </p>
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  maxLength={280}
                  value={broadcastInput}
                  onChange={(e) => {
                    broadcastDirtyRef.current = true;
                    setBroadcastInput(e.target.value);
                  }}
                  placeholder="Ex : Télésiège Fraiteve fermé — retour au village pour 16h00."
                  className="flex-1 min-h-[44px] px-3.5 rounded-xl bg-[#111214] border border-white/[0.08] text-sm text-white outline-none focus:border-orange-500"
                />
                <button
                  type="button"
                  disabled={savingSettings || !broadcastInput.trim()}
                  onClick={() =>
                    void handleUpdateGameSettings(
                      { broadcastMessage: broadcastInput.trim() },
                      'Annonce diffusée à toutes les équipes.'
                    )
                  }
                  className="min-h-[44px] px-4 rounded-xl bg-orange-600 hover:bg-orange-500 disabled:opacity-40 text-xs font-bold text-white shrink-0"
                >
                  Diffuser
                </button>
                {gameSettings.broadcast_message && (
                  <button
                    type="button"
                    disabled={savingSettings}
                    onClick={() =>
                      void handleUpdateGameSettings(
                        { broadcastMessage: null },
                        'Annonce retirée.'
                      )
                    }
                    className="min-h-[44px] px-3 rounded-xl bg-[#23252C] hover:bg-[#2F323B] text-xs font-semibold text-slate-300 shrink-0"
                  >
                    Effacer
                  </button>
                )}
              </div>
              {gameSettings.broadcast_message && (
                <p className="text-xs text-orange-200 bg-orange-500/10 border border-orange-500/30 rounded-xl px-3 py-2">
                  <strong>Active :</strong> {gameSettings.broadcast_message}
                </p>
              )}
            </section>

            {/* Alertes GPS (équipes du jeu uniquement) avec confirmation pénalité */}
            {gameGpsAlerts.length > 0 && (
              <section className="bg-amber-950/35 border border-amber-500/40 rounded-2xl p-4 sm:p-5 space-y-3">
                <div className="flex items-start gap-2.5">
                  <AlertTriangleIcon size={18} className="text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <h2 className="text-base font-bold text-amber-200 tabular-nums">
                      Alertes GPS à vérifier ({gameGpsAlerts.length})
                    </h2>
                    <p className="text-xs text-amber-200/75">
                      Confirme une alerte pour appliquer +{gameSettings.gps_penalty_minutes ?? 10}{' '}
                      min au chrono final de l&apos;équipe.
                    </p>
                  </div>
                </div>
                <div className="space-y-2">
                  {gameGpsAlerts.map((alert) => (
                    <div
                      key={alert.id}
                      className="bg-[#111214]/90 border border-amber-500/25 rounded-xl px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <span className="font-bold text-white">{alert.team_name}</span>{' '}
                        <span className="text-slate-400 tabular-nums">
                          • {alert.step_number ? `Étape ${alert.step_number}` : 'Arrivée'} (
                          {alert.beacon_name}) •{' '}
                          {new Date(alert.scanned_at).toLocaleTimeString('fr-FR', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                        <p className="text-amber-300 font-semibold mt-0.5 tabular-nums">
                          {alert.gps_alert_reason || 'Alerte GPS'}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {alert.gps_alert_confirmed ? (
                          <>
                            <span className="px-2 py-1 rounded-lg bg-red-500/20 border border-red-500/40 text-red-200 font-bold tabular-nums">
                              +{alert.penalty_minutes ?? 10} min
                            </span>
                            <button
                              type="button"
                              disabled={updatingAlertId === alert.id}
                              onClick={() => void handleConfirmGpsAlert(alert.id, false)}
                              className="min-h-[36px] px-2.5 rounded-lg bg-[#23252C] hover:bg-[#2F323B] text-slate-200 font-bold"
                            >
                              Annuler
                            </button>
                          </>
                        ) : (
                          <div className="flex items-center gap-1.5">
                            <input
                              type="number"
                              min={0}
                              max={180}
                              step={5}
                              aria-label="Minutes de pénalité"
                              value={
                                customAlertPenalties[alert.id] ??
                                String(gameSettings.gps_penalty_minutes ?? 10)
                              }
                              onChange={(e) =>
                                setCustomAlertPenalties((prev) => ({
                                  ...prev,
                                  [alert.id]: e.target.value,
                                }))
                              }
                              className="w-16 min-h-[36px] px-2 rounded-lg bg-[#181A1F] border border-amber-500/40 text-white text-center font-mono font-bold tabular-nums focus:border-[#FF3B00] outline-none"
                            />
                            <button
                              type="button"
                              disabled={updatingAlertId === alert.id}
                              onClick={() => {
                                const defPen = gameSettings.gps_penalty_minutes ?? 10;
                                const raw = customAlertPenalties[alert.id] ?? String(defPen);
                                const parsed = Number(raw);
                                const mins =
                                  Number.isFinite(parsed) && parsed >= 0 && parsed <= 180
                                    ? Math.round(parsed)
                                    : defPen;
                                void handleConfirmGpsAlert(alert.id, true, mins);
                              }}
                              className="min-h-[36px] px-3 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white font-bold tabular-nums"
                            >
                              {updatingAlertId === alert.id
                                ? '…'
                                : `Confirmer (+${
                                    customAlertPenalties[alert.id] !== undefined &&
                                    customAlertPenalties[alert.id] !== ''
                                      ? customAlertPenalties[alert.id]
                                      : (gameSettings.gps_penalty_minutes ?? 10)
                                  } min)`}
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Classement en direct (Arrivées en tête par temps net, puis progression) */}
            <section className="bg-[#181A1F] border border-white/[0.08] rounded-2xl p-4 sm:p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold tabular-nums">
                    Classement en direct ({gameTeams.length})
                  </h2>
                  <p className="text-[11px] text-slate-400">
                    Arrivées validées par temps net (depuis top départ + pénalités), puis balises
                    validées.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('teams')}
                  className="min-h-[44px] px-3 text-xs font-semibold text-[#FF7A52] hover:text-[#FFA082] hover:underline shrink-0"
                >
                  Gérer
                </button>
              </div>
              {gameTeams.length === 0 ? (
                <p className="text-sm text-slate-400 text-center py-6">
                  Aucune équipe du jeu inscrite pour le moment.
                </p>
              ) : (
                <div className="bg-[#111214] border border-white/[0.08] rounded-xl divide-y divide-white/[0.07] overflow-hidden">
                  {gameTeams.map((t, idx) => {
                    const total = Array.isArray(t.beacon_order) ? t.beacon_order.length : 0;
                    const arrived = Boolean(t.finished_at);
                    return (
                      <Link
                        key={t.id}
                        href={`/admin/teams/${t.id}`}
                        className="min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 hover:bg-[#181A1F]/70 transition"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span
                            className={`text-xs font-bold px-2 py-0.5 rounded-md border tabular-nums shrink-0 ${
                              (arrived || t.current_step > 0) && idx === 0
                                ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                                : (arrived || t.current_step > 0) && idx === 1
                                  ? 'bg-slate-400/20 text-slate-200 border-slate-400/40'
                                  : (arrived || t.current_step > 0) && idx === 2
                                    ? 'bg-orange-500/20 text-orange-300 border-orange-500/40'
                                    : 'bg-[#181A1F] text-slate-400 border-white/[0.12]'
                            }`}
                          >
                            #{idx + 1}
                          </span>
                          <div className="min-w-0">
                            <p className="text-sm font-bold text-white truncate flex items-center gap-1.5">
                              {arrived && <TrophyIcon size={14} className="text-emerald-400 shrink-0" />}
                              <span className="truncate">{t.name}</span>
                            </p>
                            <p className="text-[11px] text-slate-500 tabular-nums">
                              {arrived
                                ? `Arrivée à ${formatTimeShortFR(t.finished_at)} • ${t.current_step}/${total} balises`
                                : t.last_scan_at
                                  ? `Dernier scan à ${formatTimeShortFR(t.last_scan_at)}`
                                  : 'Aucun scan'}
                              {(t.penalty_minutes ?? 0) > 0 && (
                                <span className="ml-1.5 text-amber-400 font-bold">
                                  (+{t.penalty_minutes}m pénalité)
                                </span>
                              )}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {arrived ? (
                            <span className="text-xs font-extrabold px-2.5 py-1 rounded-lg border bg-emerald-500/15 border-emerald-500/40 text-emerald-300 tabular-nums">
                              {t.net_elapsed_ms != null
                                ? formatDurationFR(t.net_elapsed_ms)
                                : 'Arrivée'}
                            </span>
                          ) : (
                            <span
                              className={`text-xs font-bold px-2.5 py-1 rounded-lg border tabular-nums ${
                                total === 0
                                  ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                                  : 'bg-[#FF3B00]/15 border-[#FF3B00]/40 text-[#FF7A52]'
                              }`}
                            >
                              {total === 0 ? 'Sans parcours' : `${t.current_step}/${total}`}
                            </span>
                          )}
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

        {/* ONGLET 2 : BALISES & QR (BOUCLE ORDONNÉE + 4 DÉPARTS + ARRIVÉE) */}
        {activeTab === 'beacons' && (
          <section className="bg-[#181A1F] border border-white/[0.08] rounded-2xl p-4 sm:p-5 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold tabular-nums">
                  Boucle &amp; Balises ({courseBeacons.length} parcours{arrivalBeacon ? ' + 1 Arrivée' : ''})
                </h2>
                <p className="text-xs text-slate-400">
                  Ordonne ta boucle unique sur les pistes, marque 4 points de départ équitables
                  (★ {startPointsCount}/4) et configure la balise Arrivée (Fût).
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
                    className="min-h-[44px] px-3 bg-[#23252C] hover:bg-[#2F323B] rounded-xl text-xs font-semibold flex items-center gap-1.5"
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

            {/* Carte interactive des balises (avec tracé de boucle + départs + arrivée) */}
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

            {/* Section dédiée : BALISE ARRIVÉE (FÛT) */}
            <div className="bg-purple-950/30 border border-purple-500/45 rounded-2xl p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-extrabold text-purple-100 flex items-center gap-2">
                    <TrophyIcon size={16} className="text-amber-300" />
                    Balise Arrivée — Le Fût
                  </h3>
                  <p className="text-xs text-purple-200/80 mt-0.5">
                    Jamais affichée sur la carte joueur (trouvable uniquement via les indices).
                    Scannable à tout moment pour arrêter le chrono !
                  </p>
                </div>
                {!arrivalBeacon && (
                  <button
                    type="button"
                    disabled={creatingArrival}
                    onClick={() => void handleCreateArrivalBeacon()}
                    className="min-h-[44px] px-4 bg-purple-600 hover:bg-purple-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold inline-flex items-center gap-1.5"
                  >
                    <PlusIcon size={14} />
                    {creatingArrival ? 'Création…' : 'Créer la balise Arrivée'}
                  </button>
                )}
              </div>

              {arrivalBeacon && (
                <div className="bg-[#111214] border border-purple-500/35 rounded-xl p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase bg-purple-600 text-white">
                        FIN
                      </span>
                      <span className="font-bold text-sm text-white truncate">
                        {arrivalBeacon.name}
                      </span>
                      {arrivalBeacon.latitude != null && arrivalBeacon.longitude != null ? (
                        <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full border bg-emerald-500/15 text-emerald-300 border-emerald-500/40">
                          GPS contrôle OK
                        </span>
                      ) : (
                        <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full border bg-[#23252C] text-slate-300 border-white/[0.12]">
                          GPS optionnel
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleCopyNfcUrl(arrivalBeacon)}
                        className="min-h-[44px] px-2.5 bg-[#23252C] hover:bg-[#2F323B] rounded-lg text-xs font-semibold inline-flex items-center gap-1"
                      >
                        {copiedId === arrivalBeacon.id ? (
                          <>
                            <CheckIcon size={13} className="text-emerald-400" /> Copié
                          </>
                        ) : (
                          <>
                            <CopyIcon size={13} /> NFC
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleCalibrateBeaconGps(arrivalBeacon)}
                        className="min-h-[44px] px-2.5 bg-[#FF3B00]/15 hover:bg-[#FF3B00]/25 border border-[#FF3B00]/40 text-[#FF9E80] rounded-lg text-xs font-semibold inline-flex items-center gap-1"
                      >
                        <LocateIcon size={13} /> Calibrer GPS
                      </button>
                      <button
                        type="button"
                        onClick={() => setQrBeacon(arrivalBeacon)}
                        className="min-h-[44px] px-3 bg-indigo-600 hover:bg-indigo-500 rounded-lg text-xs font-bold inline-flex items-center gap-1"
                      >
                        <QrCodeIcon size={13} /> QR
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteBeacon(arrivalBeacon)}
                        aria-label="Supprimer la balise Arrivée"
                        className="min-h-[44px] min-w-[44px] bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 text-red-300 rounded-lg flex items-center justify-center"
                      >
                        <TrashIcon size={14} />
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Formulaire d'ajout de balise de boucle synchronisé avec la carte */}
            <form
              onSubmit={handleCreateBeacon}
              className={`bg-[#111214] border rounded-xl p-4 space-y-3 transition ${
                mapMode.type === 'new' ? 'border-cyan-500/60' : 'border-white/[0.08]'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-white">Ajouter une balise à la boucle</h3>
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
                        : 'bg-[#181A1F] hover:bg-[#23252C] text-cyan-300 border-cyan-500/35'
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
                      className="min-h-[36px] px-2.5 rounded-lg text-xs font-semibold text-slate-400 hover:text-white bg-[#181A1F] border border-white/[0.08]"
                    >
                      Effacer coords
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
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
                    className="w-full min-h-[44px] px-3 py-2 rounded-lg bg-[#181A1F] border border-white/[0.08] text-sm focus:border-[#FF3B00] outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] uppercase text-slate-400 mb-1">
                    Latitude
                  </label>
                  <input
                    type="number"
                    step="any"
                    value={newBeaconLat}
                    onChange={(e) => setNewBeaconLat(e.target.value)}
                    placeholder="44.9580"
                    className="w-full min-h-[44px] px-3 py-2 rounded-lg bg-[#181A1F] border border-white/[0.08] text-sm font-mono tabular-nums outline-none focus:border-cyan-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] uppercase text-slate-400 mb-1">
                    Longitude
                  </label>
                  <input
                    type="number"
                    step="any"
                    value={newBeaconLng}
                    onChange={(e) => setNewBeaconLng(e.target.value)}
                    placeholder="6.8030"
                    className="w-full min-h-[44px] px-3 py-2 rounded-lg bg-[#181A1F] border border-white/[0.08] text-sm font-mono tabular-nums outline-none focus:border-cyan-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] uppercase text-slate-400 mb-1">
                    Altitude m (opt.)
                  </label>
                  <input
                    type="number"
                    step="1"
                    value={newBeaconAlt}
                    onChange={(e) => setNewBeaconAlt(e.target.value)}
                    placeholder="2150"
                    className="w-full min-h-[44px] px-3 py-2 rounded-lg bg-[#181A1F] border border-white/[0.08] text-sm font-mono tabular-nums outline-none focus:border-cyan-500"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={creatingBeacon}
                className="min-h-[44px] px-4 bg-[#FF3B00] hover:bg-[#D93200] disabled:opacity-50 rounded-xl text-xs font-bold transition inline-flex items-center gap-1.5"
              >
                <PlusIcon size={15} />
                {creatingBeacon ? 'Ajout…' : 'Ajouter à la boucle'}
              </button>
            </form>

            {/* Liste ordonnée de la boucle (balises de parcours) */}
            <div className="space-y-2.5">
              {courseBeacons.length === 0 ? (
                <p className="text-sm text-slate-400 text-center py-6">
                  Aucune balise de parcours créée pour le moment.
                </p>
              ) : (
                courseBeacons.map((b, idx) => {
                  const edit = gpsEdits[b.id] || { lat: '', lng: '', alt: '' };
                  const zone = getBeaconZoneStatus(b.latitude, b.longitude);
                  const isExpanded = Boolean(expandedBeaconIds[b.id]);
                  const isSelected = selectedBeaconId === b.id;
                  const isMovingThis = mapMode.type === 'move' && mapMode.beaconId === b.id;
                  const isGpsDirty = Boolean(dirtyGpsIds[b.id]);
                  const lastAccuracy = calibrationInfo[b.id];

                  return (
                    <div
                      key={b.id}
                      className={`bg-[#111214] border rounded-xl overflow-hidden transition ${
                        isMovingThis
                          ? 'border-[#FF3B00]/80'
                          : isGpsDirty
                            ? 'border-amber-500/60'
                            : b.is_start_point
                              ? 'border-sky-500/60'
                              : isSelected
                                ? 'border-[#FF3B00]/60'
                                : zone.hasCoords && !zone.inZone
                                  ? 'border-orange-500/45'
                                  : 'border-white/[0.08]'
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
                                : b.is_start_point
                                  ? 'bg-sky-600 text-white ring-2 ring-amber-300'
                                  : !zone.hasCoords
                                    ? 'bg-[#23252C] text-slate-300 border border-slate-600'
                                    : zone.inZone
                                      ? 'bg-emerald-600 text-white'
                                      : 'bg-orange-600 text-white'
                            }`}
                          >
                            {idx + 1}
                          </span>
                          <span className="font-bold text-sm text-white truncate">{b.name}</span>
                          {b.is_start_point && (
                            <span className="text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-full border bg-sky-500/20 text-sky-200 border-sky-400/50">
                              ★ Départ
                            </span>
                          )}
                          {typeof b.altitude === 'number' && (
                            <span className="text-[10px] font-mono text-slate-400 tabular-nums">
                              {Math.round(b.altitude)}m
                            </span>
                          )}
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

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={idx === 0 || reorderingBeaconId === b.id}
                            onClick={() => void handleReorderBeacon(b.id, 'up')}
                            aria-label="Monter dans la boucle"
                            title="Monter dans la boucle"
                            className="min-h-[44px] min-w-[44px] bg-[#181A1F] hover:bg-[#23252C] border border-white/[0.08] disabled:opacity-25 rounded-lg flex items-center justify-center text-slate-300"
                          >
                            <ChevronUpIcon size={14} />
                          </button>
                          <button
                            type="button"
                            disabled={
                              idx === courseBeacons.length - 1 || reorderingBeaconId === b.id
                            }
                            onClick={() => void handleReorderBeacon(b.id, 'down')}
                            aria-label="Descendre dans la boucle"
                            title="Descendre dans la boucle"
                            className="min-h-[44px] min-w-[44px] bg-[#181A1F] hover:bg-[#23252C] border border-white/[0.08] disabled:opacity-25 rounded-lg flex items-center justify-center text-slate-300"
                          >
                            <ChevronDownIcon size={14} />
                          </button>

                          <button
                            type="button"
                            disabled={
                              togglingStartId === b.id ||
                              (!b.is_start_point && startPointsCount >= 4)
                            }
                            onClick={() => void handleToggleStartPoint(b)}
                            title={
                              b.is_start_point
                                ? 'Retirer des 4 points de départ'
                                : startPointsCount >= 4
                                  ? '4 points de départ déjà sélectionnés'
                                  : 'Définir comme point de départ de secteur'
                            }
                            className={`min-h-[44px] px-2.5 rounded-lg text-xs font-bold border inline-flex items-center gap-1 transition disabled:opacity-35 ${
                              b.is_start_point
                                ? 'bg-sky-600 text-white border-sky-400'
                                : 'bg-[#181A1F] hover:bg-[#23252C] text-slate-300 border-white/[0.12]'
                            }`}
                          >
                            <StarIcon size={13} />
                            <span className="hidden sm:inline">Départ</span>
                          </button>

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
                            className={`min-h-[44px] min-w-[44px] px-2 rounded-lg text-xs font-semibold border inline-flex items-center justify-center gap-1 transition ${
                              isMovingThis
                                ? 'bg-[#FF3B00] text-white border-[#FF3B00]'
                                : zone.hasCoords
                                  ? 'bg-[#23252C] hover:bg-[#2F323B] text-slate-200 border-white/[0.12]'
                                  : 'bg-amber-600/20 hover:bg-amber-600/30 text-amber-200 border-amber-500/40'
                            }`}
                          >
                            <MapPinIcon size={14} />
                          </button>

                          <button
                            type="button"
                            onClick={() => setQrBeacon(b)}
                            className="min-h-[44px] px-2.5 bg-indigo-600 hover:bg-indigo-500 rounded-lg text-xs font-bold inline-flex items-center gap-1"
                          >
                            <QrCodeIcon size={14} /> QR
                          </button>
                        </div>
                      </div>

                      {isExpanded && (
                        <div className="px-3.5 pb-4 pt-3 border-t border-white/[0.08] space-y-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void handleCopyNfcUrl(b)}
                              className="min-h-[44px] px-3 bg-[#23252C] hover:bg-[#2F323B] rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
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
                                  ? 'bg-[#FF3B00] text-white border-[#FF3B00]'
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
                              className="min-h-[44px] px-3 bg-[#FF3B00]/15 hover:bg-[#FF3B00]/25 border border-[#FF3B00]/40 text-[#FF9E80] rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
                            >
                              <LocateIcon size={14} /> Calibrer ici (GPS + alt.)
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

                          <p className="text-[11px] font-mono text-slate-400 break-all bg-[#181A1F]/70 px-2.5 py-1.5 rounded-lg">
                            /scan?token={b.token}
                          </p>

                          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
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
                              className="min-h-[44px] px-3 rounded-lg bg-[#181A1F] border border-white/[0.08] text-xs font-mono tabular-nums outline-none"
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
                              className="min-h-[44px] px-3 rounded-lg bg-[#181A1F] border border-white/[0.08] text-xs font-mono tabular-nums outline-none"
                            />
                            <input
                              type="number"
                              step="1"
                              value={edit.alt}
                              onChange={(e) => {
                                dirtyGpsIdsRef.current.add(b.id);
                                setDirtyGpsIds((prev) => ({ ...prev, [b.id]: true }));
                                setGpsEdits((prev) => ({
                                  ...prev,
                                  [b.id]: { ...edit, alt: e.target.value },
                                }));
                              }}
                              placeholder="Altitude (m)"
                              className="min-h-[44px] px-3 rounded-lg bg-[#181A1F] border border-white/[0.08] text-xs font-mono tabular-nums outline-none"
                            />
                            <button
                              type="button"
                              disabled={savingBeaconId === b.id}
                              onClick={() => void handleSaveBeaconGps(b.id)}
                              className={`min-h-[44px] px-3 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 transition disabled:opacity-50 ${
                                isGpsDirty
                                  ? 'bg-amber-600 hover:bg-amber-500 text-white'
                                  : 'bg-[#23252C] hover:bg-[#2F323B] text-slate-200'
                              }`}
                            >
                              <SaveIcon size={14} />{' '}
                              {savingBeaconId === b.id ? 'Enregistrement…' : 'Enregistrer'}
                            </button>
                          </div>

                          <div className="pt-3 mt-2 border-t border-white/[0.08] flex items-center justify-between gap-2">
                            {isGpsDirty ? (
                              <button
                                type="button"
                                onClick={() => handleCancelBeaconEdit(b.id)}
                                className="min-h-[44px] px-3 bg-[#23252C] hover:bg-[#2F323B] text-slate-300 rounded-xl text-xs font-semibold"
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

        {/* ONGLET 3 : INDICES (ENTONNOIR INVERSÉ DÉTAIL / ZONE) */}
        {activeTab === 'clues' && (
          <section className="bg-[#181A1F] border border-white/[0.08] rounded-2xl p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="text-lg font-bold tabular-nums">Indices ({clues.length})</h2>
                <p className="text-xs text-slate-400">
                  Entonnoir inversé : place les indices <strong>Détail</strong> (repère visuel,
                  arbre…) sur les 6–7 premières étapes, puis la <strong>Zone</strong> (télésiège,
                  secteur) sur les dernières.
                </p>
                {courseBeacons.length > clues.length && (
                  <p className="text-xs text-amber-300 mt-1 tabular-nums">
                    {plural(courseBeacons.length, 'balise')} de parcours pour{' '}
                    {plural(clues.length, 'indice')} — ajoute{' '}
                    {plural(courseBeacons.length - clues.length, 'indice')} pour couvrir toute la
                    boucle.
                  </p>
                )}
              </div>
              <div className="flex items-center gap-1.5 text-[11px] font-bold tabular-nums">
                <span className="px-2.5 py-1 rounded-lg bg-[#111214] border border-white/[0.12] text-slate-200">
                  {clues.filter((c) => c.category !== 'zone').length} Détail
                </span>
                <span className="px-2.5 py-1 rounded-lg bg-purple-500/15 border border-purple-500/40 text-purple-200">
                  {clues.filter((c) => c.category === 'zone').length} Zone
                </span>
              </div>
            </div>

            <form onSubmit={handleCreateClue} className="flex flex-col sm:flex-row gap-2">
              <div className="flex rounded-xl bg-[#111214] border border-white/[0.08] p-1 shrink-0">
                <button
                  type="button"
                  onClick={() => setNewClueCategory('detail')}
                  className={`min-h-[38px] px-3 rounded-lg text-xs font-bold transition ${
                    newClueCategory === 'detail'
                      ? 'bg-orange-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Détail
                </button>
                <button
                  type="button"
                  onClick={() => setNewClueCategory('zone')}
                  className={`min-h-[38px] px-3 rounded-lg text-xs font-bold transition ${
                    newClueCategory === 'zone'
                      ? 'bg-purple-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Zone
                </button>
              </div>
              <input
                type="text"
                required
                value={newClueContent}
                onChange={(e) => setNewClueContent(e.target.value)}
                placeholder={`Texte de l'Indice #${String(clues.length + 1).padStart(2, '0')} (${newClueCategory === 'zone' ? 'Zone' : 'Détail'})…`}
                className="flex-1 min-h-[46px] px-3.5 rounded-xl bg-[#111214] border border-white/[0.08] text-sm focus:border-[#FF3B00] outline-none"
              />
              <button
                type="submit"
                disabled={creatingClue}
                className="min-h-[46px] px-4 bg-orange-600 hover:bg-orange-500 disabled:opacity-50 rounded-xl text-xs font-bold transition inline-flex items-center justify-center gap-1.5 shrink-0"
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
                  const currentCat: ClueCategory =
                    clueCategoryEdits[c.id] ?? (c.category === 'zone' ? 'zone' : 'detail');
                  return (
                    <div
                      key={c.id}
                      className={`bg-[#111214] border rounded-xl p-3 space-y-2.5 transition ${
                        isDirty
                          ? 'border-amber-500/70'
                          : currentCat === 'zone'
                            ? 'border-purple-500/35'
                            : 'border-white/[0.08]'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span
                            className={`text-xs font-extrabold uppercase tracking-wider tabular-nums ${
                              currentCat === 'zone' ? 'text-purple-300' : 'text-orange-400'
                            }`}
                          >
                            Indice #{padded}
                          </span>
                          <div className="inline-flex rounded-lg bg-[#181A1F] border border-white/[0.08] p-0.5">
                            <button
                              type="button"
                              onClick={() => {
                                const changed =
                                  (clueEdits[c.id] ?? c.content) !== c.content ||
                                  'detail' !== (c.category ?? 'detail');
                                if (changed) dirtyClueIdsRef.current.add(c.id);
                                else dirtyClueIdsRef.current.delete(c.id);
                                setDirtyClueIds((prev) => ({ ...prev, [c.id]: changed }));
                                setClueCategoryEdits((prev) => ({ ...prev, [c.id]: 'detail' }));
                              }}
                              className={`px-2 py-0.5 rounded-md text-[10px] font-bold transition ${
                                currentCat === 'detail'
                                  ? 'bg-orange-600 text-white'
                                  : 'text-slate-400 hover:text-white'
                              }`}
                            >
                              Détail
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                const changed =
                                  (clueEdits[c.id] ?? c.content) !== c.content ||
                                  'zone' !== (c.category ?? 'detail');
                                if (changed) dirtyClueIdsRef.current.add(c.id);
                                else dirtyClueIdsRef.current.delete(c.id);
                                setDirtyClueIds((prev) => ({ ...prev, [c.id]: changed }));
                                setClueCategoryEdits((prev) => ({ ...prev, [c.id]: 'zone' }));
                              }}
                              className={`px-2 py-0.5 rounded-md text-[10px] font-bold transition ${
                                currentCat === 'zone'
                                  ? 'bg-purple-600 text-white'
                                  : 'text-slate-400 hover:text-white'
                              }`}
                            >
                              Zone
                            </button>
                          </div>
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
                            className="min-h-[44px] min-w-[44px] bg-[#181A1F] hover:bg-[#23252C] border border-white/[0.08] disabled:opacity-30 rounded-lg flex items-center justify-center"
                          >
                            <ChevronUpIcon size={15} />
                          </button>
                          <button
                            type="button"
                            disabled={idx === clues.length - 1}
                            onClick={() => void handleReorderClue(c.id, 'down')}
                            aria-label="Descendre l'indice"
                            className="min-h-[44px] min-w-[44px] bg-[#181A1F] hover:bg-[#23252C] border border-white/[0.08] disabled:opacity-30 rounded-lg flex items-center justify-center"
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
                            const changed =
                              nextVal !== c.content || currentCat !== (c.category ?? 'detail');
                            if (changed) {
                              dirtyClueIdsRef.current.add(c.id);
                            } else {
                              dirtyClueIdsRef.current.delete(c.id);
                            }
                            setDirtyClueIds((prev) => ({ ...prev, [c.id]: changed }));
                            setClueEdits((prev) => ({ ...prev, [c.id]: nextVal }));
                          }}
                          className="flex-1 min-h-[44px] px-3 rounded-lg bg-[#181A1F] border border-white/[0.08] text-sm outline-none focus:border-[#FF3B00]"
                        />
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => void handleSaveClue(c.id, c.step_number)}
                            className={`min-h-[44px] px-3.5 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 transition ${
                              isDirty
                                ? 'bg-amber-600 hover:bg-amber-500 text-white'
                                : 'bg-[#23252C] hover:bg-[#2F323B] text-slate-200'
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
            <section className="bg-[#181A1F] border border-white/[0.08] rounded-2xl p-4 sm:p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-bold tabular-nums">
                    Équipes du jeu ({gameTeams.length})
                  </h2>
                  <p className="text-xs text-slate-400">
                    Boucle équitable sur {startPointsCount > 0 ? startPointsCount : Math.min(4, courseBeacons.length)}{' '}
                    départs × {gameSettings.allow_reverse !== false ? '2 sens (8 flux max)' : 'sens horaire uniquement'}.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={
                    generatingRoutes ||
                    courseBeacons.length === 0 ||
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
                  {generatingRoutes ? 'Génération…' : 'Générer les parcours en boucle'}
                </button>
              </div>

              {/* Toggle Double sens (allow_reverse) */}
              <div className="bg-[#111214] border border-white/[0.08] rounded-xl p-3 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-bold text-slate-100">
                    Double sens (horaire + anti-horaire)
                  </p>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    {gameSettings.allow_reverse !== false
                      ? 'Activé : 8 flux équitables (4 départs × 2 sens).'
                      : 'Désactivé : sens horaire uniquement (4 flux) si la topographie des remontées l’impose.'}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={savingSettings}
                  onClick={() => {
                    const nextVal = gameSettings.allow_reverse === false;
                    void handleUpdateGameSettings(
                      { allowReverse: nextVal },
                      nextVal
                        ? 'Double sens activé (horaire + anti-horaire).'
                        : 'Double sens désactivé (sens horaire uniquement).'
                    );
                  }}
                  className={`min-h-[44px] px-3.5 rounded-xl text-xs font-bold border transition disabled:opacity-50 ${
                    gameSettings.allow_reverse !== false
                      ? 'bg-emerald-600/20 border-emerald-500/50 text-emerald-200 hover:bg-emerald-600/30'
                      : 'bg-[#23252C] border-white/[0.12] text-slate-300 hover:bg-[#2F323B]'
                  }`}
                >
                  {gameSettings.allow_reverse !== false ? 'Double sens : OUI' : 'Double sens : NON'}
                </button>
              </div>

              {!canGenerateRoutes && (
                <p className="text-xs text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-xl px-3.5 py-2.5 flex items-center gap-2 tabular-nums">
                  <LockIcon size={14} className="shrink-0 text-amber-400" />
                  <span>
                    Régénération verrouillée (
                    {currentPhase === 'running'
                      ? 'partie en cours'
                      : plural(scansCount, 'scan enregistré', 'scans enregistrés')}
                    ). Utilise la Zone danger (Suivi Live) pour réinitialiser la partie.
                  </span>
                </p>
              )}

              {startDistribution.length > 0 && (
                <div className="text-xs text-slate-300 bg-[#111214] border border-white/[0.08] rounded-xl px-3.5 py-2.5 tabular-nums">
                  <span className="font-bold text-slate-200">Répartition départs :</span>{' '}
                  {startDistribution
                    .map(
                      (s) =>
                        `${s.name} (${s.count}${s.ccw > 0 ? ` : ${s.cw}↻ / ${s.ccw}↺` : ''})`
                    )
                    .join(' • ')}
                </div>
              )}

              <div className="bg-[#111214] border border-white/[0.08] rounded-xl divide-y divide-white/[0.07] overflow-hidden">
                {gameTeams.length === 0 ? (
                  <p className="p-6 text-sm text-slate-400 text-center">
                    Aucune équipe du jeu inscrite pour le moment.
                  </p>
                ) : (
                  gameTeams.map((t, idx) => {
                    const total = Array.isArray(t.beacon_order) ? t.beacon_order.length : 0;
                    const arrived = Boolean(t.finished_at);
                    const isDone = arrived || (total > 0 && t.current_step >= total);
                    const remaining = total - t.current_step;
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
                          <span className="text-[11px] font-bold px-2 py-0.5 rounded-md border bg-[#181A1F] text-slate-400 border-white/[0.12] tabular-nums shrink-0 mt-0.5">
                            #{idx + 1}
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <Link
                                href={`/admin/teams/${t.id}`}
                                className="font-bold text-sm text-white hover:text-[#FF7A52] inline-flex items-center gap-1 transition"
                              >
                                {arrived && (
                                  <TrophyIcon size={14} className="text-emerald-400 shrink-0" />
                                )}
                                <span className="truncate">{t.name}</span>
                                <ChevronRightIcon size={14} className="text-slate-500" />
                              </Link>
                              {teamAlerts.length > 0 && (
                                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-500/40 text-amber-300 tabular-nums">
                                  {plural(teamAlerts.length, 'alerte GPS', 'alertes GPS')}
                                </span>
                              )}
                              {(t.penalty_minutes ?? 0) > 0 && (
                                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-red-500/20 border border-red-500/40 text-red-200 tabular-nums">
                                  +{t.penalty_minutes} min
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
                              {arrived ? (
                                <span className="text-emerald-300 font-semibold">
                                  Arrivée validée à {formatTimeShortFR(t.finished_at)}
                                  {t.net_elapsed_ms != null
                                    ? ` • Temps net ${formatDurationFR(t.net_elapsed_ms)}`
                                    : ''}
                                </span>
                              ) : t.last_scan_at ? (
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
                                ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                                : arrived
                                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                                  : isDone
                                    ? 'bg-orange-500/15 border-orange-500/40 text-orange-300'
                                    : 'bg-[#FF3B00]/15 border-[#FF3B00]/40 text-[#FF7A52]'
                            }`}
                          >
                            {total === 0
                              ? 'Sans parcours'
                              : arrived
                                ? `Arrivée (${t.current_step}/${total})`
                                : `${t.current_step} / ${total}`}
                          </span>

                          {total === 0 && (
                            <button
                              type="button"
                              disabled={courseBeacons.length === 0 || assigningTeamId === t.id}
                              onClick={() => void handleAssignSingleTeamRoute(t)}
                              className="min-h-[44px] px-3 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white rounded-xl text-xs font-bold transition inline-flex items-center gap-1.5"
                            >
                              <ShuffleIcon size={14} />
                              {assigningTeamId === t.id ? 'Génération…' : 'Attribuer parcours'}
                            </button>
                          )}

                          {total > 0 && !arrived && t.current_step < total && (
                            <>
                              <button
                                type="button"
                                disabled={
                                  advancingTeamId === t.id ||
                                  skippingTeamId === t.id ||
                                  validatingArrivalTeamId === t.id
                                }
                                onClick={() => void handleForceAdvanceStep(t, activeBeaconName)}
                                className="min-h-[44px] px-3 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold transition inline-flex items-center gap-1.5"
                              >
                                <SkipForwardIcon size={14} />
                                {advancingTeamId === t.id ? '…' : "Valider l'étape"}
                              </button>
                              {remaining >= 2 && (
                                <button
                                  type="button"
                                  disabled={
                                    advancingTeamId === t.id ||
                                    skippingTeamId === t.id ||
                                    validatingArrivalTeamId === t.id
                                  }
                                  onClick={() => void handleSkipBeacon(t, activeBeaconName)}
                                  title="Remontée fermée : déplacer la balise actuelle en fin de parcours sans débloquer l'indice"
                                  className="min-h-[44px] px-3 bg-cyan-700 hover:bg-cyan-600 disabled:opacity-50 text-white rounded-xl text-xs font-bold transition inline-flex items-center gap-1.5"
                                >
                                  <FastForwardIcon size={14} />
                                  {skippingTeamId === t.id ? '…' : 'Sauter (fin)'}
                                </button>
                              )}
                            </>
                          )}

                          {total > 0 && !arrived && (
                            <button
                              type="button"
                              disabled={
                                advancingTeamId === t.id ||
                                skippingTeamId === t.id ||
                                validatingArrivalTeamId === t.id
                              }
                              onClick={() => void handleForceValidateArrival(t)}
                              title="Valider manuellement l'Arrivée (Fût) sans pénalité (batterie morte / balise abîmée)"
                              className="min-h-[44px] px-3 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold transition inline-flex items-center gap-1.5"
                            >
                              <TrophyIcon size={14} />
                              {validatingArrivalTeamId === t.id ? '…' : 'Valider Arrivée'}
                            </button>
                          )}

                          <button
                            type="button"
                            disabled={togglingTeamTestId === t.id}
                            onClick={() => void handleToggleTeamIsTest(t)}
                            className="min-h-[44px] px-3 rounded-xl text-xs font-semibold border transition disabled:opacity-50 bg-[#181A1F] border-white/[0.12] text-slate-300 hover:bg-indigo-600/20 hover:border-indigo-400/50 hover:text-indigo-200"
                          >
                            {togglingTeamTestId === t.id ? '…' : 'Passer en test'}
                          </button>

                          <Link
                            href={`/admin/teams/${t.id}`}
                            className="min-h-[44px] px-3 bg-[#23252C] hover:bg-[#2F323B] text-slate-200 rounded-xl text-xs font-semibold inline-flex items-center gap-1"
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
            <section className="bg-[#181A1F] border border-indigo-500/35 rounded-2xl p-4 sm:p-5 space-y-4">
              <div>
                <h2 className="text-lg font-bold text-indigo-100 tabular-nums">
                  Équipes de test ({testTeams.length})
                </h2>
                <p className="text-xs text-indigo-200/75 mt-0.5">
                  Hors classement, hors salle d&apos;attente et exclues des compteurs du live. Elles
                  accèdent à la carte et aux scans même avant le top départ.
                </p>
              </div>

              <div className="bg-[#111214] border border-indigo-500/25 rounded-xl divide-y divide-white/[0.07] overflow-hidden">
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
                                ? 'bg-[#181A1F] border-white/[0.12] text-slate-400'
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

                          {total > 0 && !t.finished_at && t.current_step < total && (
                            <button
                              type="button"
                              disabled={advancingTeamId === t.id || validatingArrivalTeamId === t.id}
                              onClick={() => void handleForceAdvanceStep(t, activeBeaconName)}
                              className="min-h-[44px] px-3 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold transition inline-flex items-center gap-1.5"
                            >
                              <SkipForwardIcon size={14} />
                              {advancingTeamId === t.id ? '…' : "Valider l'étape"}
                            </button>
                          )}

                          {total > 0 && !t.finished_at && (
                            <button
                              type="button"
                              disabled={advancingTeamId === t.id || validatingArrivalTeamId === t.id}
                              onClick={() => void handleForceValidateArrival(t)}
                              className="min-h-[44px] px-3 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold transition inline-flex items-center gap-1.5"
                            >
                              <TrophyIcon size={14} />
                              {validatingArrivalTeamId === t.id ? '…' : 'Valider Arrivée'}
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
                            className="min-h-[44px] px-3 bg-[#23252C] hover:bg-[#2F323B] text-slate-200 rounded-xl text-xs font-semibold inline-flex items-center gap-1"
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
          className="fixed inset-0 z-[80] bg-black/80 flex items-center justify-center p-4"
        >
          <div className="bg-[#181A1F] border border-red-500/40 rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl">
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
                className="w-full min-h-[46px] px-3.5 rounded-xl bg-[#111214] border border-white/[0.12] text-white font-mono text-sm focus:border-red-500 outline-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={resettingGame}
                onClick={() => setShowResetModal(false)}
                className="min-h-[46px] px-4 bg-[#23252C] hover:bg-[#2F323B] text-slate-200 rounded-xl text-sm font-bold"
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

      {qrBeacon && <AdminQrModal beacon={qrBeacon} onClose={() => setQrBeacon(null)} />}
      {showPrintSheet && (
        <AdminQrPrintSheet
          open={showPrintSheet}
          beacons={beacons}
          onClose={() => setShowPrintSheet(false)}
        />
      )}
    </div>
  );
}
