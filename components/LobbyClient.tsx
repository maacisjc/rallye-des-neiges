'use client';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import CseMirusLogo from '@/components/CseMirusLogo';
import GameRules from '@/components/GameRules';
import {
  ArrowLeftIcon,
  EyeIcon,
  LogOutIcon,
  RefreshIcon,
  UsersIcon,
} from '@/components/Icons';
import { plural } from '@/lib/format';
import { formatTimeShortFR } from '@/lib/san-sicario';
import type { GameSettings, LobbyResponse, TeamStateResponse } from '@/lib/types';

function formatCountdown(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(remainingMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return [hours, minutes, seconds].map((n) => String(n).padStart(2, '0')).join(':');
}

/**
 * Compte à rebours isolé : le tick 1 s ne re-rend que ce bloc,
 * jamais les règles ni la liste des équipes.
 */
const LobbyCountdownCard = memo(function LobbyCountdownCard({
  plannedStartTime,
  plannedEndTime,
  serverOffsetMs,
  refreshing,
  onRefresh,
}: {
  plannedStartTime: string | null;
  plannedEndTime?: string | null;
  serverOffsetMs: number;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const [nowMs, setNowMs] = useState<number>(0);

  const plannedMs = useMemo(() => {
    if (!plannedStartTime) return null;
    const parsed = new Date(plannedStartTime).getTime();
    return Number.isFinite(parsed) ? parsed : null;
  }, [plannedStartTime]);

  useEffect(() => {
    if (plannedMs === null) return;
    const initTimer = setTimeout(() => {
      setNowMs(Date.now());
    }, 0);
    const timer = setInterval(() => {
      if (!document.hidden) {
        setNowMs(Date.now());
      }
    }, 1000);
    return () => {
      clearTimeout(initTimer);
      clearInterval(timer);
    };
  }, [plannedMs]);

  const remainingMs =
    plannedMs !== null && nowMs > 0 ? plannedMs - (nowMs + serverOffsetMs) : null;
  const countdownReachedZero = remainingMs === null || remainingMs <= 0;

  return (
    <section className="bg-[#C42900] text-white border-2 border-[#0E0E0E] rounded-sm shadow-[4px_4px_0px_#0E0E0E] overflow-hidden">
      <div className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs font-mono font-bold tracking-widest uppercase border-b border-white/25">
        <span>TOP DÉPART INDICATIF</span>
        {plannedStartTime && (
          <span className="tabular-nums">{formatTimeShortFR(plannedStartTime)}</span>
        )}
      </div>

      <div className="p-5 sm:p-6 text-center space-y-3">
        {countdownReachedZero ? (
          <div className="space-y-2 py-2">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-sm bg-[#0E0E0E] text-white text-xs font-mono font-bold">
              <RefreshIcon size={13} className="animate-spin text-[#FF3B00]" />
              <span>00:00:00</span>
            </div>
            <p className="text-lg sm:text-xl font-black text-white leading-snug">
              En attente du top départ de l&apos;organisation...
            </p>
            <p className="text-xs text-white/85">
              La carte s&apos;ouvrira automatiquement dès que l&apos;organisation lance le jeu.
            </p>
          </div>
        ) : (
          <div className="space-y-2 py-1">
            <p className="text-5xl sm:text-6xl font-black tracking-tight text-white font-mono tabular-nums leading-none">
              {formatCountdown(remainingMs!)}
            </p>
            <div className="h-2 w-full mirus-ruler-light my-2" aria-hidden="true" />
            <p className="text-xs font-mono font-bold text-white/95 uppercase tracking-wider">
              DÉPART PRÉVU {formatTimeShortFR(plannedStartTime)}
              {plannedEndTime && <> • FIN {formatTimeShortFR(plannedEndTime)}</>}
            </p>
          </div>
        )}

        <button
          type="button"
          disabled={refreshing}
          onClick={onRefresh}
          className="mt-1 inline-flex items-center justify-center gap-2 min-h-[44px] px-4 bg-[#0E0E0E] hover:bg-[#262626] disabled:opacity-60 rounded-sm text-xs font-mono font-bold uppercase tracking-wider text-white transition"
        >
          <RefreshIcon size={14} className={refreshing ? 'animate-spin' : ''} />
          {refreshing ? 'Actualisation…' : 'Actualiser'}
        </button>
      </div>

      <div className="h-6 bg-[#0E0E0E] flex items-center justify-center">
        <span className="text-[10px] font-mono font-bold tracking-[0.22em] text-white/85 uppercase">
          CHASSE AU FÛT • VIA LATTEA
        </span>
      </div>
    </section>
  );
});

export default function LobbyClient() {
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [teamName, setTeamName] = useState<string>('');
  const [isAdminPreview, setIsAdminPreview] = useState(false);
  const [settings, setSettings] = useState<GameSettings>({
    phase: 'lobby',
    planned_start_time: null,
    planned_end_time: null,
    is_started: false,
    registrations_open: true,
    broadcast_message: null,
    gps_penalty_minutes: 10,
    updated_at: null,
  });
  const [teams, setTeams] = useState<string[]>([]);
  const [serverOffsetMs, setServerOffsetMs] = useState(0);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [redirectingToGame, setRedirectingToGame] = useState(false);

  const redirectedRef = useRef(false);
  const isAdminPreviewRef = useRef(false);
  const teamVerifiedRef = useRef(false);
  const lobbyEtagRef = useRef<string | null>(null);
  const inFlightRef = useRef<Promise<void> | null>(null);
  const lastWakeFetchRef = useRef<number>(0);
  const realtimeSubscribedRef = useRef(false);

  const goToGame = useCallback(() => {
    if (isAdminPreviewRef.current) return;
    if (redirectedRef.current) return;
    redirectedRef.current = true;
    setRedirectingToGame(true);
    window.location.replace('/');
  }, []);

  const loadLobbyData = useCallback(
    async (options?: { manual?: boolean; checkTeam?: boolean }) => {
      if (inFlightRef.current && !options?.manual) {
        return inFlightRef.current;
      }

      const manual = options?.manual ?? false;
      const shouldCheckTeam = Boolean(options?.checkTeam) || manual || !teamVerifiedRef.current;
      if (manual) setRefreshing(true);

      const task = (async () => {
        try {
          const previewRequested =
            typeof window !== 'undefined' &&
            new URLSearchParams(window.location.search).get('preview') === '1';

          const lobbyHeaders: HeadersInit = {};
          if (lobbyEtagRef.current && !manual) {
            lobbyHeaders['If-None-Match'] = lobbyEtagRef.current;
          }

          const [teamRes, lobbyRes] = await Promise.all([
            previewRequested || !shouldCheckTeam || isAdminPreviewRef.current
              ? Promise.resolve(null)
              : fetch('/api/team/state', {
                  cache: 'no-store',
                  signal: AbortSignal.timeout(8000),
                }),
            fetch('/api/lobby', {
              cache: 'no-store',
              headers: lobbyHeaders,
              signal: AbortSignal.timeout(8000),
            }),
          ]);

          let lobbyData: LobbyResponse | null = null;
          if (lobbyRes.status === 304) {
            // Aucun changement côté lobby (0 octet transféré)
          } else if (lobbyRes.ok) {
            const nextEtag = lobbyRes.headers.get('etag');
            if (nextEtag) lobbyEtagRef.current = nextEtag;
            lobbyData = (await lobbyRes.json()) as LobbyResponse;
            const serverTime = new Date(lobbyData.serverNow).getTime();
            if (Number.isFinite(serverTime)) {
              setServerOffsetMs(serverTime - Date.now());
            }
            setSettings(lobbyData.settings);
            setTeams(Array.isArray(lobbyData.teams) ? lobbyData.teams : []);
          }

          // Mode aperçu organisateur en lecture seule (ne redirige jamais vers / ni vers la course)
          if (
            lobbyData?.isAdminPreview &&
            (previewRequested ||
              (!teamVerifiedRef.current &&
                (!teamRes || teamRes.status === 401 || teamRes.status === 404)))
          ) {
            isAdminPreviewRef.current = true;
            setIsAdminPreview(true);
            setTeamName('');
            return;
          }

          if (shouldCheckTeam && !isAdminPreviewRef.current) {
            if (!teamRes || teamRes.status === 401 || teamRes.status === 404) {
              window.location.replace('/');
              return;
            }

            if (teamRes.ok) {
              const teamData = (await teamRes.json()) as TeamStateResponse;
              teamVerifiedRef.current = true;
              setTeamName(teamData.team.name);

              // Bypass équipe test ou partie déjà lancée / terminée
              if (
                teamData.team.is_test === true ||
                teamData.gameSettings?.is_started === true ||
                teamData.gameStatus === 'finished'
              ) {
                goToGame();
                return;
              }

              if (teamData.gameSettings) {
                setSettings(teamData.gameSettings);
              }
            }
          }

          if (lobbyData?.settings.is_started) {
            goToGame();
            return;
          }

          if (redirectedRef.current) {
            redirectedRef.current = false;
            setRedirectingToGame(false);
          }
        } catch {
          // Erreur réseau transitoire : on conserve l'affichage courant
        } finally {
          setLoading(false);
          if (manual) setRefreshing(false);
          inFlightRef.current = null;
        }
      })();

      inFlightRef.current = task;
      return task;
    },
    [goToGame]
  );

  // Chargement initial + événements focus / retour réseau (coalescés pour éviter les appels en rafale)
  useEffect(() => {
    let active = true;
    (async () => {
      await Promise.resolve();
      if (!active) return;
      await loadLobbyData({ checkTeam: true });
    })();

    const onVisibleOrOnline = () => {
      if (document.hidden) return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      const now = Date.now();
      if (now - lastWakeFetchRef.current < 3000) return;
      lastWakeFetchRef.current = now;
      void loadLobbyData({ checkTeam: false });
    };

    window.addEventListener('online', onVisibleOrOnline);
    window.addEventListener('focus', onVisibleOrOnline);
    window.addEventListener('pageshow', onVisibleOrOnline);
    document.addEventListener('visibilitychange', onVisibleOrOnline);

    return () => {
      active = false;
      redirectedRef.current = false;
      window.removeEventListener('online', onVisibleOrOnline);
      window.removeEventListener('focus', onVisibleOrOnline);
      window.removeEventListener('pageshow', onVisibleOrOnline);
      document.removeEventListener('visibilitychange', onVisibleOrOnline);
    };
  }, [loadLobbyData]);

  // Abonnement Supabase Realtime (importé paresseusement) + polling adaptatif 304
  useEffect(() => {
    let cancelled = false;
    let cleanupChannel: (() => void) | null = null;
    realtimeSubscribedRef.current = false;

    void import('@/lib/client-supabase')
      .then(({ getBrowserSupabase }) => {
        if (cancelled) return;
        const supabase = getBrowserSupabase();
        if (!supabase) return;

        const channel = supabase
          .channel('lobby-game-settings')
          .on(
            'postgres_changes',
            {
              event: '*',
              schema: 'public',
              table: 'game_settings',
              filter: 'id=eq.1',
            },
            (payload) => {
              const row = payload.new as Partial<GameSettings> | undefined;
              if (!row) return;
              setSettings((prev) => ({
                ...prev,
                phase: row.phase ?? prev.phase,
                planned_start_time:
                  'planned_start_time' in row
                    ? (row.planned_start_time ?? null)
                    : prev.planned_start_time,
                planned_end_time:
                  'planned_end_time' in row
                    ? (row.planned_end_time ?? null)
                    : prev.planned_end_time,
                is_started:
                  typeof row.is_started === 'boolean' ? row.is_started : prev.is_started,
                registrations_open:
                  typeof row.registrations_open === 'boolean'
                    ? row.registrations_open
                    : prev.registrations_open,
                broadcast_message:
                  'broadcast_message' in row
                    ? (row.broadcast_message ?? null)
                    : prev.broadcast_message,
                broadcast_updated_at:
                  'broadcast_updated_at' in row
                    ? (row.broadcast_updated_at ?? null)
                    : prev.broadcast_updated_at,
                gps_penalty_minutes:
                  typeof row.gps_penalty_minutes === 'number'
                    ? row.gps_penalty_minutes
                    : prev.gps_penalty_minutes,
                updated_at: row.updated_at ?? prev.updated_at,
              }));

              if (row.is_started === true && !isAdminPreviewRef.current) {
                goToGame();
              }
            }
          )
          .subscribe((status) => {
            realtimeSubscribedRef.current = status === 'SUBSCRIBED';
          });

        cleanupChannel = () => {
          realtimeSubscribedRef.current = false;
          void supabase.removeChannel(channel);
        };
      })
      .catch(() => {
        // Fallback polling uniquement
      });

    let lastPollAt = Date.now();
    const intervalId = setInterval(() => {
      if (document.hidden || redirectedRef.current) return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      const targetInterval = realtimeSubscribedRef.current ? 30_000 : 10_000;
      const now = Date.now();
      if (now - lastPollAt < targetInterval) return;
      lastPollAt = now;
      void loadLobbyData({ checkTeam: false });
    }, 5_000);

    return () => {
      cancelled = true;
      clearInterval(intervalId);
      cleanupChannel?.();
    };
  }, [goToGame, loadLobbyData]);

  const handleManualRefresh = useCallback(() => {
    void loadLobbyData({ manual: true, checkTeam: true });
  }, [loadLobbyData]);

  const handleLogoutConfirmed = async () => {
    setLoggingOut(true);
    try {
      await fetch('/api/team/auth', { method: 'DELETE' });
    } catch {
      // Déconnexion locale même hors réseau
    } finally {
      setLoggingOut(false);
      setShowLogoutConfirm(false);
    }
    try {
      localStorage.removeItem('rallye_active_team_id');
    } catch {
      // Ignore
    }
    window.location.replace('/');
  };

  if (loading || redirectingToGame) {
    return (
      <div className="min-h-dvh bg-alpine-topo text-[#0E0E0E] flex items-center justify-center p-6">
        <div className="bg-white border-2 border-[#0E0E0E] rounded-sm px-6 py-4 shadow-[4px_4px_0px_#0E0E0E] flex items-center gap-3 text-sm font-bold text-[#0E0E0E]">
          <RefreshIcon size={18} className="animate-spin text-[#FF3B00]" />
          {redirectingToGame
            ? 'Départ lancé ! Chargement de la carte…'
            : "Chargement de la salle d'attente…"}
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-dvh bg-alpine-topo text-[#0E0E0E] pb-[max(2.5rem,env(safe-area-inset-bottom))]">
      {/* Bandeau Aperçu Organisateur (lecture seule) */}
      {isAdminPreview && (
        <div className="bg-[#111214] text-white border-b border-white/15 px-4 py-2.5">
          <div className="max-w-lg mx-auto flex items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 font-bold text-[#FF7A52]">
              <EyeIcon size={15} />
              Aperçu Admin (lecture seule)
            </span>
            <Link
              href="/admin"
              className="min-h-[36px] px-3 rounded-sm bg-[#23252C] hover:bg-[#2F323B] border border-white/15 text-white font-bold inline-flex items-center gap-1.5 transition"
            >
              <ArrowLeftIcon size={14} /> Retour Admin
            </Link>
          </div>
        </div>
      )}

      {/* Header Mirus Cor */}
      <header className="sticky top-0 z-40 bg-white border-b-2 border-[#0E0E0E] pt-[env(safe-area-inset-top)]">
        <div className="h-2.5 mirus-chevron-bar" aria-hidden="true" />
        <div className="max-w-lg mx-auto px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <CseMirusLogo variant="compact" />
            <div className="min-w-0">
              <h1 className="font-black text-base leading-tight tracking-tight text-[#0E0E0E] truncate">
                {teamName || 'Rallye des Neiges'}
              </h1>
              <p className="text-[11px] font-mono text-[#6B6A66] uppercase">
                SAN SICARIO // LOBBY
              </p>
            </div>
          </div>

          <span className="shrink-0 px-2.5 py-1 rounded-sm text-[11px] font-mono font-bold uppercase tracking-wider bg-[#0E0E0E] text-white">
            {settings.is_started ? 'En course' : 'En attente'}
          </span>
        </div>
      </header>

      <main className="max-w-lg mx-auto px-4 pt-4 space-y-4">
        {/* Message diffusé par l'organisation */}
        {settings.broadcast_message && (
          <div
            role="status"
            className="bg-[#0E0E0E] text-white border-2 border-[#0E0E0E] rounded-sm overflow-hidden shadow-[4px_4px_0px_#FF3B00]"
          >
            <div className="h-1.5 mirus-hazard" aria-hidden="true" />
            <div className="p-3.5 flex items-start gap-2.5 text-sm font-semibold">
              <span className="px-1.5 py-0.5 bg-[#C42900] text-white font-mono text-[11px] font-black uppercase shrink-0 mt-0.5">
                INFO
              </span>
              <p className="leading-snug text-white/95">{settings.broadcast_message}</p>
            </div>
          </div>
        )}

        {/* Carte principale : compte à rebours indicatif isolé */}
        <LobbyCountdownCard
          plannedStartTime={settings.planned_start_time}
          plannedEndTime={settings.planned_end_time}
          serverOffsetMs={serverOffsetMs}
          refreshing={refreshing}
          onRefresh={handleManualRefresh}
        />

        {/* Règles unifiées du jeu */}
        <section className="bg-white border-2 border-[#0E0E0E] rounded-sm p-5 shadow-[4px_4px_0px_#0E0E0E] space-y-3">
          <h2 className="text-xs font-mono uppercase tracking-wider text-[#0E0E0E] font-bold">
            Règles &amp; déroulement
          </h2>
          <GameRules
            plannedEndTime={settings.planned_end_time}
            gpsPenaltyMinutes={settings.gps_penalty_minutes ?? 10}
            compact
          />
        </section>

        {/* Liste publique des équipes inscrites (noms uniquement) */}
        <section className="bg-white border-2 border-[#0E0E0E] rounded-sm shadow-[4px_4px_0px_#0E0E0E] overflow-hidden">
          <div className="px-4 py-3 bg-[#0E0E0E] text-white flex items-center justify-between gap-2 text-xs font-mono">
            <h2 className="font-bold uppercase tracking-wider flex items-center gap-1.5 tabular-nums">
              <UsersIcon size={15} className="text-[#FF3B00]" />
              Équipes au départ ({teams.length})
            </h2>
            <span
              className={`text-[11px] font-bold uppercase ${
                settings.registrations_open ? 'text-emerald-400' : 'text-neutral-400'
              }`}
            >
              {settings.registrations_open ? '● OUVERT' : '● CLOS'}
            </span>
          </div>

          {teams.length === 0 ? (
            <p className="text-sm text-[#6B6A66] text-center py-6 px-4">
              Aucune équipe inscrite pour le moment.
            </p>
          ) : (
            <ul className="divide-y divide-[#0E0E0E]/12">
              {teams.map((name, idx) => {
                const isOwnTeam =
                  Boolean(teamName) && name.toLowerCase() === teamName.toLowerCase();
                return (
                  <li
                    key={`${name}-${idx}`}
                    className={`px-4 py-3 text-sm flex items-center justify-between gap-2 ${
                      isOwnTeam
                        ? 'bg-[#FFF1EC] font-black text-[#0E0E0E]'
                        : 'text-[#0E0E0E] font-semibold'
                    }`}
                  >
                    <span className="truncate flex items-center gap-2.5">
                      <span
                        className={`font-mono text-xs tabular-nums ${
                          isOwnTeam ? 'text-[#C42900] font-black' : 'text-[#6B6A66]'
                        }`}
                      >
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      <span className="truncate">{name}</span>
                    </span>
                    {isOwnTeam ? (
                      <span className="px-1.5 py-0.5 bg-[#C42900] text-white font-mono text-[10px] uppercase tracking-wider font-bold shrink-0 rounded-[2px]">
                        TON ÉQUIPE
                      </span>
                    ) : (
                      <span className="font-mono text-[11px] text-[#6B6A66] shrink-0">PRÊT</span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          <p className="text-[11px] font-mono text-[#6B6A66] text-center py-2.5 bg-[#F6F5F2] border-t border-[#0E0E0E]/10 tabular-nums">
            {plural(teams.length, 'équipe prête', 'équipes prêtes')} au départ
          </p>
        </section>

        {!isAdminPreview && (
          <footer className="pt-2 flex justify-center">
            <button
              type="button"
              onClick={() => setShowLogoutConfirm(true)}
              className="min-h-[44px] px-4 inline-flex items-center gap-1.5 text-xs font-bold text-[#6B6A66] hover:text-red-700 rounded-sm transition"
            >
              <LogOutIcon size={15} />
              Changer d&apos;équipe
            </button>
          </footer>
        )}
      </main>

      {showLogoutConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="lobby-logout-title"
          className="fixed inset-0 z-[100] bg-black/75 flex items-center justify-center p-4"
        >
          <div className="bg-white border-2 border-[#0E0E0E] rounded-sm max-w-sm w-full p-5 space-y-4 shadow-[5px_5px_0px_#0E0E0E]">
            <div className="space-y-1.5">
              <h2 id="lobby-logout-title" className="text-lg font-black text-[#0E0E0E]">
                Changer d&apos;équipe ?
              </h2>
              <p className="text-sm text-[#6B6A66]">
                Tu seras déconnecté de{' '}
                <strong className="text-[#0E0E0E]">{teamName || 'ton équipe'}</strong> sur ce
                téléphone.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={loggingOut}
                onClick={() => setShowLogoutConfirm(false)}
                className="min-h-[46px] px-4 bg-[#F6F5F2] hover:bg-[#E8E6E0] border border-[#0E0E0E]/20 text-[#0E0E0E] rounded-sm text-sm font-bold transition"
              >
                Annuler
              </button>
              <button
                type="button"
                disabled={loggingOut}
                onClick={() => void handleLogoutConfirmed()}
                className="min-h-[46px] px-4 bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white rounded-sm text-sm font-bold transition"
              >
                {loggingOut ? 'Déconnexion…' : 'Déconnecter'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
