'use client';

import { useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import QRCode from 'qrcode';
import {
  AlertTriangleIcon,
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
  const [copyError, setCopyError] = useState(false);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current) {
        clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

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
    if (feedbackTimerRef.current) {
      clearTimeout(feedbackTimerRef.current);
      feedbackTimerRef.current = null;
    }
    setCopyError(false);
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('Clipboard API unavailable');
      }
      await navigator.clipboard.writeText(fullScanUrl);
      setCopied(true);
      feedbackTimerRef.current = setTimeout(() => {
        setCopied(false);
        feedbackTimerRef.current = null;
      }, 2000);
    } catch {
      setCopied(false);
      setCopyError(true);
      feedbackTimerRef.current = setTimeout(() => {
        setCopyError(false);
        feedbackTimerRef.current = null;
      }, 5000);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-[60] print:hidden bg-black/80 flex items-center justify-center p-4"
    >
      <div className="bg-[#181A1F] border border-white/[0.1] rounded-lg max-w-md w-full overflow-hidden shadow-2xl">
        <div className="h-[3px] bg-[#FF3B00]" aria-hidden="true" />
        <div className="p-5 space-y-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3 className="font-bold text-lg text-white flex items-center gap-2">
                <QrCodeIcon size={20} className="text-[#FF3B00]" />
                Puce NFC &amp; QR Code
              </h3>
              <p className="text-xs text-neutral-400 mt-0.5">
                Balise : <strong className="text-neutral-200">{beacon.name}</strong>
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Fermer"
              className="min-h-[44px] min-w-[44px] -mr-2 -mt-2 text-neutral-400 hover:text-white flex items-center justify-center rounded-md"
            >
              <XIcon size={18} />
            </button>
          </div>

          <div>
            <label className="block text-[11px] uppercase tracking-wider text-neutral-400 mb-1">
              URL de base (domaine Vercel)
            </label>
            <input
              type="text"
              value={baseUrl}
              onChange={(e) => setCustomBaseUrl(e.target.value)}
              placeholder="https://mon-domaine.vercel.app"
              className="w-full min-h-[44px] px-3 py-2 rounded-md bg-[#111214] border border-white/10 text-xs font-mono text-neutral-200 focus:border-[#FF3B00] outline-none"
            />
          </div>

          {/* Zone blanche élargie (quiet zone) */}
          <div className="bg-white rounded-sm border-2 border-[#0E0E0E] p-8 flex flex-col items-center justify-center">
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
              <p className="text-neutral-500 text-sm py-20">Génération du QR Code…</p>
            )}
            <p className="text-base font-black text-[#0E0E0E] mt-3 text-center">
              {beacon.name}
            </p>
            <p className="text-xs font-mono font-bold tracking-widest text-[#6B6A66] mt-1 tabular-nums">
              REF : {shortRef}
            </p>
          </div>

          {copyError && (
            <p
              role="alert"
              className="text-xs font-semibold text-amber-200 bg-amber-500/15 border border-amber-500/40 rounded-md px-3 py-2 flex items-start gap-2"
            >
              <AlertTriangleIcon size={15} className="text-amber-400 shrink-0 mt-0.5" />
              <span>Impossible de copier automatiquement — sélectionnez le lien ci-dessous.</span>
            </p>
          )}

          <div
            className={`bg-[#111214] border rounded-md p-2.5 text-[11px] font-mono text-neutral-300 break-all select-all ${
              copyError ? 'border-amber-500/60' : 'border-white/10'
            }`}
          >
            {fullScanUrl}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="min-h-[46px] px-3 bg-[#23252C] hover:bg-[#2F323B] rounded-md text-xs font-bold text-white transition inline-flex items-center justify-center gap-1.5"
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
                className="min-h-[46px] px-3 bg-[#FF3B00] hover:bg-[#D93200] rounded-md text-xs font-bold text-white transition inline-flex items-center justify-center gap-1.5"
              >
                <DownloadIcon size={15} /> Télécharger PNG
              </a>
            )}
          </div>

          <a
            href={`/scan?token=${encodeURIComponent(beacon.token)}`}
            className="min-h-[46px] w-full bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 rounded-md text-xs font-bold text-emerald-200 transition flex items-center justify-center gap-1.5"
          >
            <MapPinIcon size={15} /> Tester le scan dans ce navigateur
          </a>
        </div>
      </div>
    </div>
  );
}
