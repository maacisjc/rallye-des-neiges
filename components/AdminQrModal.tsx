'use client';

import { useEffect, useState } from 'react';
import Image from 'next/image';
import QRCode from 'qrcode';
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
      width: 320,
      margin: 2,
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

  const handleCopy = async () => {
    await navigator.clipboard.writeText(fullScanUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="fixed inset-0 z-[60] print:hidden bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="font-bold text-lg text-white">📱 Puce NFC & QR Code de secours</h3>
            <p className="text-xs text-slate-400">
              Balise : <strong className="text-slate-200">{beacon.name}</strong>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-white px-2 py-1 text-sm"
          >
            ✕
          </button>
        </div>

        <div>
          <label className="block text-[11px] uppercase text-slate-400 mb-1">
            URL de base (IP Wi-Fi ou domaine Vercel)
          </label>
          <input
            type="text"
            value={baseUrl}
            onChange={(e) => setCustomBaseUrl(e.target.value)}
            placeholder="https://mon-domaine.vercel.app"
            className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-slate-200 focus:border-blue-500 outline-none"
          />
        </div>

        <div className="bg-white rounded-2xl p-4 flex flex-col items-center justify-center">
          {qrDataUrl ? (
            <Image
              src={qrDataUrl}
              alt={`QR Code ${beacon.name}`}
              width={224}
              height={224}
              unoptimized
              className="w-56 h-56 object-contain"
            />
          ) : (
            <p className="text-slate-500 text-sm py-20">Génération du QR Code...</p>
          )}
          <p className="text-[11px] font-mono text-slate-600 mt-2 text-center break-all">
            {beacon.name}
          </p>
        </div>

        <div className="bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-[11px] font-mono text-slate-300 break-all">
          {fullScanUrl}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={handleCopy}
            className="py-2.5 px-3 bg-slate-800 hover:bg-slate-700 rounded-xl text-xs font-semibold transition"
          >
            {copied ? '✅ Copié !' : '📋 Copier URL NFC'}
          </button>

          {qrDataUrl && (
            <a
              href={qrDataUrl}
              download={`qr-${beacon.name.toLowerCase().replace(/\s+/g, '-')}.png`}
              className="py-2.5 px-3 bg-blue-600 hover:bg-blue-500 rounded-xl text-xs font-semibold text-center transition"
            >
              ⬇️ Télécharger PNG
            </a>
          )}
        </div>

        <a
          href={`/scan?token=${encodeURIComponent(beacon.token)}`}
          className="block w-full py-2.5 bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 rounded-xl text-xs font-semibold text-emerald-200 text-center transition"
        >
          🧪 Tester le scan dans ce navigateur
        </a>
      </div>
    </div>
  );
}
