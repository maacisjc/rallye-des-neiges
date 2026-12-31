'use client';

import { useEffect, useRef, useState } from 'react';
import { MapContainer, TileLayer, Marker, Popup, Circle, useMap } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  AlertTriangleIcon,
  CompassIcon,
  LocateIcon,
  MaximizeIcon,
  MinimizeIcon,
  MoveIcon,
  WifiOffIcon,
} from '@/components/Icons';
import { formatDistance, getDistanceMeters } from '@/lib/distance';
import type { PublicBeacon, ValidatedBeacon } from '@/lib/types';

const validatedIcon = new L.Icon({
  iconUrl: '/leaflet/marker-icon.png',
  iconRetinaUrl: '/leaflet/marker-icon-2x.png',
  shadowUrl: '/leaflet/marker-shadow.png',
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  popupAnchor: [1, -34],
});

const targetIcon = new L.DivIcon({
  className: 'custom-target-marker',
  html: `<div style="background:#ea580c;width:22px;height:22px;border-radius:50%;border:3px solid #ffffff;box-shadow:0 0 0 2px #0f172a, 0 4px 12px rgba(234,88,12,0.65);"></div>`,
  iconSize: [22, 22],
  iconAnchor: [11, 11],
});

const playerIcon = new L.DivIcon({
  className: 'custom-player-marker',
  html: `<div style="background:#1d4ed8;width:16px;height:16px;border-radius:50%;border:3px solid #ffffff;box-shadow:0 0 0 2px #0f172a, 0 2px 10px rgba(29,78,216,0.6);"></div>`,
  iconSize: [16, 16],
  iconAnchor: [8, 8],
});

const SAN_SICARIO_CENTER: [number, number] = [44.958, 6.803];

interface SkiMapProps {
  activeBeacon: PublicBeacon | null;
  validatedBeacons: ValidatedBeacon[];
  onPositionChange?: (pos: [number, number] | null, altitude?: number | null) => void;
}

function hasCoords<T extends PublicBeacon>(
  b: T | null | undefined
): b is T & {
  latitude: number;
  longitude: number;
} {
  return Boolean(
    b &&
      typeof b.latitude === 'number' &&
      !Number.isNaN(b.latitude) &&
      typeof b.longitude === 'number' &&
      !Number.isNaN(b.longitude)
  );
}

function MapResizer({ isFullscreen }: { isFullscreen: boolean }) {
  const map = useMap();
  useEffect(() => {
    const timer = setTimeout(() => {
      map.invalidateSize();
    }, 150);
    return () => clearTimeout(timer);
  }, [isFullscreen, map]);
  return null;
}

function MapDragController({ enabled }: { enabled: boolean }) {
  const map = useMap();
  useEffect(() => {
    if (enabled) {
      map.dragging.enable();
      map.scrollWheelZoom.enable();
    } else {
      map.dragging.disable();
      map.scrollWheelZoom.disable();
    }
  }, [enabled, map]);
  return null;
}

function MapTargetFollower({
  targetBeacon,
}: {
  targetBeacon: (PublicBeacon & { latitude: number; longitude: number }) | null;
}) {
  const map = useMap();
  const lastTargetIdRef = useRef<string | null>(targetBeacon?.id ?? null);

  useEffect(() => {
    if (!targetBeacon) {
      lastTargetIdRef.current = null;
      return;
    }

    if (lastTargetIdRef.current !== targetBeacon.id) {
      lastTargetIdRef.current = targetBeacon.id;
      map.flyTo([targetBeacon.latitude, targetBeacon.longitude], Math.max(map.getZoom(), 14));
    }
  }, [map, targetBeacon]);

  return null;
}

function CompactMapControls({
  userPos,
  targetPos,
  isFullscreen,
  isPanEnabled,
  onTogglePan,
  onRetryGps,
  onToggleFullscreen,
}: {
  userPos: [number, number] | null;
  targetPos: [number, number] | null;
  isFullscreen: boolean;
  isPanEnabled: boolean;
  onTogglePan: () => void;
  onRetryGps: () => void;
  onToggleFullscreen: () => void;
}) {
  const map = useMap();

  return (
    <>
      {/* Coin haut-droit : Plein écran + activer/verrouiller le déplacement */}
      <div className="absolute top-2.5 right-2.5 z-[1000] flex flex-col gap-2">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleFullscreen();
          }}
          aria-label={isFullscreen ? 'Quitter le plein écran' : 'Ouvrir en plein écran'}
          title={isFullscreen ? 'Réduire' : 'Plein écran'}
          className="min-h-[44px] min-w-[44px] bg-white/95 hover:bg-white text-slate-900 border border-slate-200 rounded-xl shadow-sm flex items-center justify-center active:scale-95 transition"
        >
          {isFullscreen ? <MinimizeIcon size={18} /> : <MaximizeIcon size={18} />}
        </button>

        {!isFullscreen && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onTogglePan();
            }}
            aria-label={
              isPanEnabled
                ? 'Verrouiller le déplacement de la carte'
                : 'Activer le déplacement de la carte'
            }
            aria-pressed={isPanEnabled}
            title={isPanEnabled ? 'Verrouiller la carte' : 'Déplacer la carte'}
            className={`min-h-[44px] min-w-[44px] border rounded-xl shadow-sm flex items-center justify-center active:scale-95 transition ${
              isPanEnabled
                ? 'bg-blue-700 text-white border-blue-800'
                : 'bg-white/95 hover:bg-white text-slate-700 border-slate-200'
            }`}
          >
            <MoveIcon size={18} />
          </button>
        )}
      </div>

      {/* Coin bas-gauche (au-dessus du bord, ne recouvre jamais l'attribution en bas-droite) */}
      <div className="absolute bottom-7 left-2.5 z-[1000] flex flex-col gap-2">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (userPos) {
              map.flyTo(userPos, 15);
            } else {
              onRetryGps();
            }
          }}
          aria-label="Ma position GPS"
          title="Ma position"
          className="min-h-[44px] min-w-[44px] bg-blue-700 hover:bg-blue-800 text-white border border-white/80 rounded-xl shadow-md flex items-center justify-center active:scale-95 transition"
        >
          <LocateIcon size={18} />
        </button>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (targetPos) {
              map.flyTo(targetPos, 15);
            } else {
              map.flyTo(SAN_SICARIO_CENTER, 14);
            }
          }}
          aria-label={targetPos ? 'Centrer sur la balise cible' : 'Recentrer sur la station'}
          title={targetPos ? 'Voir la cible' : 'Recentrer station'}
          className="min-h-[44px] min-w-[44px] bg-white/95 hover:bg-white text-orange-600 border border-slate-200 rounded-xl shadow-sm flex items-center justify-center active:scale-95 transition"
        >
          <CompassIcon size={18} />
        </button>
      </div>
    </>
  );
}

export default function SkiMap({
  activeBeacon,
  validatedBeacons,
  onPositionChange,
}: SkiMapProps) {
  const [userPos, setUserPos] = useState<[number, number] | null>(null);
  const [gpsError, setGpsError] = useState<{ title: string; hint: string } | null>(null);
  const [gpsRetryKey, setGpsRetryKey] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [panUnlocked, setPanUnlocked] = useState(false);
  const [useOsmFallback, setUseOsmFallback] = useState(false);
  const [tileOfflineError, setTileOfflineError] = useState(false);
  const topoErrorCountRef = useRef(0);
  const osmErrorCountRef = useRef(0);

  const locatedActive = hasCoords(activeBeacon) ? activeBeacon : null;
  const locatedValidated = validatedBeacons.filter(hasCoords);

  const targetPos: [number, number] | null = locatedActive
    ? [locatedActive.latitude, locatedActive.longitude]
    : locatedValidated.length > 0
      ? [
          locatedValidated[locatedValidated.length - 1].latitude,
          locatedValidated[locatedValidated.length - 1].longitude,
        ]
      : null;

  const initialCenter: [number, number] = targetPos || SAN_SICARIO_CENTER;
  const draggingEnabled = isFullscreen || panUnlocked;

  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      queueMicrotask(() => {
        setGpsError({
          title: 'Géolocalisation indisponible',
          hint: 'Cet appareil ne permet pas de suivre ta position GPS.',
        });
      });
      return;
    }

    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const coords: [number, number] = [pos.coords.latitude, pos.coords.longitude];
        const alt =
          typeof pos.coords.altitude === 'number' && Number.isFinite(pos.coords.altitude)
            ? Math.round(pos.coords.altitude)
            : null;
        setUserPos(coords);
        setGpsError(null);
        onPositionChange?.(coords, alt);
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          setGpsError({
            title: 'Localisation refusée',
            hint: 'Sur iPhone : Réglages → Confidentialité → Service de localisation → Safari → Lorsque vous utilisez l’app.',
          });
        } else if (err.code === err.TIMEOUT) {
          setGpsError({
            title: 'Signal GPS lent',
            hint: 'Dégage le téléphone des gants ou attends quelques secondes à ciel ouvert.',
          });
        } else {
          setGpsError({
            title: 'Position GPS indisponible',
            hint: 'La distance se réaffichera dès que le signal satellite revient.',
          });
        }
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 5000 }
    );
    return () => navigator.geolocation.clearWatch(watchId);
  }, [onPositionChange, gpsRetryKey]);

  const distanceMeters =
    userPos && locatedActive
      ? getDistanceMeters(userPos[0], userPos[1], locatedActive.latitude, locatedActive.longitude)
      : null;

  return (
    <div className="space-y-2">
      <div
        className={
          isFullscreen
            ? 'fixed inset-0 z-50 w-screen h-dvh bg-slate-100 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]'
            : 'relative z-0 isolate overflow-hidden w-full h-[340px] rounded-2xl overflow-hidden border border-slate-200 shadow-sm bg-slate-200/60'
        }
      >
        <MapContainer
          center={initialCenter}
          zoom={14}
          dragging={draggingEnabled}
          scrollWheelZoom={draggingEnabled}
          className="w-full h-full z-0"
          zoomControl={false}
        >
          <MapResizer isFullscreen={isFullscreen} />
          <MapDragController enabled={draggingEnabled} />
          <MapTargetFollower targetBeacon={locatedActive} />

          {useOsmFallback ? (
            <TileLayer
              attribution='&copy; OpenStreetMap'
              url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
              eventHandlers={{
                tileerror: () => {
                  osmErrorCountRef.current += 1;
                  if (osmErrorCountRef.current >= 2) {
                    setTileOfflineError(true);
                  }
                },
                tileload: () => {
                  osmErrorCountRef.current = 0;
                  setTileOfflineError(false);
                },
              }}
            />
          ) : (
            <TileLayer
              attribution='&copy; OpenTopoMap'
              url="https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png"
              eventHandlers={{
                tileerror: () => {
                  topoErrorCountRef.current += 1;
                  if (topoErrorCountRef.current >= 2) {
                    setUseOsmFallback(true);
                  }
                },
                tileload: () => {
                  topoErrorCountRef.current = 0;
                },
              }}
            />
          )}

          <TileLayer
            attribution='&copy; OpenSnowMap'
            url="https://tiles.opensnowmap.org/pistes/{z}/{x}/{y}.png"
            opacity={0.85}
          />

          {userPos && (
            <Marker position={userPos} icon={playerIcon}>
              <Popup>Ton équipe</Popup>
            </Marker>
          )}

          {locatedValidated.map((b) => (
            <Marker key={`val-${b.id}`} position={[b.latitude, b.longitude]} icon={validatedIcon}>
              <Popup>
                <strong>
                  Étape {b.step_number} : {b.name}
                </strong>
              </Popup>
            </Marker>
          ))}

          {locatedActive && (
            <>
              <Circle
                center={[locatedActive.latitude, locatedActive.longitude]}
                radius={100}
                pathOptions={{
                  color: '#ea580c',
                  fillColor: '#f97316',
                  fillOpacity: 0.2,
                  weight: 2.5,
                }}
              />
              <Marker position={[locatedActive.latitude, locatedActive.longitude]} icon={targetIcon}>
                <Popup>
                  <strong>Objectif : {locatedActive.name}</strong>
                  {distanceMeters !== null && (
                    <>
                      <br />
                      Distance : {formatDistance(distanceMeters)}
                    </>
                  )}
                </Popup>
              </Marker>
            </>
          )}

          <CompactMapControls
            userPos={userPos}
            targetPos={targetPos}
            isFullscreen={isFullscreen}
            isPanEnabled={panUnlocked}
            onTogglePan={() => setPanUnlocked((v) => !v)}
            onRetryGps={() => {
              setGpsError(null);
              setGpsRetryKey((k) => k + 1);
            }}
            onToggleFullscreen={() => setIsFullscreen((v) => !v)}
          />
        </MapContainer>

        {/* Badge distance en haut-gauche */}
        {distanceMeters !== null && locatedActive && (
          <div className="absolute top-2.5 left-2.5 z-[1000] min-h-[36px] flex items-center bg-white/95 text-slate-900 px-3 py-1.5 rounded-xl border border-slate-200 shadow-sm text-xs font-extrabold tabular-nums pointer-events-none">
            {formatDistance(distanceMeters)}
          </div>
        )}

        {/* Indication anti-scroll-trap quand la carte n'est pas verrouillée en plein écran */}
        {!isFullscreen && !panUnlocked && (
          <button
            type="button"
            onClick={() => setPanUnlocked(true)}
            className="absolute top-2.5 left-1/2 -translate-x-1/2 z-[999] bg-slate-900/80 hover:bg-slate-900 text-white px-3 py-1.5 rounded-full text-[11px] font-semibold shadow-sm whitespace-nowrap backdrop-blur-sm transition"
          >
            Toucher pour déplacer la carte
          </button>
        )}

        {/* Bandeau discret si la balise active n'a pas encore de coordonnées GPS */}
        {activeBeacon && !locatedActive && (
          <div className="absolute top-12 left-2.5 right-16 z-[1000] bg-amber-50/95 border border-amber-200 rounded-xl px-3 py-2 text-xs font-semibold text-amber-900 shadow-sm pointer-events-none">
            {activeBeacon.name} — GPS en attente
          </div>
        )}

        {/* Bandeau discret si le fond de carte est indisponible / bascule OSM */}
        {(tileOfflineError || useOsmFallback) && (
          <div className="absolute bottom-7 right-2.5 z-[1000] max-w-[230px] bg-slate-900/90 text-white border border-slate-700 rounded-xl px-2.5 py-1.5 text-[11px] font-semibold shadow flex items-center gap-1.5 pointer-events-none">
            <WifiOffIcon size={13} className="shrink-0 text-amber-300" />
            <span>
              {tileOfflineError
                ? 'Carte hors-ligne (distance GPS active).'
                : 'Bascule OpenStreetMap.'}
            </span>
          </div>
        )}
      </div>

      {/* Message d'aide GPS en dessous de la carte (hors plein écran) */}
      {gpsError && (
        <div
          role="status"
          className="bg-amber-50 border border-amber-200 rounded-xl p-3 flex items-start justify-between gap-3 text-xs text-amber-900"
        >
          <div className="flex items-start gap-2 min-w-0">
            <AlertTriangleIcon size={15} className="shrink-0 mt-0.5 text-amber-600" />
            <div className="space-y-0.5">
              <p className="font-bold">{gpsError.title}</p>
              <p className="text-amber-800/90 leading-snug">{gpsError.hint}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setGpsError(null);
              setGpsRetryKey((k) => k + 1);
            }}
            className="min-h-[44px] px-3 bg-white hover:bg-amber-100 border border-amber-300 text-amber-900 rounded-lg text-xs font-bold shrink-0 transition"
          >
            Réessayer
          </button>
        </div>
      )}
    </div>
  );
}
