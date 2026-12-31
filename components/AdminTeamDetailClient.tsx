'use client';

import { use, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  CheckCircleIcon,
  FastForwardIcon,
  MapPinIcon,
  RefreshIcon,
  RotateCcwIcon,
  ShieldAlertIcon,
  SkipForwardIcon,
  TrashIcon,
  TrophyIcon,
  XIcon,
} from '@/components/Icons';
import { plural } from '@/lib/format';
import {
  formatDateTimeFR,
  formatDurationFR,
  formatTimeShortFR,
} from '@/lib/san-sicario';
import type { AdminTeamDetailResponse, GameStatus } from '@/lib/types';

export default function AdminTeamDetailClient({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const router = useRouter();

  const [detail, setDetail] = useState<AdminTeamDetailResponse | null>(null);
  const [gameStatus, setGameStatus] = useState<GameStatus | null>(null);
  const [gpsPenaltyDefault, setGpsPenaltyDefault] = useState<number>(10);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<{
    text: string;
    tone: 'success' | 'error';
  } | null>(null);

  const [advancing, setAdvancing] = useState(false);
  const [validatingArrival, setValidatingArrival] = useState(false);
  const [skipping, setSkipping] = useState(false);
  const [reverting, setReverting] = useState(false);
  const [updatingScanId, setUpdatingScanId] = useState<string | null>(null);
  const [customAlertPenalties, setCustomAlertPenalties] = useState<Record<string, string>>({});
  const [resetting, setResetting] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [updatingPassword, setUpdatingPassword] = useState(false);
  const [togglingTest, setTogglingTest] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const [showResetModal, setShowResetModal] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);

  const loadDetail = useCallback(
    async (options?: { silent?: boolean }) => {
      const silent = options?.silent ?? false;
      if (!silent) setRefreshing(true);

      try {
        const detailRes = await fetch(`/api/admin/teams/${encodeURIComponent(id)}`, {
          cache: 'no-store',
        });

        if (detailRes.status === 401) {
          router.replace('/admin');
          return;
        }

        const data = await detailRes.json().catch(() => ({}));
        if (!detailRes.ok) {
          setError(data.error || 'Impossible de charger la fiche équipe.');
          setDetail(null);
          return;
        }

        const typed = data as AdminTeamDetailResponse;
        if (typed.gameStatus) {
          setGameStatus(typed.gameStatus);
        }
        if (typeof typed.gpsPenaltyDefault === 'number') {
          setGpsPenaltyDefault(typed.gpsPenaltyDefault);
        }

        setError(null);
        setDetail(typed);
      } catch {
        setError('Erreur réseau lors du chargement de la fiche équipe.');
      } finally {
        setLoading(false);
        if (!silent) setRefreshing(false);
      }
    },
    [id, router]
  );

  useEffect(() => {
    let active = true;
    (async () => {
      await Promise.resolve();
      if (!active) return;
      await loadDetail();
    })();
    return () => {
      active = false;
    };
  }, [loadDetail]);

  const handleForceAdvance = async () => {
    if (!detail) return;
    const nextStep = detail.team.current_step + 1;
    const target = detail.team.active_beacon_name
      ? ` (${detail.team.active_beacon_name})`
      : '';
    if (
      !window.confirm(
        `Valider manuellement l'étape ${nextStep}/${detail.team.total_steps}${target} pour « ${detail.team.name} » ? (Sans pénalité de temps)`
      )
    ) {
      return;
    }

    setAdvancing(true);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'force_advance_step',
          teamId: detail.team.id,
          note: 'Validation manuelle admin (fiche équipe)',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setStatusMsg({ text: data.error || 'Validation impossible.', tone: 'error' });
        return;
      }
      setStatusMsg({
        text: `Étape ${data.stepNumber}/${data.totalSteps} (${data.beaconName}) validée.`,
        tone: 'success',
      });
      await loadDetail({ silent: true });
    } catch {
      setStatusMsg({ text: 'Erreur réseau lors de la validation.', tone: 'error' });
    } finally {
      setAdvancing(false);
    }
  };

  const handleForceValidateArrival = async () => {
    if (!detail) return;
    if (
      !window.confirm(
        `Valider manuellement l'Arrivée (Fût) pour « ${detail.team.name} » ?\n\nCela arrête immédiatement leur chrono sans pénalité (cas batterie morte / balise abîmée).`
      )
    ) {
      return;
    }

    setValidatingArrival(true);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'force_validate_arrival',
          teamId: detail.team.id,
          note: 'Validation manuelle Arrivée (fiche équipe)',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setStatusMsg({
          text: data.error || "Validation manuelle de l'Arrivée impossible.",
          tone: 'error',
        });
        return;
      }
      setStatusMsg({
        text: `Arrivée (${data.beaconName || 'Fût'}) validée manuellement pour « ${detail.team.name} ».`,
        tone: 'success',
      });
      await loadDetail({ silent: true });
    } catch {
      setStatusMsg({ text: "Erreur réseau lors de la validation d'Arrivée.", tone: 'error' });
    } finally {
      setValidatingArrival(false);
    }
  };

  const handleSkipCurrentBeacon = async () => {
    if (!detail) return;
    const target = detail.team.active_beacon_name || 'la balise actuelle';
    if (
      !window.confirm(
        `Remontée fermée : déplacer « ${target} » en fin de parcours pour « ${detail.team.name} » ?\n\nL'équipe passe à la balise suivante sans débloquer d'indice gratuitement.`
      )
    ) {
      return;
    }

    setSkipping(true);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'skip_current_beacon',
          teamId: detail.team.id,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setStatusMsg({ text: data.error || 'Déplacement impossible.', tone: 'error' });
        return;
      }
      setStatusMsg({
        text: `« ${data.skippedBeaconName} » déplacée en fin de parcours. Nouvelle cible : « ${data.nextBeaconName} ».`,
        tone: 'success',
      });
      await loadDetail({ silent: true });
    } catch {
      setStatusMsg({ text: 'Erreur réseau lors du déplacement.', tone: 'error' });
    } finally {
      setSkipping(false);
    }
  };

  const handleRevertLastStep = async () => {
    if (!detail) return;
    if (!detail.team.is_arrival_validated && detail.team.current_step === 0) return;
    const msg = detail.team.is_arrival_validated
      ? `Annuler la validation d'Arrivée de « ${detail.team.name} » ?`
      : `Annuler la dernière étape (${detail.team.current_step}/${detail.team.total_steps}) de l'équipe « ${detail.team.name} » ?`;
    if (!window.confirm(msg)) return;

    setReverting(true);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'revert_last_step',
          teamId: detail.team.id,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setStatusMsg({
          text: data.error || "Annulation de la dernière étape impossible.",
          tone: 'error',
        });
        return;
      }
      setStatusMsg({
        text: data.revertedArrival
          ? `Validation d'Arrivée annulée pour « ${detail.team.name} ».`
          : `Étape ${data.revertedStep ?? detail.team.current_step} annulée.`,
        tone: 'success',
      });
      await loadDetail({ silent: true });
    } catch {
      setStatusMsg({
        text: "Erreur réseau lors de l'annulation.",
        tone: 'error',
      });
    } finally {
      setReverting(false);
    }
  };

  const handleConfirmGpsAlert = async (
    scanId: string,
    confirmed: boolean,
    customMinutes?: number
  ) => {
    const appliedPenalty = confirmed
      ? Math.max(0, Math.min(180, Math.round(customMinutes ?? gpsPenaltyDefault)))
      : 0;
    setUpdatingScanId(scanId);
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
        setStatusMsg({
          text: data.error || 'Impossible de mettre à jour la pénalité GPS.',
          tone: 'error',
        });
        return;
      }
      setStatusMsg({
        text: confirmed
          ? `Alerte GPS confirmée : +${data.penaltyMinutes} min appliquées au chrono.`
          : 'Pénalité GPS annulée.',
        tone: 'success',
      });
      await loadDetail({ silent: true });
    } catch {
      setStatusMsg({ text: 'Erreur réseau lors de la mise à jour GPS.', tone: 'error' });
    } finally {
      setUpdatingScanId(null);
    }
  };

  const handleResetTeam = async () => {
    if (!detail) return;
    setResetting(true);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'reset_team',
          teamId: detail.team.id,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setStatusMsg({ text: data.error || 'Réinitialisation impossible.', tone: 'error' });
        return;
      }
      setStatusMsg({
        text: `Progression remise à 0 (${plural(Number(data.deletedScans ?? 0), 'scan supprimé', 'scans supprimés')}).`,
        tone: 'success',
      });
      await loadDetail({ silent: true });
    } catch {
      setStatusMsg({ text: 'Erreur réseau lors de la réinitialisation.', tone: 'error' });
    } finally {
      setResetting(false);
      setShowResetModal(false);
    }
  };

  const handleResetPassword = async () => {
    if (!detail) return;
    setUpdatingPassword(true);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/admin/teams/${encodeURIComponent(detail.team.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'reset_password',
          newPassword,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setStatusMsg({
          text: data.error || 'Réinitialisation du mot de passe impossible.',
          tone: 'error',
        });
        return;
      }

      setStatusMsg({
        text: `Mot de passe temporaire de « ${detail.team.name} » mis à jour : ${newPassword}`,
        tone: 'success',
      });
      setNewPassword('');
    } catch {
      setStatusMsg({
        text: 'Erreur réseau lors de la réinitialisation du mot de passe.',
        tone: 'error',
      });
    } finally {
      setUpdatingPassword(false);
    }
  };

  const handleDeleteTeam = async () => {
    if (!detail) return;
    setDeleting(true);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/admin/teams/${encodeURIComponent(detail.team.id)}`, {
        method: 'DELETE',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setStatusMsg({ text: data.error || 'Suppression impossible.', tone: 'error' });
        setDeleting(false);
        return;
      }
      router.replace('/admin');
    } catch {
      setStatusMsg({ text: 'Erreur réseau lors de la suppression.', tone: 'error' });
      setDeleting(false);
    } finally {
      setShowDeleteModal(false);
    }
  };

  const handleToggleIsTest = async () => {
    if (!detail) return;
    const nextIsTest = !detail.team.is_test;
    setTogglingTest(true);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'set_team_is_test',
          teamId: detail.team.id,
          isTest: nextIsTest,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setStatusMsg({
          text: data.error || "Impossible de modifier le statut d'équipe test.",
          tone: 'error',
        });
        return;
      }
      setDetail((prev) =>
        prev ? { ...prev, team: { ...prev.team, is_test: nextIsTest } } : prev
      );
      setStatusMsg({
        text: nextIsTest
          ? `« ${detail.team.name} » est désormais dans la section Équipes de test.`
          : `« ${detail.team.name} » est remise dans les Équipes du jeu.`,
        tone: 'success',
      });
    } catch {
      setStatusMsg({ text: 'Erreur réseau lors du changement de statut.', tone: 'error' });
    } finally {
      setTogglingTest(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-dvh bg-[#111214] text-slate-300 flex items-center justify-center gap-2.5 text-sm font-semibold">
        <RefreshIcon size={18} className="animate-spin text-[#FF7A52]" />
        Chargement de la fiche équipe…
      </div>
    );
  }

  const isArrivalValidated = Boolean(detail?.team.is_arrival_validated || detail?.team.finished_at);
  const remainingBeacons = detail ? detail.team.total_steps - detail.team.current_step : 0;

  const teamStatusLabel = isArrivalValidated
    ? 'Arrivée validée (Fût)'
    : detail?.team.is_completed
      ? 'Parcours fini (cherche le Fût)'
      : detail && detail.team.current_step > 0
        ? 'En course'
        : 'Pas commencé';

  const teamStatusClass = isArrivalValidated
    ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200'
    : detail?.team.is_completed
      ? 'bg-orange-500/15 border-orange-500/40 text-orange-300'
      : detail && detail.team.current_step > 0
        ? 'bg-[#FF3B00]/15 border-[#FF3B00]/40 text-[#FF7A52]'
        : 'bg-[#181A1F] border-white/[0.12] text-slate-300';

  const gameStatusBadge =
    gameStatus === 'waiting'
      ? {
          label: 'Partie : En attente',
          className: 'bg-amber-500/15 border-amber-500/40 text-amber-300',
        }
      : gameStatus === 'finished'
        ? {
            label: 'Partie : Terminée',
            className: 'bg-[#23252C] border-slate-600 text-slate-200',
          }
        : gameStatus === 'running'
          ? {
              label: 'Partie : En cours',
              className: 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300',
            }
          : null;

  const gpsAlertScans = detail ? detail.scans.filter((s) => s.gps_alert) : [];

  return (
    <div className="min-h-dvh bg-[#111214] text-[#F3F4F6] pb-[max(4rem,env(safe-area-inset-bottom))]">
      <header className="sticky top-0 z-40 w-full bg-[#16181C] border-b border-white/[0.08] pt-[env(safe-area-inset-top)]">
        <div className="h-[3px] bg-[#FF3B00]" aria-hidden="true" />
        <div className="max-w-3xl mx-auto px-4 py-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-3 min-w-0">
            <Link
              href="/admin"
              className="min-h-[40px] px-3 bg-[#1E2026] hover:bg-[#272A32] border border-white/10 rounded-md text-xs font-bold shrink-0 inline-flex items-center gap-1.5 text-neutral-200 transition"
            >
              <ArrowLeftIcon size={15} /> Admin
            </Link>
            <div className="min-w-0">
              <h1 className="font-extrabold text-base sm:text-lg text-white truncate">
                {detail ? detail.team.name : 'Fiche équipe'}
              </h1>
              <p className="text-[11px] text-neutral-400">Admin — Détail équipe</p>
            </div>
          </div>

          <button
            type="button"
            disabled={refreshing}
            onClick={() => void loadDetail()}
            aria-label="Rafraîchir la fiche"
            className="min-h-[40px] min-w-[40px] px-3 bg-[#1E2026] hover:bg-[#272A32] border border-white/10 disabled:opacity-60 rounded-md flex items-center justify-center shrink-0 text-neutral-200 transition"
          >
            <RefreshIcon size={16} className={refreshing ? 'animate-spin' : ''} />
          </button>
        </div>
      </header>

      <main className="max-w-3xl mx-auto p-4 space-y-5">
        {error && (
          <div className="bg-red-500/10 border border-red-500/40 rounded-2xl p-4 text-sm text-red-200 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <AlertTriangleIcon size={17} className="shrink-0" />
              <span>{error}</span>
            </div>
            <Link
              href="/admin"
              className="min-h-[44px] px-3.5 bg-[#23252C] hover:bg-[#2F323B] rounded-xl text-xs text-white font-bold shrink-0 inline-flex items-center"
            >
              Retour
            </Link>
          </div>
        )}

        {statusMsg && (
          <div
            role="status"
            className={`rounded-2xl px-4 py-3 text-sm flex justify-between items-center gap-3 border ${
              statusMsg.tone === 'error'
                ? 'bg-red-500/10 border-red-500/40 text-red-200'
                : 'bg-emerald-500/10 border-emerald-500/40 text-emerald-200'
            }`}
          >
            <div className="flex items-center gap-2">
              {statusMsg.tone === 'success' ? (
                <CheckCircleIcon size={16} className="shrink-0" />
              ) : (
                <AlertTriangleIcon size={16} className="shrink-0" />
              )}
              <span>{statusMsg.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setStatusMsg(null)}
              aria-label="Fermer"
              className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center text-slate-400 hover:text-white"
            >
              <XIcon size={15} />
            </button>
          </div>
        )}

        {detail && (
          <>
            {/* STATUT ÉQUIPE & CHRONO DEPUIS TOP DÉPART */}
            <section className="bg-[#181A1F] border border-white/[0.08] rounded-2xl p-4 sm:p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`text-xs font-bold px-2.5 py-1 rounded-lg border inline-flex items-center gap-1.5 ${teamStatusClass}`}
                  >
                    {isArrivalValidated && <TrophyIcon size={13} />}
                    {teamStatusLabel}
                  </span>
                  {detail.team.is_test && (
                    <span className="text-xs font-bold uppercase px-2.5 py-1 rounded-lg border bg-indigo-500/20 border-indigo-400/40 text-indigo-200">
                      Équipe de test
                    </span>
                  )}
                  {gameStatusBadge && (
                    <span
                      className={`text-[11px] font-bold px-2.5 py-1 rounded-lg border ${gameStatusBadge.className}`}
                    >
                      {gameStatusBadge.label}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  disabled={togglingTest}
                  onClick={() => void handleToggleIsTest()}
                  className={`min-h-[44px] px-3.5 rounded-xl text-xs font-bold border transition disabled:opacity-50 ${
                    detail.team.is_test
                      ? 'bg-indigo-600/25 border-indigo-400/50 text-indigo-200 hover:bg-indigo-600/35'
                      : 'bg-[#111214] border-white/[0.12] text-slate-300 hover:bg-[#23252C]'
                  }`}
                >
                  {togglingTest
                    ? '…'
                    : detail.team.is_test
                      ? 'Remettre dans le jeu'
                      : 'Passer en test'}
                </button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="bg-[#111214] border border-white/[0.08] rounded-xl p-3">
                  <p className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                    Progression
                  </p>
                  <p className="text-lg font-extrabold text-white mt-0.5 tabular-nums">
                    {detail.team.current_step} / {detail.team.total_steps}
                  </p>
                </div>
                <div className="bg-[#111214] border border-white/[0.08] rounded-xl p-3">
                  <p className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                    Balise cible
                  </p>
                  <p className="text-sm font-bold text-orange-300 mt-1 truncate">
                    {isArrivalValidated
                      ? `Arrivée à ${formatTimeShortFR(detail.team.finished_at)}`
                      : detail.team.is_completed
                        ? 'Recherche du Fût'
                        : detail.team.active_beacon_name || '—'}
                  </p>
                </div>
                <div className="bg-[#111214] border border-white/[0.08] rounded-xl p-3">
                  <p className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                    Temps brut (top départ)
                  </p>
                  <p className="text-sm font-bold text-slate-100 mt-1 tabular-nums">
                    {formatDurationFR(detail.stats.raw_elapsed_ms ?? detail.stats.total_elapsed_ms)}
                  </p>
                  {(detail.stats.penalty_minutes ?? 0) > 0 && (
                    <p className="text-[11px] font-bold text-amber-400 mt-0.5 tabular-nums">
                      +{detail.stats.penalty_minutes} min pénalité GPS
                    </p>
                  )}
                </div>
                <div className="bg-[#111214] border border-white/[0.08] rounded-xl p-3">
                  <p className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                    Temps net
                  </p>
                  <p className="text-sm font-extrabold text-emerald-300 mt-1 tabular-nums">
                    {formatDurationFR(detail.stats.total_elapsed_ms)}
                  </p>
                </div>
              </div>

              {detail.stats.last_position && (
                <div className="bg-[#111214] border border-white/[0.08] rounded-xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300">
                  <span className="inline-flex items-center gap-1.5 font-semibold">
                    <MapPinIcon size={14} className="text-[#FF7A52]" />
                    Dernière position connue ({detail.stats.last_position.beacon_name}) :
                  </span>
                  <span className="font-mono text-slate-400 tabular-nums">
                    {detail.stats.last_position.latitude.toFixed(5)},{' '}
                    {detail.stats.last_position.longitude.toFixed(5)}
                    {detail.stats.last_position.accuracy != null
                      ? ` (±${Math.round(detail.stats.last_position.accuracy)} m)`
                      : ''}{' '}
                    • {formatTimeShortFR(detail.stats.last_position.scanned_at)}
                  </span>
                </div>
              )}

              {detail.team.total_steps > 0 && (
                <div className="w-full h-2 bg-[#111214] rounded-full overflow-hidden border border-white/[0.08]">
                  <div
                    className={`h-full transition-all ${
                      isArrivalValidated
                        ? 'bg-emerald-500'
                        : detail.team.is_completed
                          ? 'bg-orange-500'
                          : 'bg-blue-500'
                    }`}
                    style={{
                      width: `${Math.min(
                        100,
                        Math.round((detail.team.current_step / detail.team.total_steps) * 100)
                      )}%`,
                    }}
                  />
                </div>
              )}

              <div className="pt-1 flex flex-wrap gap-2">
                {detail.team.total_steps > 0 && !isArrivalValidated && detail.team.current_step < detail.team.total_steps && (
                  <>
                    <button
                      type="button"
                      disabled={advancing || validatingArrival || skipping || reverting}
                      onClick={() => void handleForceAdvance()}
                      className="min-h-[46px] px-4 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white rounded-xl text-xs sm:text-sm font-bold transition inline-flex items-center gap-2"
                    >
                      <SkipForwardIcon size={16} />
                      {advancing ? 'Validation…' : "Valider l'étape (sans pénalité)"}
                    </button>

                    {remainingBeacons >= 2 && (
                      <button
                        type="button"
                        disabled={advancing || validatingArrival || skipping || reverting}
                        onClick={() => void handleSkipCurrentBeacon()}
                        className="min-h-[46px] px-4 bg-cyan-700 hover:bg-cyan-600 disabled:opacity-50 text-white rounded-xl text-xs sm:text-sm font-bold transition inline-flex items-center gap-2"
                      >
                        <FastForwardIcon size={16} />
                        {skipping ? 'Déplacement…' : 'Remontée fermée : déplacer en fin'}
                      </button>
                    )}
                  </>
                )}
                {detail.team.total_steps > 0 && !isArrivalValidated && (
                  <button
                    type="button"
                    disabled={advancing || validatingArrival || skipping || reverting}
                    onClick={() => void handleForceValidateArrival()}
                    className="min-h-[46px] px-4 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white rounded-xl text-xs sm:text-sm font-bold transition inline-flex items-center gap-2"
                  >
                    <TrophyIcon size={16} />
                    {validatingArrival ? 'Validation…' : "Valider l'Arrivée (Fût)"}
                  </button>
                )}
                <button
                  type="button"
                  disabled={
                    advancing ||
                    validatingArrival ||
                    skipping ||
                    reverting ||
                    (!isArrivalValidated && detail.team.current_step === 0)
                  }
                  onClick={() => void handleRevertLastStep()}
                  className="min-h-[46px] px-4 bg-[#23252C] hover:bg-[#2F323B] disabled:opacity-50 text-slate-100 rounded-xl text-xs sm:text-sm font-bold transition inline-flex items-center gap-2"
                >
                  <RotateCcwIcon size={16} />
                  {reverting
                    ? 'Annulation…'
                    : isArrivalValidated
                      ? "Annuler l'Arrivée"
                      : 'Annuler la dernière étape'}
                </button>
              </div>
            </section>

            {/* ALERTES GPS & PÉNALITÉS DE L'ÉQUIPE */}
            {gpsAlertScans.length > 0 && (
              <section className="bg-amber-950/35 border border-amber-500/40 rounded-2xl p-4 sm:p-5 space-y-3">
                <div className="flex items-start gap-2.5">
                  <AlertTriangleIcon size={18} className="text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <h2 className="text-base font-bold text-amber-200 tabular-nums">
                      Alertes GPS ({gpsAlertScans.length})
                    </h2>
                    <p className="text-xs text-amber-200/75">
                      Confirme une alerte pour ajouter +{gpsPenaltyDefault} min au temps net de cette
                      équipe.
                    </p>
                  </div>
                </div>

                <div className="space-y-2">
                  {gpsAlertScans.map((sc) => (
                    <div
                      key={sc.id}
                      className="bg-[#111214]/90 border border-amber-500/30 rounded-xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs"
                    >
                      <div className="space-y-0.5">
                        <p className="font-bold text-white">
                          {sc.is_arrival_scan
                            ? 'Arrivée (Fût)'
                            : `Étape ${sc.step_number ?? '?'}`}{' '}
                          — {sc.beacon_name}
                        </p>
                        <p className="text-amber-300 font-semibold">
                          {sc.gps_alert_reason || 'Alerte GPS'}
                        </p>
                        <p className="text-[11px] font-mono text-slate-400 tabular-nums">
                          {formatDateTimeFR(sc.scanned_at)}
                        </p>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {sc.gps_alert_confirmed ? (
                          <>
                            <span className="px-2.5 py-1 rounded-lg bg-red-500/20 border border-red-500/40 text-red-200 font-bold tabular-nums">
                              Confirmée (+{sc.penalty_minutes ?? gpsPenaltyDefault} min)
                            </span>
                            <button
                              type="button"
                              disabled={updatingScanId === sc.id}
                              onClick={() => void handleConfirmGpsAlert(sc.id, false)}
                              className="min-h-[40px] px-3 bg-[#23252C] hover:bg-[#2F323B] disabled:opacity-50 text-slate-200 rounded-lg font-bold"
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
                              value={customAlertPenalties[sc.id] ?? String(gpsPenaltyDefault)}
                              onChange={(e) =>
                                setCustomAlertPenalties((prev) => ({
                                  ...prev,
                                  [sc.id]: e.target.value,
                                }))
                              }
                              className="w-16 min-h-[40px] px-2 rounded-lg bg-[#181A1F] border border-amber-500/40 text-white text-center font-mono font-bold tabular-nums focus:border-[#FF3B00] outline-none"
                            />
                            <button
                              type="button"
                              disabled={updatingScanId === sc.id}
                              onClick={() => {
                                const raw = customAlertPenalties[sc.id] ?? String(gpsPenaltyDefault);
                                const parsed = Number(raw);
                                const mins =
                                  Number.isFinite(parsed) && parsed >= 0 && parsed <= 180
                                    ? Math.round(parsed)
                                    : gpsPenaltyDefault;
                                void handleConfirmGpsAlert(sc.id, true, mins);
                              }}
                              className="min-h-[40px] px-3 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white rounded-lg font-bold tabular-nums"
                            >
                              {updatingScanId === sc.id
                                ? '…'
                                : `Confirmer (+${
                                    customAlertPenalties[sc.id] !== undefined &&
                                    customAlertPenalties[sc.id] !== ''
                                      ? customAlertPenalties[sc.id]
                                      : gpsPenaltyDefault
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

            {/* ORDRE COMPLET DU PARCOURS */}
            <section className="bg-[#181A1F] border border-white/[0.08] rounded-2xl p-4 sm:p-5 space-y-3">
              <h2 className="text-base font-bold tabular-nums">
                Ordre du parcours ({detail.route.length})
              </h2>
              {detail.route.length === 0 ? (
                <p className="text-sm text-slate-400">
                  Aucun parcours attribué à cette équipe pour le moment.
                </p>
              ) : (
                <div className="bg-[#111214] border border-white/[0.08] rounded-xl divide-y divide-white/[0.07]">
                  {detail.route.map((item) => (
                    <div
                      key={`${item.step_number}-${item.beacon_id}`}
                      className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-sm"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="text-xs font-mono text-slate-400 w-8 shrink-0 tabular-nums">
                          #{String(item.step_number).padStart(2, '0')}
                        </span>
                        <div className="min-w-0">
                          <p className="font-semibold text-white truncate">{item.beacon_name}</p>
                          {item.scanned_at && (
                            <p className="text-[11px] text-slate-400 tabular-nums">
                              Validée à {formatTimeShortFR(item.scanned_at)}
                              {item.validated_by_admin && (
                                <span className="ml-1 text-amber-400">(admin)</span>
                              )}
                            </p>
                          )}
                        </div>
                      </div>

                      <span
                        className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border shrink-0 ${
                          item.status === 'validated'
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                            : item.status === 'current'
                              ? 'bg-orange-500/20 text-orange-300 border-orange-500/50'
                              : 'bg-[#181A1F] text-slate-400 border-white/[0.12]'
                        }`}
                      >
                        {item.status === 'validated'
                          ? 'Validée'
                          : item.status === 'current'
                            ? 'En cours'
                            : 'À venir'}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* HISTORIQUE CHRONOLOGIQUE DES SCANS */}
            <section className="bg-[#181A1F] border border-white/[0.08] rounded-2xl p-4 sm:p-5 space-y-3">
              <h2 className="text-base font-bold tabular-nums">
                Historique des scans ({detail.scans.length})
              </h2>
              {detail.scans.length === 0 ? (
                <p className="text-sm text-slate-400">
                  Aucun scan enregistré pour cette équipe.
                </p>
              ) : (
                <div className="bg-[#111214] border border-white/[0.08] rounded-xl divide-y divide-white/[0.07]">
                  {detail.scans.map((sc) => (
                    <div
                      key={sc.id}
                      className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm"
                    >
                      <div className="min-w-0">
                        <p className="font-semibold text-white tabular-nums">
                          {sc.is_arrival_scan
                            ? '🏁 Arrivée — '
                            : sc.step_number
                              ? `Étape ${sc.step_number} — `
                              : ''}
                          {sc.beacon_name}
                        </p>
                        <p className="text-xs font-mono text-slate-400 tabular-nums">
                          {formatDateTimeFR(sc.scanned_at)}
                        </p>
                        {sc.validated_by_admin && sc.admin_note && (
                          <p className="text-[11px] text-amber-300/90 mt-0.5">
                            Note : {sc.admin_note}
                          </p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        {sc.gps_alert_confirmed && (
                          <span className="text-[11px] font-bold px-2 py-0.5 rounded-lg bg-red-500/20 text-red-200 border border-red-500/40 tabular-nums">
                            +{sc.penalty_minutes} min
                          </span>
                        )}
                        <span
                          className={`text-[11px] font-bold px-2.5 py-1 rounded-lg border ${
                            sc.is_arrival_scan
                              ? 'bg-emerald-500/20 text-emerald-200 border-emerald-400/50'
                              : sc.validated_by_admin
                                ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                                : 'bg-[#FF3B00]/15 text-[#FF7A52] border-[#FF3B00]/40'
                          }`}
                        >
                          {sc.is_arrival_scan
                            ? 'Arrivée (Fût)'
                            : sc.validated_by_admin
                              ? 'Validation manuelle admin'
                              : 'Scan NFC / QR'}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* INDICES DÉBLOQUÉS */}
            <section className="bg-[#181A1F] border border-white/[0.08] rounded-2xl p-4 sm:p-5 space-y-3">
              <h2 className="text-base font-bold tabular-nums">
                Indices débloqués ({detail.unlockedClues.length})
              </h2>
              {detail.unlockedClues.length === 0 ? (
                <p className="text-sm text-slate-400">
                  Aucun indice débloqué pour le moment.
                </p>
              ) : (
                <div className="space-y-2">
                  {detail.unlockedClues.map((clue) => (
                    <div
                      key={clue.step_number}
                      className="bg-[#111214] border border-white/[0.08] rounded-xl p-3 flex flex-col sm:flex-row sm:items-center gap-2"
                    >
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-xs font-extrabold text-orange-400 tabular-nums">
                          INDICE #{String(clue.step_number).padStart(2, '0')}
                        </span>
                        <span
                          className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full border ${
                            clue.category === 'zone'
                              ? 'bg-purple-500/15 text-purple-300 border-purple-500/40'
                              : 'bg-[#23252C] text-slate-300 border-white/[0.12]'
                          }`}
                        >
                          {clue.category === 'zone' ? 'Zone' : 'Détail'}
                        </span>
                      </div>
                      <p className="text-sm text-slate-200">{clue.content}</p>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* ACCÈS ÉQUIPE */}
            <section className="bg-[#181A1F] border border-white/[0.08] rounded-2xl p-4 sm:p-5 space-y-3">
              <div>
                <h2 className="text-base font-bold">Accès équipe</h2>
                <p className="text-xs text-slate-400 mt-1">
                  Définis un mot de passe temporaire et communique-le à l&apos;équipe.
                </p>
              </div>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleResetPassword();
                }}
                className="flex flex-col sm:flex-row gap-2"
              >
                <input
                  type="text"
                  autoComplete="new-password"
                  minLength={4}
                  required
                  value={newPassword}
                  onChange={(event) => setNewPassword(event.target.value)}
                  aria-label="Nouveau mot de passe de l'équipe"
                  placeholder="Nouveau mot de passe"
                  className="min-h-[44px] flex-1 min-w-0 px-3.5 bg-[#111214] border border-white/[0.12] rounded-xl text-sm text-white placeholder:text-slate-500"
                />
                <button
                  type="button"
                  disabled={updatingPassword}
                  onClick={() =>
                    setNewPassword(`ski-${Math.floor(1000 + Math.random() * 9000)}`)
                  }
                  className="min-h-[44px] px-4 bg-[#23252C] hover:bg-[#2F323B] disabled:opacity-50 rounded-xl text-xs font-bold"
                >
                  Générer
                </button>
                <button
                  type="submit"
                  disabled={updatingPassword || newPassword.length < 4}
                  className="min-h-[44px] px-4 bg-[#FF3B00] hover:bg-[#D93200] disabled:opacity-50 rounded-xl text-xs font-bold"
                >
                  {updatingPassword ? 'Mise à jour…' : 'Mettre à jour le mot de passe'}
                </button>
              </form>
            </section>

            {/* ZONE DANGER ÉQUIPE */}
            <section className="bg-red-950/20 border border-red-500/30 rounded-2xl p-4 sm:p-5 space-y-3">
              <div className="flex items-start gap-2.5">
                <ShieldAlertIcon size={19} className="text-red-400 shrink-0 mt-0.5" />
                <div>
                  <h2 className="text-sm font-bold text-red-200 uppercase tracking-wider">
                    Zone danger équipe
                  </h2>
                  <p className="text-xs text-red-200/75 mt-0.5">
                    Actions réservées au dépannage ou au nettoyage avant la course.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2.5">
                <button
                  type="button"
                  disabled={resetting}
                  onClick={() => setShowResetModal(true)}
                  className="min-h-[46px] px-4 bg-[#23252C] hover:bg-[#2F323B] disabled:opacity-50 text-slate-100 rounded-xl text-xs font-bold transition inline-flex items-center gap-2"
                >
                  <RotateCcwIcon size={15} />
                  Réinitialiser la progression
                </button>
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => setShowDeleteModal(true)}
                  className="min-h-[46px] px-4 bg-red-600/20 hover:bg-red-600/35 disabled:opacity-50 border border-red-500/50 text-red-200 rounded-xl text-xs font-bold transition inline-flex items-center gap-2"
                >
                  <TrashIcon size={15} />
                  Supprimer l&apos;équipe
                </button>
              </div>
            </section>
          </>
        )}

        {/* Modal confirmation Réinitialiser */}
        {showResetModal && detail && (
          <div
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-[60] print:hidden bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
          >
            <div className="bg-[#181A1F] border border-white/[0.12] rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl">
              <div className="flex items-center gap-2 text-red-400">
                <AlertTriangleIcon size={20} className="shrink-0" />
                <h3 className="font-bold text-lg text-white">Confirmer la réinitialisation</h3>
              </div>
              <p className="text-sm text-slate-300">
                Cela va remettre la progression de <strong className="text-white">{detail.team.name}</strong> à 0 et
                supprimer tous ses scans (y compris son Arrivée éventuelle). Les autres équipes ne sont pas affectées.
              </p>
              <div className="flex flex-col sm:flex-row gap-2.5 pt-2">
                <button
                  type="button"
                  disabled={resetting}
                  onClick={() => setShowResetModal(false)}
                  className="min-h-[46px] px-4 bg-[#23252C] hover:bg-[#2F323B] disabled:opacity-50 text-slate-100 rounded-xl text-xs font-bold transition flex-1 items-center justify-center gap-2 inline-flex"
                >
                  Annuler
                </button>
                <button
                  type="button"
                  disabled={resetting}
                  onClick={() => void handleResetTeam()}
                  className="min-h-[46px] px-4 bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold transition flex-1 items-center justify-center gap-2 inline-flex"
                >
                  <RotateCcwIcon size={15} />
                  {resetting ? 'Réinitialisation…' : 'Confirmer la réinitialisation'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Modal confirmation Supprimer */}
        {showDeleteModal && detail && (
          <div
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-[60] print:hidden bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
          >
            <div className="bg-[#181A1F] border border-white/[0.12] rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl">
              <div className="flex items-center gap-2 text-red-400">
                <AlertTriangleIcon size={20} className="shrink-0" />
                <h3 className="font-bold text-lg text-white">Confirmer la suppression</h3>
              </div>
              <p className="text-sm text-slate-300">
                Cela va supprimer <strong className="text-white">DÉFINITIVEMENT</strong> l&apos;équipe{' '}
                <strong className="text-white">{detail.team.name}</strong> et tous ses scans
                associés. Cette action est <strong className="text-red-300">irréversible</strong>.
              </p>
              <div className="flex flex-col sm:flex-row gap-2.5 pt-2">
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => setShowDeleteModal(false)}
                  className="min-h-[46px] px-4 bg-[#23252C] hover:bg-[#2F323B] disabled:opacity-50 text-slate-100 rounded-xl text-xs font-bold transition flex-1 items-center justify-center gap-2 inline-flex"
                >
                  Annuler
                </button>
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => void handleDeleteTeam()}
                  className="min-h-[46px] px-4 bg-red-700 hover:bg-red-600 disabled:opacity-50 text-white rounded-xl text-xs font-bold transition flex-1 items-center justify-center gap-2 inline-flex"
                >
                  <TrashIcon size={15} />
                  {deleting ? 'Suppression…' : 'Supprimer définitivement'}
                </button>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
