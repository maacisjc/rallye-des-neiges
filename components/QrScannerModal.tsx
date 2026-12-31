'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangleIcon, QrCodeIcon, RefreshIcon, XIcon } from '@/components/Icons';

interface QrScannerModalProps {
  open: boolean;
  onClose: () => void;
  onDetectedToken: (token: string) => void;
}

type NativeBarcodeDetector = {
  detect: (source: ImageBitmapSource) => Promise<Array<{ rawValue?: string }>>;
};

type NativeBarcodeDetectorCtor = {
  new (options?: { formats?: string[] }): NativeBarcodeDetector;
  getSupportedFormats?: () => Promise<string[]>;
};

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

async function createNativeQrDetector(): Promise<NativeBarcodeDetector | null> {
  if (typeof window === 'undefined') return null;
  const Ctor = (window as unknown as { BarcodeDetector?: NativeBarcodeDetectorCtor })
    .BarcodeDetector;
  if (!Ctor) return null;
  try {
    if (typeof Ctor.getSupportedFormats === 'function') {
      const formats = await Ctor.getSupportedFormats();
      if (!formats.includes('qr_code')) return null;
    }
    return new Ctor({ formats: ['qr_code'] });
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
  const onDetectedTokenRef = useRef(onDetectedToken);

  useEffect(() => {
    onDetectedTokenRef.current = onDetectedToken;
  }, [onDetectedToken]);

  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);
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
    const video = videoRef.current;
    if (video) {
      video.pause();
      video.srcObject = null;
    }
  }, []);

  // IMPORTANT : dépend uniquement de [open, stopCamera, retryCount] pour éviter tout redémarrage/écran noir
  // si le parent se re-rend (GPS watchPosition, polling réseau, toast, etc.)
  useEffect(() => {
    if (!open) {
      stopCamera();
      return;
    }

    let cancelled = false;
    handledRef.current = false;

    queueMicrotask(() => {
      if (cancelled) return;
      setCameraReady(false);
      setCameraError(null);
      setManualError(null);
      setScanHint('Vise le QR Code de la balise dans le cadre');
    });

    const acquireStream = async (): Promise<MediaStream> => {
      try {
        return await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });
      } catch {
        // Repli compatible anciens navigateurs / webcams bureau
        return navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
      }
    };

    const startScanner = async () => {
      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        !navigator.mediaDevices.getUserMedia
      ) {
        if (!cancelled) {
          setCameraError(
            'Caméra indisponible dans ce navigateur. Utilise le champ ci-dessous pour coller le lien ou le code.'
          );
        }
        return;
      }

      try {
        // Prépare en parallèle le flux caméra et le détecteur natif (accéléré matériel)
        const [stream, nativeDetector] = await Promise.all([
          acquireStream(),
          createNativeQrDetector(),
        ]);

        if (cancelled) {
          for (const t of stream.getTracks()) t.stop();
          return;
        }

        // Charge jsQR uniquement en repli si BarcodeDetector natif n'est pas disponible (ex. Safari iOS)
        let jsQrDecode: typeof import('jsqr').default | null = null;
        if (!nativeDetector) {
          const mod = await import('jsqr');
          jsQrDecode = mod.default;
          if (cancelled) {
            for (const t of stream.getTracks()) t.stop();
            return;
          }
        }

        // Stabilise le focus et le zoom (évite les sauts de focale / zoom sur les capteurs mobiles)
        const videoTrack = stream.getVideoTracks()[0];
        if (videoTrack && typeof videoTrack.getCapabilities === 'function') {
          try {
            const caps = videoTrack.getCapabilities() as MediaTrackCapabilities & {
              focusMode?: string[];
              zoom?: { min?: number; max?: number };
            };
            const advanced: Array<Record<string, unknown>> = [];
            if (Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
              advanced.push({ focusMode: 'continuous' });
            }
            if (
              caps.zoom &&
              typeof caps.zoom.min === 'number' &&
              typeof caps.zoom.max === 'number'
            ) {
              const targetZoom = Math.min(Math.max(1, caps.zoom.min), caps.zoom.max);
              advanced.push({ zoom: targetZoom });
            }
            if (advanced.length > 0 && typeof videoTrack.applyConstraints === 'function') {
              await videoTrack.applyConstraints({
                advanced: advanced as MediaTrackConstraintSet[],
              });
            }
          } catch {
            // Contraintes avancées optionnelles : ignorer si non supportées
          }
        }

        streamRef.current = stream;
        const video = videoRef.current;
        if (!video) {
          for (const t of stream.getTracks()) t.stop();
          streamRef.current = null;
          return;
        }

        video.setAttribute('playsinline', 'true');
        video.setAttribute('webkit-playsinline', 'true');
        video.muted = true;
        video.srcObject = stream;

        await new Promise<void>((resolve) => {
          if (video.readyState >= video.HAVE_METADATA) {
            resolve();
            return;
          }
          const onLoaded = () => {
            video.removeEventListener('loadedmetadata', onLoaded);
            resolve();
          };
          video.addEventListener('loadedmetadata', onLoaded);
          setTimeout(onLoaded, 1500);
        });

        if (cancelled) {
          stopCamera();
          return;
        }

        await video.play().catch(() => undefined);
        if (!cancelled) {
          setCameraReady(true);
        }

        let lastScanTs = 0;
        let nativeBusy = false;
        let frameParity = 0;

        const handleDecodedRaw = (rawValue: string) => {
          const token = extractBeaconToken(rawValue);
          if (token) {
            handledRef.current = true;
            stopCamera();
            onDetectedTokenRef.current(token);
            return true;
          }
          setScanHint('QR Code détecté mais non reconnu pour ce rallye…');
          return false;
        };

        const scanFrame = (ts: number) => {
          if (cancelled || handledRef.current) return;

          if (ts - lastScanTs >= 180) {
            lastScanTs = ts;
            const currentVideo = videoRef.current;

            if (
              currentVideo &&
              currentVideo.readyState >= currentVideo.HAVE_ENOUGH_DATA &&
              currentVideo.videoWidth > 0 &&
              currentVideo.videoHeight > 0
            ) {
              if (nativeDetector) {
                if (!nativeBusy) {
                  nativeBusy = true;
                  nativeDetector
                    .detect(currentVideo)
                    .then((codes) => {
                      if (cancelled || handledRef.current) return;
                      for (const code of codes) {
                        if (code.rawValue && handleDecodedRaw(code.rawValue)) {
                          return;
                        }
                      }
                    })
                    .catch(() => {
                      // Ignorer les erreurs ponctuelles d'image
                    })
                    .finally(() => {
                      nativeBusy = false;
                    });
                }
              } else if (jsQrDecode) {
                const canvas = canvasRef.current;
                if (canvas) {
                  // Alterne entre recadrage central rapide (viseur) et cadre complet pour économiser ~45% CPU
                  frameParity = (frameParity + 1) % 3;
                  const useCenterCrop = frameParity !== 0;

                  const vw = currentVideo.videoWidth;
                  const vh = currentVideo.videoHeight;
                  const ctx = canvas.getContext('2d', { willReadFrequently: true });

                  if (ctx) {
                    let targetWidth: number;
                    let targetHeight: number;

                    if (useCenterCrop) {
                      const cropSide = Math.round(Math.min(vw, vh) * 0.78);
                      const sx = Math.round((vw - cropSide) / 2);
                      const sy = Math.round((vh - cropSide) / 2);
                      targetWidth = Math.min(cropSide, 420);
                      targetHeight = targetWidth;
                      if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
                        canvas.width = targetWidth;
                        canvas.height = targetHeight;
                      }
                      ctx.drawImage(
                        currentVideo,
                        sx,
                        sy,
                        cropSide,
                        cropSide,
                        0,
                        0,
                        targetWidth,
                        targetHeight
                      );
                    } else {
                      targetWidth = Math.min(vw, 560);
                      targetHeight = Math.round((vh * targetWidth) / vw);
                      if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
                        canvas.width = targetWidth;
                        canvas.height = targetHeight;
                      }
                      ctx.drawImage(currentVideo, 0, 0, targetWidth, targetHeight);
                    }

                    const imgData = ctx.getImageData(0, 0, targetWidth, targetHeight);
                    const decoded = jsQrDecode(imgData.data, targetWidth, targetHeight, {
                      inversionAttempts: 'attemptBoth',
                    });

                    if (decoded?.data && handleDecodedRaw(decoded.data)) {
                      return;
                    }
                  }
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
            'Accès à la caméra refusé. Autorise la caméra dans les réglages ou saisis le lien ci-dessous.'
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
  }, [open, stopCamera, retryCount]);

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
    onDetectedTokenRef.current(token);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="qr-modal-title"
      className="fixed inset-0 z-[100] bg-black/85 flex items-center justify-center p-4"
    >
      <div className="bg-white border-2 border-[#0E0E0E] rounded-sm max-w-md w-full p-5 space-y-4 shadow-[5px_5px_0px_#FF3B00] text-[#0E0E0E]">
        <div className="flex items-center justify-between gap-2">
          <h2 id="qr-modal-title" className="text-lg font-black flex items-center gap-2">
            <QrCodeIcon size={20} className="text-[#FF3B00]" />
            Scanner une balise
          </h2>
          <button
            type="button"
            aria-label="Fermer le scanner"
            onClick={() => {
              stopCamera();
              onClose();
            }}
            className="min-h-[44px] min-w-[44px] -mr-1 bg-[#F6F5F2] hover:bg-[#E8E6E0] border border-[#0E0E0E]/15 rounded-sm flex items-center justify-center text-[#0E0E0E] transition"
          >
            <XIcon size={18} />
          </button>
        </div>

        {cameraError ? (
          <div className="bg-[#FFF1EC] border-2 border-[#FF3B00] rounded-sm p-4 space-y-3 text-sm font-semibold text-[#0E0E0E]">
            <div className="flex items-start gap-2.5">
              <AlertTriangleIcon size={18} className="shrink-0 mt-0.5 text-[#FF3B00]" />
              <span>{cameraError}</span>
            </div>
            <button
              type="button"
              onClick={() => setRetryCount((c) => c + 1)}
              className="w-full min-h-[44px] px-4 bg-[#0E0E0E] hover:bg-[#FF3B00] text-white rounded-sm text-xs font-black uppercase tracking-wider transition flex items-center justify-center gap-2"
            >
              <RefreshIcon size={15} />
              Réessayer la caméra
            </button>
          </div>
        ) : (
          <div className="space-y-2">
            {/* Cadre stable 4:3 (sans box-shadow 9999px ni backdrop-blur qui font scintiller le GPU iOS) */}
            <div className="relative w-full aspect-[4/3] max-h-[300px] bg-[#0E0E0E] rounded-sm overflow-hidden border-2 border-[#0E0E0E]">
              <video
                ref={videoRef}
                playsInline
                muted
                autoPlay
                className="w-full h-full object-cover"
              />

              {!cameraReady && (
                <div className="absolute inset-0 bg-[#0E0E0E] flex items-center justify-center gap-2 text-xs font-mono font-bold text-white">
                  <RefreshIcon size={16} className="animate-spin text-[#FF3B00]" />
                  OUVERTURE DE LA CAMÉRA…
                </div>
              )}

              {/* Viseur léger par 4 coins (aucune surcharge compositeur sur Safari iOS) */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 flex items-center justify-center"
              >
                <div className="relative w-44 h-44 sm:w-48 sm:h-48">
                  <span className="absolute top-0 left-0 w-7 h-7 border-t-4 border-l-4 border-[#FF3B00]" />
                  <span className="absolute top-0 right-0 w-7 h-7 border-t-4 border-r-4 border-[#FF3B00]" />
                  <span className="absolute bottom-0 left-0 w-7 h-7 border-b-4 border-l-4 border-[#FF3B00]" />
                  <span className="absolute bottom-0 right-0 w-7 h-7 border-b-4 border-r-4 border-[#FF3B00]" />
                </div>
              </div>
            </div>
            <p className="text-xs font-semibold text-center text-[#6B6A66]">{scanHint}</p>
            <canvas ref={canvasRef} className="hidden" />
          </div>
        )}

        <form onSubmit={handleManualSubmit} className="space-y-2 pt-3 border-t border-[#0E0E0E]/15">
          <label
            htmlFor="manual-beacon-input"
            className="block text-xs font-mono font-bold uppercase tracking-wider text-[#0E0E0E]"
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
              className="flex-1 min-h-[44px] px-3 py-2 rounded-sm bg-[#F6F5F2] border-2 border-[#0E0E0E]/25 text-base sm:text-xs font-mono focus:bg-white focus:border-[#FF3B00] outline-none"
            />
            <button
              type="submit"
              className="min-h-[44px] px-4 bg-[#0E0E0E] hover:bg-[#FF3B00] text-white rounded-sm text-xs font-black uppercase tracking-wider transition shrink-0"
            >
              Valider
            </button>
          </div>
          {manualError && <p className="text-xs font-bold text-red-600">{manualError}</p>}
        </form>
      </div>
    </div>
  );
}
