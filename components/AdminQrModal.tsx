'use client';

import { useEffect, useState } from 'react';
import Image from 'next/image';
import QRCode from 'qrcode';
import {
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  MapPinIcon,
  QrCodeIcon,
  XIcon,
} from '@/components/Icons';
import { formatShortToken } from '@/lib/format';
import type { AdminBeacon } from '@/lib/types';

interface AdminQrModalProps {
  beacon: AdminBeacon | null;
  onClose: () => void;
}

export default function AdminQrModal({ beacon, onClose }: AdminQrModalProps) {
  const [customBaseUrl, setCustomBaseUrl] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const baseUrl =
    customBaseUrl ?? (typeof window !== 'undefined' ? window.location.origin : '');
  const cleanBase = baseUrl.replace(/\/$/, '');
  const fullScanUrl = beacon
    ? `${cleanBase}/scan?token=${encodeURIComponent(beacon.token)}`
    : '';

  useEffect(() => {
    if (!beacon || !fullScanUrl) return;
    let cancelled = false;
    QRCode.toDataURL(fullScanUrl, {
      width: 360,
      margin: 8,
      errorCorrectionLevel: 'M',
      color: { dark: '#0f172a', light: '#ffffff' },
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [beacon, fullScanUrl]);

  if (!beacon) return null;

  const shortRef = formatShortToken(beacon.token, 8);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(fullScanUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Presse-papiers indisponible dans certains navigateurs mobiles
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-[60] print:hidden bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="font-bold text-lg text-white flex items-center gap-2">
              <QrCodeIcon size={20} className="text-indigo-400" />
              Puce NFC &amp; QR Code
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Balise : <strong className="text-slate-200">{beacon.name}</strong>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            className="min-h-[44px] min-w-[44px] -mr-2 -mt-2 text-slate-400 hover:text-white flex items-center justify-center rounded-xl"
          >
            <XIcon size={18} />
          </button>
        </div>

        <div>
          <label className="block text-[11px] uppercase tracking-wider text-slate-400 mb-1">
            URL de base (domaine Vercel)
          </label>
          <input
            type="text"
            value={baseUrl}
            onChange={(e) => setCustomBaseUrl(e.target.value)}
            placeholder="https://mon-domaine.vercel.app"
            className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-slate-200 focus:border-blue-500 outline-none"
          />
        </div>

        {/* Zone blanche élargie (quiet zone) */}
        <div className="bg-white rounded-2xl p-8 flex flex-col items-center justify-center">
          {qrDataUrl ? (
            <Image
              src={qrDataUrl}
              alt={`QR Code ${beacon.name}`}
              width={240}
              height={240}
              unoptimized
              className="w-56 h-56 object-contain"
            />
          ) : (
            <p className="text-slate-500 text-sm py-20">Génération du QR Code…</p>
          )}
          <p className="text-base font-extrabold text-slate-900 mt-3 text-center">
            {beacon.name}
          </p>
          <p className="text-xs font-mono font-bold tracking-widest text-slate-500 mt-1 tabular-nums">
            REF : {shortRef}
          </p>
        </div>

        <div className="bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-[11px] font-mono text-slate-300 break-all">
          {fullScanUrl}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="min-h-[46px] px-3 bg-slate-800 hover:bg-slate-700 rounded-xl text-xs font-bold transition inline-flex items-center justify-center gap-1.5"
          >
            {copied ? (
              <>
                <CheckIcon size={15} className="text-emerald-400" /> Copié
              </>
            ) : (
              <>
                <CopyIcon size={15} /> Copier URL NFC
              </>
            )}
          </button>

          {qrDataUrl && (
            <a
              href={qrDataUrl}
              download={`qr-${beacon.name.toLowerCase().replace(/\s+/g, '-')}.png`}
              className="min-h-[46px] px-3 bg-blue-600 hover:bg-blue-500 rounded-xl text-xs font-bold transition inline-flex items-center justify-center gap-1.5"
            >
              <DownloadIcon size={15} /> Télécharger PNG
            </a>
          )}
        </div>

        <a
          href={`/scan?token=${encodeURIComponent(beacon.token)}`}
          className="min-h-[46px] w-full bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 rounded-xl text-xs font-bold text-emerald-200 transition flex items-center justify-center gap-1.5"
        >
          <MapPinIcon size={15} /> Tester le scan dans ce navigateur
        </a>
      </div>
    </div>
  );
}
