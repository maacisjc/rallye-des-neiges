'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { AlertTriangleIcon, QrCodeIcon, XIcon } from '@/components/Icons';

interface QrScannerModalProps {
  open: boolean;
  onClose: () => void;
  onDetectedToken: (token: string) => void;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function extractBeaconToken(rawValue: string): string | null {
  const trimmed = rawValue.trim();
  if (!trimmed) return null;
  if (UUID_REGEX.test(trimmed)) return trimmed;

  try {
    const parsed = new URL(trimmed, window.location.origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const token = parsed.searchParams.get('token')?.trim() || '';
    return UUID_REGEX.test(token) ? token : null;
  } catch {
    return null;
  }
}

export default function QrScannerModal({
  open,
  onClose,
  onDetectedToken,
}: QrScannerModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const handledRef = useRef(false);

  const [cameraError, setCameraError] = useState<string | null>(null);
  const [scanHint, setScanHint] = useState<string>(
    'Vise le QR Code de la balise dans le cadre'
  );
  const [manualInput, setManualInput] = useState('');
  const [manualError, setManualError] = useState<string | null>(null);

  const stopCamera = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  useEffect(() => {
    if (!open) {
      stopCamera();
      return;
    }

    let cancelled = false;
    handledRef.current = false;

    queueMicrotask(() => {
      if (cancelled) return;
      setCameraError(null);
      setManualError(null);
      setScanHint('Vise le QR Code de la balise dans le cadre');
    });

    const startScanner = async () => {
      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        !navigator.mediaDevices.getUserMedia
      ) {
        if (!cancelled) {
          setCameraError(
            "Caméra indisponible dans ce navigateur. Utilise le champ ci-dessous pour coller le lien ou le code."
          );
        }
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });

        if (cancelled) {
          for (const t of stream.getTracks()) t.stop();
          return;
        }

        streamRef.current = stream;
        const video = videoRef.current;
        if (!video) return;

        video.srcObject = stream;
        await video.play().catch(() => undefined);

        let lastScanTs = 0;

        const scanFrame = (ts: number) => {
          if (cancelled || handledRef.current) return;

          if (ts - lastScanTs >= 140) {
            lastScanTs = ts;
            const currentVideo = videoRef.current;
            const canvas = canvasRef.current;

            if (
              currentVideo &&
              canvas &&
              currentVideo.readyState >= currentVideo.HAVE_ENOUGH_DATA &&
              currentVideo.videoWidth > 0 &&
              currentVideo.videoHeight > 0
            ) {
              const targetWidth = Math.min(currentVideo.videoWidth, 720);
              const scale = targetWidth / currentVideo.videoWidth;
              const targetHeight = Math.round(currentVideo.videoHeight * scale);

              if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
                canvas.width = targetWidth;
                canvas.height = targetHeight;
              }

              const ctx = canvas.getContext('2d', { willReadFrequently: true });
              if (ctx) {
                ctx.drawImage(currentVideo, 0, 0, targetWidth, targetHeight);
                const imgData = ctx.getImageData(0, 0, targetWidth, targetHeight);
                const decoded = jsQR(imgData.data, targetWidth, targetHeight, {
                  inversionAttempts: 'attemptBoth',
                });

                if (decoded?.data) {
                  const token = extractBeaconToken(decoded.data);
                  if (token) {
                    handledRef.current = true;
                    stopCamera();
                    onDetectedToken(token);
                    return;
                  }
                  setScanHint('QR Code détecté mais non reconnu pour ce rallye…');
                }
              }
            }
          }

          rafRef.current = requestAnimationFrame(scanFrame);
        };

        rafRef.current = requestAnimationFrame(scanFrame);
      } catch (err) {
        if (cancelled) return;
        const name = err instanceof DOMException ? err.name : '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setCameraError(
            "Accès à la caméra refusé. Autorise la caméra dans les réglages ou saisis le lien ci-dessous."
          );
        } else {
          setCameraError(
            "Impossible d'ouvrir la caméra. Tu peux saisir ou coller le lien de la balise ci-dessous."
          );
        }
      }
    };

    void startScanner();

    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [open, onDetectedToken, stopCamera]);

  if (!open) return null;

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const token = extractBeaconToken(manualInput);
    if (!token) {
      setManualError('Lien ou identifiant UUID de balise invalide.');
      return;
    }
    setManualError(null);
    stopCamera();
    onDetectedToken(token);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="qr-modal-title"
      className="fixed inset-0 z-[100] bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full p-5 space-y-4 shadow-xl text-slate-900">
        <div className="flex items-center justify-between gap-2">
          <h2 id="qr-modal-title" className="text-lg font-extrabold flex items-center gap-2">
            <QrCodeIcon size={20} className="text-blue-700" />
            Scanner une balise
          </h2>
          <button
            type="button"
            aria-label="Fermer le scanner"
            onClick={() => {
              stopCamera();
              onClose();
            }}
            className="min-h-[44px] min-w-[44px] -mr-1 bg-slate-100 hover:bg-slate-200 rounded-xl flex items-center justify-center text-slate-600 transition"
          >
            <XIcon size={18} />
          </button>
        </div>

        {cameraError ? (
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm font-medium text-amber-900 flex items-start gap-2.5">
            <AlertTriangleIcon size={18} className="shrink-0 mt-0.5 text-amber-600" />
            <span>{cameraError}</span>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="relative w-full aspect-square max-h-[290px] bg-slate-950 rounded-2xl overflow-hidden border border-slate-200">
              <video
                ref={videoRef}
                playsInline
                muted
                autoPlay
                className="w-full h-full object-cover"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-8 border-2 border-orange-500 rounded-2xl shadow-[0_0_0_9999px_rgba(2,6,23,0.4)]"
              />
            </div>
            <p className="text-xs font-medium text-center text-slate-600">{scanHint}</p>
            <canvas ref={canvasRef} className="hidden" />
          </div>
        )}

        <form onSubmit={handleManualSubmit} className="space-y-2 pt-3 border-t border-slate-200">
          <label
            htmlFor="manual-beacon-input"
            className="block text-xs font-bold uppercase tracking-wider text-slate-600"
          >
            Ou coller l&apos;URL / UUID de la balise
          </label>
          <div className="flex gap-2">
            <input
              id="manual-beacon-input"
              type="text"
              value={manualInput}
              onChange={(e) => {
                setManualInput(e.target.value);
                setManualError(null);
              }}
              placeholder="https://.../scan?token=..."
              className="flex-1 min-h-[44px] px-3 py-2 rounded-xl bg-slate-50 border border-slate-300 text-xs font-mono focus:bg-white focus:border-blue-700 outline-none"
            />
            <button
              type="submit"
              className="min-h-[44px] px-4 bg-blue-700 hover:bg-blue-800 text-white rounded-xl text-sm font-bold transition shrink-0"
            >
              Valider
            </button>
          </div>
          {manualError && <p className="text-xs font-semibold text-red-600">{manualError}</p>}
        </form>
      </div>
    </div>
  );
}
