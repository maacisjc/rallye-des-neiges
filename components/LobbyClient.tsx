'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import GameRules from '@/components/GameRules';
import {
  ArrowLeftIcon,
  ClockIcon,
  EyeIcon,
  LogOutIcon,
  MegaphoneIcon,
  RefreshIcon,
  UsersIcon,
} from '@/components/Icons';
import { getBrowserSupabase } from '@/lib/client-supabase';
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
  const [nowMs, setNowMs] = useState<number>(0);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [redirectingToGame, setRedirectingToGame] = useState(false);

  const redirectedRef = useRef(false);
  const isAdminPreviewRef = useRef(false);

  const goToGame = useCallback(() => {
    if (isAdminPreviewRef.current) return;
    if (redirectedRef.current) return;
    redirectedRef.current = true;
    setRedirectingToGame(true);
    window.location.replace('/');
  }, []);

  const loadLobbyData = useCallback(
    async (options?: { manual?: boolean }) => {
      const manual = options?.manual ?? false;
      if (manual) setRefreshing(true);

      try {
        const previewRequested =
          typeof window !== 'undefined' &&
          new URLSearchParams(window.location.search).get('preview') === '1';

        const [teamRes, lobbyRes] = await Promise.all([
          previewRequested
            ? Promise.resolve(null)
            : fetch('/api/team/state', {
                cache: 'no-store',
                signal: AbortSignal.timeout(8000),
              }),
          fetch('/api/lobby', {
            cache: 'no-store',
            signal: AbortSignal.timeout(8000),
          }),
        ]);

        let lobbyData: LobbyResponse | null = null;
        if (lobbyRes.ok) {
          lobbyData = (await lobbyRes.json()) as LobbyResponse;
          const serverTime = new Date(lobbyData.serverNow).getTime();
          if (Number.isFinite(serverTime)) {
            const clientNow = Date.now();
            setServerOffsetMs(serverTime - clientNow);
            setNowMs(clientNow);
          }
          setSettings(lobbyData.settings);
          setTeams(Array.isArray(lobbyData.teams) ? lobbyData.teams : []);
        }

        // Mode aperçu organisateur en lecture seule (ne redirige jamais vers / ni vers la course)
        if (
          lobbyData?.isAdminPreview &&
          (previewRequested || !teamRes || teamRes.status === 401 || teamRes.status === 404)
        ) {
          isAdminPreviewRef.current = true;
          setIsAdminPreview(true);
          setTeamName('');
          return;
        }

        if (!teamRes || teamRes.status === 401 || teamRes.status === 404) {
          window.location.replace('/');
          return;
        }

        if (teamRes.ok) {
          const teamData = (await teamRes.json()) as TeamStateResponse;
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
      }
    },
    [goToGame]
  );

  // Chargement initial + événements focus / retour réseau
  useEffect(() => {
    let active = true;
    (async () => {
      await Promise.resolve();
      if (!active) return;
      await loadLobbyData();
    })();

    const onVisibleOrOnline = () => {
      if (!document.hidden) {
        void loadLobbyData();
      }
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

  // Abonnement Supabase Realtime sur public.game_settings (redirection automatique au top départ + broadcast live)
  useEffect(() => {
    const supabase = getBrowserSupabase();
    const hasRealtime = Boolean(supabase);

    let channel: ReturnType<NonNullable<typeof supabase>['channel']> | null = null;
    if (supabase) {
      channel = supabase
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
              is_started: typeof row.is_started === 'boolean' ? row.is_started : prev.is_started,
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
        .subscribe();
    }

    const pollMs = hasRealtime ? 15_000 : 5_000;
    const intervalId = setInterval(() => {
      if (!document.hidden && !redirectedRef.current) {
        void loadLobbyData();
      }
    }, pollMs);

    return () => {
      clearInterval(intervalId);
      if (supabase && channel) {
        void supabase.removeChannel(channel);
      }
    };
  }, [goToGame, loadLobbyData]);

  // Horloge locale synchronisée sur l'heure serveur (ne démarre JAMAIS le jeu automatiquement)
  useEffect(() => {
    const initTimer = setTimeout(() => {
      setNowMs(Date.now());
    }, 0);
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => {
      clearTimeout(initTimer);
      clearInterval(timer);
    };
  }, []);

  const plannedMs = useMemo(() => {
    if (!settings.planned_start_time) return null;
    const parsed = new Date(settings.planned_start_time).getTime();
    return Number.isFinite(parsed) ? parsed : null;
  }, [settings.planned_start_time]);

  const remainingMs =
    plannedMs !== null && nowMs > 0 ? plannedMs - (nowMs + serverOffsetMs) : null;
  const countdownReachedZero = remainingMs === null || remainingMs <= 0;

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
      <div className="min-h-dvh bg-alpine-topo text-slate-900 flex items-center justify-center p-6">
        <div className="bg-white border border-slate-200 rounded-2xl px-6 py-4 shadow-sm flex items-center gap-3 text-sm font-semibold text-slate-700">
          <RefreshIcon size={18} className="animate-spin text-blue-700" />
          {redirectingToGame
            ? 'Départ lancé ! Chargement de la carte…'
            : "Chargement de la salle d'attente…"}
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-dvh bg-alpine-topo text-slate-900 pb-[max(2.5rem,env(safe-area-inset-bottom))]">
      {/* Bandeau Aperçu Organisateur (lecture seule) */}
      {isAdminPreview && (
        <div className="bg-slate-900 text-white border-b border-slate-700 px-4 py-2.5">
          <div className="max-w-lg mx-auto flex items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 font-bold text-blue-300">
              <EyeIcon size={15} />
              Aperçu Organisateur (lecture seule)
            </span>
            <Link
              href="/admin"
              className="min-h-[36px] px-3 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-white font-bold inline-flex items-center gap-1.5 transition"
            >
              <ArrowLeftIcon size={14} /> Retour Admin
            </Link>
          </div>
        </div>
      )}

      {/* Header Forfait de Ski */}
      <header className="sticky top-0 z-40 bg-white/95 backdrop-blur border-b border-slate-200 pt-[env(safe-area-inset-top)]">
        <div className="max-w-lg mx-auto px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Image
              src="/cse-logo.webp"
              alt="Logo CSE Animations"
              width={93}
              height={50}
              className="h-8 sm:h-9 w-auto object-contain shrink-0"
            />
            <div className="min-w-0">
              <h1 className="font-extrabold text-base leading-tight text-slate-900 truncate">
                {teamName || 'Rallye des Neiges'}
              </h1>
              <p className="text-[11px] font-medium text-slate-500">
                San Sicario • Salle d&apos;attente
              </p>
            </div>
          </div>

          <span className="shrink-0 px-2.5 py-1 rounded-full text-[11px] font-bold border bg-amber-50 text-amber-800 border-amber-200">
            {settings.is_started ? 'Course lancée' : 'En attente'}
          </span>
        </div>
      </header>

      <main className="max-w-lg mx-auto px-4 pt-4 space-y-4">
        {/* Message diffusé par l'organisation */}
        {settings.broadcast_message && (
          <div
            role="status"
            className="bg-orange-50 border-2 border-orange-300 rounded-2xl p-4 flex items-start gap-3 text-sm font-semibold text-orange-950 shadow-sm"
          >
            <MegaphoneIcon size={19} className="shrink-0 mt-0.5 text-orange-600" />
            <div className="min-w-0 space-y-0.5">
              <p className="text-[11px] font-extrabold uppercase tracking-wider text-orange-700">
                Message de l&apos;organisation
              </p>
              <p className="leading-snug">{settings.broadcast_message}</p>
            </div>
          </div>
        )}

        {/* Carte principale : compte à rebours indicatif */}
        <section className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
          <div className="bg-blue-700 text-white px-5 py-4 flex items-center justify-between gap-3">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-blue-100">
                Départ indicatif
              </p>
              <h2 className="text-lg font-extrabold leading-tight mt-0.5">
                Rallye des Neiges
              </h2>
            </div>
            <div className="w-10 h-10 rounded-xl bg-white/15 border border-white/25 flex items-center justify-center shrink-0">
              <ClockIcon size={20} className="text-white" />
            </div>
          </div>

          <div className="p-5 sm:p-6 text-center space-y-3">
            {countdownReachedZero ? (
              <div className="space-y-2 py-2">
                <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-amber-50 border border-amber-200 text-amber-900 text-xs font-bold">
                  <RefreshIcon size={13} className="animate-spin text-amber-600" />
                  <span>00:00:00</span>
                </div>
                <p className="text-lg sm:text-xl font-extrabold text-slate-900 leading-snug">
                  En attente du top départ de l&apos;organisation...
                </p>
                <p className="text-xs text-slate-500">
                  La carte s&apos;ouvrira automatiquement dès que l&apos;organisation lance le jeu.
                </p>
              </div>
            ) : (
              <div className="space-y-2 py-1">
                <p className="text-5xl sm:text-6xl font-extrabold tracking-tight text-blue-700 font-mono tabular-nums">
                  {formatCountdown(remainingMs!)}
                </p>
                <p className="text-xs font-semibold text-slate-600">
                  Départ prévu vers{' '}
                  <span className="text-slate-900 tabular-nums">
                    {formatTimeShortFR(settings.planned_start_time)}
                  </span>
                  {settings.planned_end_time && (
                    <>
                      {' • '}Fin prévue à{' '}
                      <span className="text-slate-900 tabular-nums">
                        {formatTimeShortFR(settings.planned_end_time)}
                      </span>
                    </>
                  )}
                </p>
              </div>
            )}

            <button
              type="button"
              disabled={refreshing}
              onClick={() => void loadLobbyData({ manual: true })}
              className="mt-1 inline-flex items-center justify-center gap-2 min-h-[44px] px-4 bg-slate-100 hover:bg-slate-200 disabled:opacity-60 border border-slate-200 rounded-xl text-xs font-bold text-slate-700 transition"
            >
              <RefreshIcon size={14} className={refreshing ? 'animate-spin' : ''} />
              {refreshing ? 'Actualisation…' : 'Actualiser'}
            </button>
          </div>
        </section>

        {/* Règles unifiées du jeu */}
        <section className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-3">
          <h2 className="text-xs uppercase tracking-wider text-slate-600 font-bold">
            Règles &amp; déroulement
          </h2>
          <GameRules
            plannedEndTime={settings.planned_end_time}
            gpsPenaltyMinutes={settings.gps_penalty_minutes ?? 10}
            compact
          />
        </section>

        {/* Liste publique des équipes inscrites (noms uniquement) */}
        <section className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-xs uppercase tracking-wider text-slate-600 font-bold flex items-center gap-1.5 tabular-nums">
              <UsersIcon size={15} className="text-blue-700" />
              Équipes inscrites ({teams.length})
            </h2>
            <span
              className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${
                settings.registrations_open
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : 'bg-slate-100 text-slate-600 border-slate-300'
              }`}
            >
              {settings.registrations_open ? 'Inscriptions ouvertes' : 'Inscriptions closes'}
            </span>
          </div>

          {teams.length === 0 ? (
            <p className="text-sm text-slate-500 text-center py-4">
              Aucune équipe inscrite pour le moment.
            </p>
          ) : (
            <ul className="divide-y divide-slate-100 border border-slate-200/80 rounded-xl overflow-hidden">
              {teams.map((name, idx) => {
                const isOwnTeam =
                  Boolean(teamName) && name.toLowerCase() === teamName.toLowerCase();
                return (
                  <li
                    key={`${name}-${idx}`}
                    className={`px-3.5 py-2.5 text-sm flex items-center justify-between gap-2 ${
                      isOwnTeam
                        ? 'bg-blue-50/70 font-bold text-blue-900'
                        : 'text-slate-800 font-medium'
                    }`}
                  >
                    <span className="truncate">{name}</span>
                    {isOwnTeam && (
                      <span className="text-[10px] uppercase tracking-wider font-bold text-blue-700 shrink-0">
                        Ton équipe
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          <p className="text-[11px] text-slate-400 text-center tabular-nums">
            {plural(teams.length, 'équipe prête', 'équipes prêtes')} au départ
          </p>
        </section>

        {!isAdminPreview && (
          <footer className="pt-2 flex justify-center">
            <button
              type="button"
              onClick={() => setShowLogoutConfirm(true)}
              className="min-h-[44px] px-4 inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-red-700 rounded-xl transition"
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
          className="fixed inset-0 z-[100] bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="bg-white border border-slate-200 rounded-2xl max-w-sm w-full p-5 space-y-4 shadow-xl">
            <div className="space-y-1.5">
              <h2 id="lobby-logout-title" className="text-lg font-extrabold text-slate-900">
                Changer d&apos;équipe ?
              </h2>
              <p className="text-sm text-slate-600">
                Tu seras déconnecté de <strong>{teamName || 'ton équipe'}</strong> sur ce
                téléphone.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={loggingOut}
                onClick={() => setShowLogoutConfirm(false)}
                className="min-h-[46px] px-4 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl text-sm font-bold transition"
              >
                Annuler
              </button>
              <button
                type="button"
                disabled={loggingOut}
                onClick={() => void handleLogoutConfirmed()}
                className="min-h-[46px] px-4 bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white rounded-xl text-sm font-bold transition"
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
