'use client';

import { useEffect, useState } from 'react';
import Image from 'next/image';
import QRCode from 'qrcode';

export type QrCheckpointInfo = {
  id: string;
  name: string;
  secret_token: string;
  backup_code?: string;
  is_public?: boolean;
  reveals_checkpoint_id?: string | null;
};

interface AdminQrModalProps {
  checkpoint: QrCheckpointInfo | null;
  revealedTargetName?: string | null;
  onClose: () => void;
}

export default function AdminQrModal({
  checkpoint,
  revealedTargetName,
  onClose,
}: AdminQrModalProps) {
  const [customBaseUrl, setCustomBaseUrl] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const baseUrl =
    customBaseUrl ?? (typeof window !== 'undefined' ? window.location.origin : '');
  const cleanBase = baseUrl.replace(/\/$/, '');
  const fullScanUrl = checkpoint
    ? `${cleanBase}/scan?c=${encodeURIComponent(checkpoint.id)}&t=${encodeURIComponent(checkpoint.secret_token)}`
    : '';

  useEffect(() => {
    if (!checkpoint || !fullScanUrl) return;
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
  }, [checkpoint, fullScanUrl]);

  if (!checkpoint) return null;

  const handleCopy = async () => {
    await navigator.clipboard.writeText(fullScanUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="font-bold text-lg text-white">📱 QR Code & Tag NFC</h3>
            <p className="text-xs text-slate-400">
              Balise : <strong className="text-slate-200">{checkpoint.name}</strong> ({checkpoint.id})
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

        {revealedTargetName && (
          <div className="bg-purple-500/15 border border-purple-500/40 rounded-xl p-3 text-xs text-purple-200">
            🔓 Scanner ce QR Code / tag NFC révélera la balise privée :{' '}
            <strong className="text-white">{revealedTargetName}</strong>
          </div>
        )}

        <div>
          <label className="block text-[11px] uppercase text-slate-400 mb-1">
            URL de base (mets ton IP Wi-Fi ou domaine Vercel pour scanner avec ton téléphone)
          </label>
          <input
            type="text"
            value={baseUrl}
            onChange={(e) => setCustomBaseUrl(e.target.value)}
            placeholder="http://192.168.1.50:3000"
            className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-slate-200 focus:border-blue-500 outline-none"
          />
        </div>

        <div className="bg-white rounded-2xl p-4 flex flex-col items-center justify-center">
          {qrDataUrl ? (
            <Image
              src={qrDataUrl}
              alt={`QR Code ${checkpoint.name}`}
              width={224}
              height={224}
              unoptimized
              className="w-56 h-56 object-contain"
            />
          ) : (
            <p className="text-slate-500 text-sm py-20">Génération du QR Code...</p>
          )}
          <p className="text-[11px] font-mono text-slate-600 mt-2 text-center break-all">
            {checkpoint.id} • Code secours : {checkpoint.backup_code || '—'}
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
            {copied ? '✅ Copié !' : '📋 Copier lien NFC'}
          </button>

          {qrDataUrl && (
            <a
              href={qrDataUrl}
              download={`qr-${checkpoint.id}.png`}
              className="py-2.5 px-3 bg-blue-600 hover:bg-blue-500 rounded-xl text-xs font-semibold text-center transition"
            >
              ⬇️ Télécharger PNG
            </a>
          )}
        </div>

        <a
          href={`/scan?c=${encodeURIComponent(checkpoint.id)}&t=${encodeURIComponent(checkpoint.secret_token)}`}
          className="block w-full py-2.5 bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 rounded-xl text-xs font-semibold text-emerald-200 text-center transition"
        >
          🧪 Tester le scan directement dans ce navigateur
        </a>
      </div>
    </div>
  );
}
