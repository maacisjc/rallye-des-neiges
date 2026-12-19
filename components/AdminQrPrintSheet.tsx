'use client';

import { useEffect, useState } from 'react';
import Image from 'next/image';
import QRCode from 'qrcode';
import type { AdminBeacon } from '@/lib/types';

interface AdminQrPrintSheetProps {
  open: boolean;
  beacons: AdminBeacon[];
  onClose: () => void;
}

export default function AdminQrPrintSheet({
  open,
  beacons,
  onClose,
}: AdminQrPrintSheetProps) {
  const [customBaseUrl, setCustomBaseUrl] = useState<string | null>(null);
  const [qrMap, setQrMap] = useState<Record<string, string>>({});
  const [generating, setGenerating] = useState(false);

  const baseUrl =
    customBaseUrl ?? (typeof window !== 'undefined' ? window.location.origin : '');
  const cleanBase = baseUrl.replace(/\/$/, '');

  useEffect(() => {
    if (!open || beacons.length === 0 || !cleanBase) return;
    let cancelled = false;

    const generateAll = async () => {
      setGenerating(true);
      try {
        const entries = await Promise.all(
          beacons.map(async (b) => {
            const url = `${cleanBase}/scan?token=${encodeURIComponent(b.token)}`;
            const dataUrl = await QRCode.toDataURL(url, {
              width: 360,
              margin: 2,
              errorCorrectionLevel: 'M',
              color: { dark: '#0f172a', light: '#ffffff' },
            });
            return [b.id, dataUrl] as const;
          })
        );
        if (!cancelled) {
          setQrMap(Object.fromEntries(entries));
        }
      } finally {
        if (!cancelled) setGenerating(false);
      }
    };

    void generateAll();
    return () => {
      cancelled = true;
    };
  }, [open, beacons, cleanBase]);

  if (!open) return null;

  const allReady = beacons.length > 0 && beacons.every((b) => Boolean(qrMap[b.id]));

  const handlePrint = () => {
    window.print();
  };

  return (
    <div className="qr-print-sheet fixed inset-0 z-[70] bg-slate-950/95 overflow-y-auto p-4 sm:p-6 print:static print:bg-white print:p-0 print:overflow-visible">
      {/* Barre de contrôle écran uniquement (masquée à l'impression) */}
      <div className="print:hidden max-w-4xl mx-auto mb-5 bg-slate-900 border border-slate-700 rounded-2xl p-4 space-y-3 shadow-xl">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-bold text-base sm:text-lg text-white">
              🖨️ Planche A4 — QR Codes ({beacons.length} balise{beacons.length > 1 ? 's' : ''})
            </h3>
            <p className="text-xs text-slate-400">
              Aperçu prêt à imprimer en A4 et découper/plastifier. Les boutons disparaissent automatiquement à l&apos;impression.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!allReady || generating}
              onClick={handlePrint}
              className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white rounded-xl text-xs sm:text-sm font-bold transition"
            >
              {generating ? 'Génération...' : '🖨️ Imprimer / Enregistrer PDF'}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-xs sm:text-sm font-semibold"
            >
              Fermer
            </button>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center gap-2">
          <label className="text-[11px] uppercase text-slate-400 shrink-0">
            URL de base :
          </label>
          <input
            type="text"
            value={baseUrl}
            onChange={(e) => setCustomBaseUrl(e.target.value)}
            placeholder="https://mon-domaine.vercel.app"
            className="flex-1 px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs font-mono text-slate-200 focus:border-indigo-500 outline-none"
          />
        </div>
      </div>

      {/* Feuille A4 imprimable */}
      <div className="max-w-[210mm] mx-auto bg-white text-slate-900 rounded-xl p-6 shadow-2xl print:shadow-none print:rounded-none print:p-0 print:max-w-none">
        <div className="text-center border-b border-slate-200 pb-3 mb-5 print:mb-4">
          <h2 className="text-lg font-extrabold tracking-tight text-slate-900">
            Rallye des Neiges — San Sicario
          </h2>
          <p className="text-[11px] text-slate-500">
            Planche QR Codes de secours ({beacons.length} balise{beacons.length > 1 ? 's' : ''}) — À imprimer et plastifier
          </p>
        </div>

        {beacons.length === 0 ? (
          <p className="text-center text-sm text-slate-500 py-12">
            Aucune balise créée pour le moment.
          </p>
        ) : (
          <div className="qr-print-grid grid grid-cols-1 sm:grid-cols-2 gap-5">
            {beacons.map((b, idx) => {
              const dataUrl = qrMap[b.id];
              return (
                <div
                  key={b.id}
                  className="qr-print-card border-2 border-dashed border-slate-300 rounded-xl p-4 flex flex-col items-center justify-between text-center bg-white"
                >
                  <div className="w-full flex items-center justify-between text-[10px] uppercase tracking-wider font-bold text-slate-500 mb-2">
                    <span>Balise #{idx + 1}</span>
                    <span>San Sicario</span>
                  </div>

                  {dataUrl ? (
                    <Image
                      src={dataUrl}
                      alt={`QR Code ${b.name}`}
                      width={210}
                      height={210}
                      unoptimized
                      className="w-48 h-48 object-contain"
                    />
                  ) : (
                    <div className="w-48 h-48 flex items-center justify-center text-xs text-slate-400">
                      Chargement...
                    </div>
                  )}

                  <div className="mt-2.5 w-full">
                    <p className="text-lg font-extrabold text-slate-900 leading-tight break-words">
                      {b.name}
                    </p>
                    <p className="text-[9px] font-mono text-slate-500 mt-1 break-all">
                      {cleanBase}/scan?token={b.token}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
