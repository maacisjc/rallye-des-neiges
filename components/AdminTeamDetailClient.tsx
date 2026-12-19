'use client';

import { use, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  formatDateTimeFR,
  formatDurationFR,
  formatTimeShortFR,
} from '@/lib/san-sicario';
import type { AdminTeamDetailResponse } from '@/lib/types';

export default function AdminTeamDetailClient({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const router = useRouter();

  const [detail, setDetail] = useState<AdminTeamDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const [advancing, setAdvancing] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const loadDetail = useCallback(
    async (options?: { silent?: boolean }) => {
      const silent = options?.silent ?? false;
      if (!silent) setRefreshing(true);

      try {
        const res = await fetch(`/api/admin/teams/${encodeURIComponent(id)}`, {
          cache: 'no-store',
        });

        if (res.status === 401) {
          router.replace('/');
          return;
        }

        const data = await res.json();
        if (!res.ok) {
          setError(data.error || 'Impossible de charger la fiche équipe.');
          setDetail(null);
          return;
        }

        setError(null);
        setDetail(data as AdminTeamDetailResponse);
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
        `Valider manuellement l'étape ${nextStep}/${detail.team.total_steps}${target} pour "${detail.team.name}" ?`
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
      const data = await res.json();
      if (!res.ok) {
        setStatusMsg(`❌ ${data.error || 'Validation impossible.'}`);
        return;
      }
      setStatusMsg(
        `⏭️ Étape ${data.stepNumber}/${data.totalSteps} (${data.beaconName}) validée !`
      );
      await loadDetail({ silent: true });
    } catch {
      setStatusMsg('❌ Erreur réseau lors de la validation.');
    } finally {
      setAdvancing(false);
    }
  };

  const handleResetTeam = async () => {
    if (!detail) return;
    if (
      !window.confirm(
        `Réinitialiser la progression de "${detail.team.name}" à 0 et supprimer ses scans ? Les autres équipes ne seront pas touchées.`
      )
    ) {
      return;
    }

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
      const data = await res.json();
      if (!res.ok) {
        setStatusMsg(`❌ ${data.error || 'Réinitialisation impossible.'}`);
        return;
      }
      setStatusMsg(
        `↺ Progression remise à 0 (${data.deletedScans ?? 0} scan(s) supprimé(s)).`
      );
      await loadDetail({ silent: true });
    } catch {
      setStatusMsg('❌ Erreur réseau lors de la réinitialisation.');
    } finally {
      setResetting(false);
    }
  };

  const handleDeleteTeam = async () => {
    if (!detail) return;
    if (
      !window.confirm(
        `Supprimer DÉFINITIVEMENT l'équipe "${detail.team.name}" et tous ses scans associés ? Cette action est irréversible.`
      )
    ) {
      return;
    }

    setDeleting(true);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/admin/teams/${encodeURIComponent(detail.team.id)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) {
        setStatusMsg(`❌ ${data.error || 'Suppression impossible.'}`);
        setDeleting(false);
        return;
      }
      router.replace('/admin');
    } catch {
      setStatusMsg('❌ Erreur réseau lors de la suppression.');
      setDeleting(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex items-center justify-center">
        Chargement de la fiche équipe...
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-white pb-16">
      <header className="sticky top-0 z-50 w-full bg-slate-900/95 backdrop-blur border-b border-slate-800 px-4 pb-3 pt-[max(0.875rem,env(safe-area-inset-top))]">
        <div className="max-w-3xl mx-auto flex items-center justify-between gap-2">
          <div className="flex items-center gap-3 min-w-0">
            <Link
              href="/admin"
              className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 rounded-lg text-xs font-semibold shrink-0"
            >
              ← Admin
            </Link>
            <div className="min-w-0">
              <h1 className="font-bold text-base sm:text-lg truncate">
                {detail ? detail.team.name : 'Fiche équipe'}
              </h1>
              <p className="text-[11px] text-slate-400">
                Admin — Rallye des Neiges
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={refreshing}
            onClick={() => void loadDetail()}
            className="px-3 py-1.5 text-xs bg-slate-800 hover:bg-slate-700 disabled:opacity-60 rounded-lg font-medium shrink-0"
          >
            {refreshing ? '⟳ ...' : '🔄 Rafraîchir'}
          </button>
        </div>
      </header>

      <main className="max-w-3xl mx-auto p-4 space-y-6">
        {error && (
          <div className="bg-red-500/10 border border-red-500/40 rounded-xl p-4 text-sm text-red-200 flex items-center justify-between gap-3">
            <span>❌ {error}</span>
            <Link
              href="/admin"
              className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 rounded-lg text-xs text-white font-semibold shrink-0"
            >
              Retour
            </Link>
          </div>
        )}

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

        {detail && (
          <>
            {/* STATUT GLOBAL */}
            <section className="bg-slate-900/60 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-bold">Statut global</h2>
                <span
                  className={`text-xs font-bold px-2.5 py-1 rounded-lg border ${
                    detail.team.total_steps === 0
                      ? 'bg-slate-900 border-slate-700 text-slate-400'
                      : detail.team.is_completed
                        ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                        : 'bg-blue-500/15 border-blue-500/40 text-blue-300'
                  }`}
                >
                  {detail.team.total_steps === 0
                    ? 'Parcours non généré'
                    : detail.team.is_completed
                      ? '✅ Terminé'
                      : '⛷️ En cours'}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                  <p className="text-[10px] uppercase text-slate-400">Progression</p>
                  <p className="text-lg font-extrabold text-white mt-0.5">
                    {detail.team.current_step} / {detail.team.total_steps}
                  </p>
                </div>
                <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                  <p className="text-[10px] uppercase text-slate-400">Balise cible</p>
                  <p className="text-sm font-bold text-orange-300 mt-1 truncate">
                    {detail.team.is_completed
                      ? 'Toutes validées'
                      : detail.team.active_beacon_name || '—'}
                  </p>
                </div>
                <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                  <p className="text-[10px] uppercase text-slate-400">Départ (1er scan)</p>
                  <p className="text-sm font-bold text-slate-100 mt-1">
                    {detail.stats.started_at ? formatTimeShortFR(detail.stats.started_at) : '—'}
                  </p>
                </div>
                <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                  <p className="text-[10px] uppercase text-slate-400">Temps écoulé</p>
                  <p className="text-sm font-bold text-emerald-300 mt-1">
                    {formatDurationFR(detail.stats.total_elapsed_ms)}
                  </p>
                </div>
              </div>

              {detail.team.total_steps > 0 && (
                <div className="w-full h-2 bg-slate-950 rounded-full overflow-hidden border border-slate-800">
                  <div
                    className={`h-full transition-all ${
                      detail.team.is_completed ? 'bg-emerald-500' : 'bg-blue-500'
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

              {/* Actions rapides */}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {detail.team.total_steps > 0 && !detail.team.is_completed && (
                  <button
                    type="button"
                    disabled={advancing}
                    onClick={() => void handleForceAdvance()}
                    className="px-3.5 py-2 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold transition"
                  >
                    {advancing ? 'Validation...' : "⏭️ Valider l'étape suivante"}
                  </button>
                )}
                <button
                  type="button"
                  disabled={resetting}
                  onClick={() => void handleResetTeam()}
                  className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 rounded-xl text-xs font-bold transition"
                >
                  {resetting ? 'Réinitialisation...' : '↺ Réinitialiser la progression'}
                </button>
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => void handleDeleteTeam()}
                  className="px-3.5 py-2 bg-red-500/15 hover:bg-red-500/25 disabled:opacity-50 border border-red-500/40 text-red-200 rounded-xl text-xs font-bold transition"
                >
                  {deleting ? 'Suppression...' : "🗑️ Supprimer l'équipe"}
                </button>
              </div>
            </section>

            {/* ORDRE COMPLET DU PARCOURS */}
            <section className="bg-slate-900/60 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
              <h2 className="text-lg font-bold">
                Ordre du parcours ({detail.route.length})
              </h2>
              {detail.route.length === 0 ? (
                <p className="text-sm text-slate-400">
                  Aucun parcours attribué à cette équipe pour le moment.
                </p>
              ) : (
                <div className="bg-slate-950 border border-slate-800 rounded-xl divide-y divide-slate-800">
                  {detail.route.map((item) => (
                    <div
                      key={`${item.step_number}-${item.beacon_id}`}
                      className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-sm"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="text-xs font-mono text-slate-400 w-7 shrink-0">
                          #{item.step_number}
                        </span>
                        <div className="min-w-0">
                          <p className="font-semibold text-white truncate">{item.beacon_name}</p>
                          {item.scanned_at && (
                            <p className="text-[11px] text-slate-400">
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
                              : 'bg-slate-900 text-slate-400 border-slate-700'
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
            <section className="bg-slate-900/60 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
              <h2 className="text-lg font-bold">
                Historique des scans ({detail.scans.length})
              </h2>
              {detail.scans.length === 0 ? (
                <p className="text-sm text-slate-400">
                  Aucun scan enregistré pour cette équipe.
                </p>
              ) : (
                <div className="bg-slate-950 border border-slate-800 rounded-xl divide-y divide-slate-800">
                  {detail.scans.map((sc) => (
                    <div
                      key={sc.id}
                      className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm"
                    >
                      <div className="min-w-0">
                        <p className="font-semibold text-white">
                          {sc.step_number ? `Étape ${sc.step_number} — ` : ''}
                          {sc.beacon_name}
                        </p>
                        <p className="text-xs font-mono text-slate-400">
                          {formatDateTimeFR(sc.scanned_at)}
                        </p>
                        {sc.validated_by_admin && sc.admin_note && (
                          <p className="text-[11px] text-amber-300/90 mt-0.5">
                            Note : {sc.admin_note}
                          </p>
                        )}
                      </div>

                      <span
                        className={`text-[11px] font-bold px-2.5 py-1 rounded-lg border shrink-0 self-start sm:self-center ${
                          sc.validated_by_admin
                            ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                            : 'bg-blue-500/15 text-blue-300 border-blue-500/40'
                        }`}
                      >
                        {sc.validated_by_admin
                          ? 'Validation manuelle admin'
                          : 'Scan NFC / QR'}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* INDICES DÉBLOQUÉS */}
            <section className="bg-slate-900/60 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
              <h2 className="text-lg font-bold">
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
                      className="bg-slate-950 border border-slate-800 rounded-xl p-3 flex flex-col sm:flex-row sm:items-center gap-2"
                    >
                      <span className="text-xs font-bold text-amber-400 shrink-0 w-20">
                        Indice {clue.step_number}
                      </span>
                      <p className="text-sm text-slate-200">{clue.content}</p>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        )}
      </main>
    </div>
  );
}
