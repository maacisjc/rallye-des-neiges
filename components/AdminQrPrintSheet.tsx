'use client';

import { useEffect, useState } from 'react';
import Image from 'next/image';
import QRCode from 'qrcode';
import { PrinterIcon, XIcon } from '@/components/Icons';
import { formatShortToken, plural } from '@/lib/format';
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
              width: 400,
              margin: 8,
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
    <>
      <style jsx>{`
        @page {
          size: A4 portrait;
          margin: 0;
        }
        @media print {
          .qr-print-sheet {
            max-width: none !important;
            padding: 0 !important;
            box-shadow: none !important;
            border-radius: 0 !important;
          }
          .qr-print-card {
            break-inside: avoid;
            page-break-inside: avoid;
          }
        }
      `}</style>
      <div className="qr-print-sheet fixed inset-0 z-[70] bg-[#111214]/95 overflow-y-auto p-4 sm:p-6 print:static print:bg-white print:p-0 print:overflow-visible">
      {/* Barre de contrôle écran uniquement (masquée à l'impression) */}
      <div className="print:hidden max-w-4xl mx-auto mb-5 bg-[#181A1F] border border-white/[0.1] rounded-lg overflow-hidden shadow-xl">
        <div className="h-[3px] bg-[#FF3B00]" aria-hidden="true" />
        <div className="p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-bold text-base sm:text-lg text-white flex items-center gap-2 tabular-nums">
                <PrinterIcon size={19} className="text-[#FF3B00]" />
                Planche A4 — QR Codes ({plural(beacons.length, 'balise')})
              </h3>
              <p className="text-xs text-neutral-400 mt-0.5">
                Quiet zone élargie pour une découpe et plastification fiables. Les boutons sont
                masqués à l&apos;impression.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={!allReady || generating}
                onClick={handlePrint}
                className="min-h-[44px] px-4 bg-[#FF3B00] hover:bg-[#D93200] disabled:opacity-50 text-white rounded-md text-xs sm:text-sm font-bold transition inline-flex items-center gap-1.5"
              >
                <PrinterIcon size={15} />
                {generating ? 'Génération…' : 'Imprimer / PDF'}
              </button>
              <button
                type="button"
                onClick={onClose}
                className="min-h-[44px] px-3 bg-[#23252C] hover:bg-[#2F323B] text-neutral-200 rounded-md text-xs sm:text-sm font-semibold inline-flex items-center gap-1"
              >
                <XIcon size={15} /> Fermer
              </button>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center gap-2">
            <label className="text-[11px] uppercase tracking-wider text-neutral-400 shrink-0">
              URL de base :
            </label>
            <input
              type="text"
              value={baseUrl}
              onChange={(e) => setCustomBaseUrl(e.target.value)}
              placeholder="https://mon-domaine.vercel.app"
              className="flex-1 min-h-[44px] px-3 py-1.5 rounded-md bg-[#111214] border border-white/10 text-xs font-mono text-neutral-200 focus:border-[#FF3B00] outline-none"
            />
          </div>
        </div>
      </div>

      {/* Feuille A4 imprimable */}
      <div className="max-w-[210mm] mx-auto bg-white text-[#0E0E0E] rounded-sm p-6 shadow-2xl print:shadow-none print:rounded-none print:p-0 print:max-w-none">
        <div className="h-2 mirus-chevron-bar mb-4" aria-hidden="true" />
        <div className="text-center border-b-2 border-[#0E0E0E] pb-3 mb-5 print:mb-4">
          <h2 className="text-lg font-black tracking-tight text-[#0E0E0E] lowercase">
            rallye des neiges — san sicario
          </h2>
          <p className="text-[11px] font-mono text-[#6B6A66] tabular-nums">
            Planche QR Codes de secours ({plural(beacons.length, 'balise')}) — À imprimer et
            plastifier
          </p>
        </div>

        {beacons.length === 0 ? (
          <p className="text-center text-sm text-[#6B6A66] py-12">
            Aucune balise créée pour le moment.
          </p>
        ) : (
          <div className="qr-print-grid grid grid-cols-1 sm:grid-cols-2 gap-5">
            {beacons.map((b, idx) => {
              const dataUrl = qrMap[b.id];
              const shortRef = formatShortToken(b.token, 8);
              return (
                <div
                  key={b.id}
                  className="qr-print-card border-2 border-dashed border-[#0E0E0E]/40 rounded-sm p-5 flex flex-col items-center justify-between text-center bg-white break-inside-avoid"
                  style={{ pageBreakInside: 'avoid' }}
                >
                  <div className="w-full flex items-center justify-between text-[10px] font-mono uppercase tracking-wider font-bold text-[#0E0E0E] mb-3 pb-1.5 border-b border-[#0E0E0E]/15 tabular-nums">
                    <span className={b.is_arrival ? 'text-[#FF3B00] font-black' : ''}>
                      {b.is_arrival ? 'ARRIVÉE // FÛT' : `BALISE #${String(idx + 1).padStart(2, '0')}`}
                    </span>
                    <span>SAN SICARIO</span>
                  </div>

                  {/* Quiet zone blanche élargie */}
                  <div className="bg-white p-5">
                    {dataUrl ? (
                      <Image
                        src={dataUrl}
                        alt={`QR Code ${b.name}`}
                        width={220}
                        height={220}
                        unoptimized
                        className="w-48 h-48 object-contain"
                      />
                    ) : (
                      <div className="w-48 h-48 flex items-center justify-center text-xs text-neutral-400">
                        Chargement…
                      </div>
                    )}
                  </div>

                  <div className="mt-3 w-full space-y-1">
                    <p className="text-lg font-black text-[#0E0E0E] leading-tight break-words">
                      {b.name}
                    </p>
                    <p className="text-[11px] font-mono font-bold tracking-widest text-[#FF3B00] tabular-nums">
                      REF : {shortRef}
                    </p>
                    <p className="text-[9px] font-mono text-[#6B6A66] break-all">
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
    </>
  );
}
