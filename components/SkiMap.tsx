'use client';

import { memo, useEffect, useMemo, useRef, useState } from 'react';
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
import { getDistanceMeters } from '@/lib/distance';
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
  html: `<div style="background:#FF3B00;width:22px;height:22px;border-radius:3px;border:3px solid #ffffff;box-shadow:0 0 0 2px #0E0E0E, 0 4px 12px rgba(255,59,0,0.6);"></div>`,
  iconSize: [22, 22],
  iconAnchor: [11, 11],
});

const playerIcon = new L.DivIcon({
  className: 'custom-player-marker',
  html: `<div style="background:#0E0E0E;width:16px;height:16px;border-radius:50%;border:3px solid #ffffff;box-shadow:0 0 0 2px #0E0E0E, 0 2px 10px rgba(14,14,14,0.45);"></div>`,
  iconSize: [16, 16],
  iconAnchor: [8, 8],
});

const SAN_SICARIO_CENTER: [number, number] = [44.958, 6.803];

interface SkiMapProps {
  activeBeacon: PublicBeacon | null;
  validatedBeacons: ValidatedBeacon[];
  isVisible?: boolean;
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

function MapResizer({
  isFullscreen,
  isVisible,
}: {
  isFullscreen: boolean;
  isVisible: boolean;
}) {
  const map = useMap();
  useEffect(() => {
    if (!isVisible) return;
    const timer = setTimeout(() => {
      map.invalidateSize({ animate: false });
    }, 120);
    return () => clearTimeout(timer);
  }, [isFullscreen, isVisible, map]);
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
          className="min-h-[44px] min-w-[44px] bg-white hover:bg-[#F6F5F2] text-[#0E0E0E] border-2 border-[#0E0E0E] rounded-sm shadow-sm flex items-center justify-center active:scale-95 transition"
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
            className={`min-h-[44px] min-w-[44px] border-2 rounded-sm shadow-sm flex items-center justify-center active:scale-95 transition ${
              isPanEnabled
                ? 'bg-[#FF3B00] text-white border-[#0E0E0E]'
                : 'bg-white hover:bg-[#F6F5F2] text-[#0E0E0E] border-[#0E0E0E]'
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
          className="min-h-[44px] min-w-[44px] bg-[#0E0E0E] hover:bg-[#262626] text-white border-2 border-white rounded-sm shadow-md flex items-center justify-center active:scale-95 transition"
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
          className="min-h-[44px] min-w-[44px] bg-white hover:bg-[#F6F5F2] text-[#FF3B00] border-2 border-[#0E0E0E] rounded-sm shadow-sm flex items-center justify-center active:scale-95 transition"
        >
          <CompassIcon size={18} />
        </button>
      </div>
    </>
  );
}

const SkiMap = memo(function SkiMap({
  activeBeacon,
  validatedBeacons,
  isVisible = true,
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
  const lastEmittedGeoRef = useRef<{ lat: number; lng: number; alt: number | null } | null>(null);

  const locatedActive = useMemo(
    () => (hasCoords(activeBeacon) ? activeBeacon : null),
    [activeBeacon]
  );
  const locatedValidated = useMemo(
    () => validatedBeacons.filter(hasCoords),
    [validatedBeacons]
  );

  const targetPos: [number, number] | null = useMemo(
    () =>
      locatedActive
        ? [locatedActive.latitude, locatedActive.longitude]
        : locatedValidated.length > 0
          ? [
              locatedValidated[locatedValidated.length - 1].latitude,
              locatedValidated[locatedValidated.length - 1].longitude,
            ]
          : null,
    [locatedActive, locatedValidated]
  );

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
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        const alt =
          typeof pos.coords.altitude === 'number' && Number.isFinite(pos.coords.altitude)
            ? Math.round(pos.coords.altitude)
            : null;

        // Filtre le micro-bruit GPS (< 4 m et < 5 m d'altitude) pour éviter des re-rendus inutiles
        const prev = lastEmittedGeoRef.current;
        if (prev) {
          const moved = getDistanceMeters(prev.lat, prev.lng, lat, lng);
          const altChanged =
            alt !== prev.alt && (alt === null || prev.alt === null || Math.abs(alt - prev.alt) >= 5);
          if (moved < 4 && !altChanged) {
            return;
          }
        }
        lastEmittedGeoRef.current = { lat, lng, alt };

        const coords: [number, number] = [lat, lng];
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
            hint: 'Ta position se réaffichera dès que le signal satellite revient.',
          });
        }
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 5000 }
    );
    return () => navigator.geolocation.clearWatch(watchId);
  }, [onPositionChange, gpsRetryKey]);

  return (
    <div className="space-y-2">
      <div
        className={
          isFullscreen
            ? 'fixed inset-0 z-50 w-screen h-dvh bg-[#F6F5F2] pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]'
            : 'relative z-0 isolate overflow-hidden w-full h-[380px] rounded-sm border-2 border-[#0E0E0E] shadow-[4px_4px_0px_#0E0E0E] bg-[#ECEAE4]'
        }
      >
        <MapContainer
          center={initialCenter}
          zoom={14}
          minZoom={11}
          maxZoom={18}
          preferCanvas={true}
          dragging={draggingEnabled}
          scrollWheelZoom={draggingEnabled}
          className="w-full h-full z-0"
          zoomControl={false}
        >
          <MapResizer isFullscreen={isFullscreen} isVisible={isVisible} />
          <MapDragController enabled={draggingEnabled} />
          <MapTargetFollower targetBeacon={locatedActive} />

          {useOsmFallback ? (
            <TileLayer
              attribution='&copy; OpenStreetMap'
              url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
              crossOrigin="anonymous"
              maxNativeZoom={19}
              maxZoom={18}
              updateWhenIdle={true}
              updateWhenZooming={false}
              keepBuffer={4}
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
              crossOrigin="anonymous"
              maxNativeZoom={17}
              maxZoom={18}
              updateWhenIdle={true}
              updateWhenZooming={false}
              keepBuffer={4}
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
            crossOrigin="anonymous"
            minZoom={11}
            maxNativeZoom={18}
            maxZoom={18}
            updateWhenIdle={true}
            updateWhenZooming={false}
            keepBuffer={3}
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
                  color: '#FF3B00',
                  fillColor: '#FF3B00',
                  fillOpacity: 0.18,
                  weight: 2.5,
                }}
              />
              <Marker position={[locatedActive.latitude, locatedActive.longitude]} icon={targetIcon}>
                <Popup>
                  <strong>Objectif : {locatedActive.name}</strong>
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

        {/* Indication anti-scroll-trap quand la carte n'est pas verrouillée en plein écran */}
        {!isFullscreen && !panUnlocked && (
          <button
            type="button"
            onClick={() => setPanUnlocked(true)}
            className="absolute top-2.5 left-1/2 -translate-x-1/2 z-[999] bg-[#0E0E0E]/90 hover:bg-[#0E0E0E] text-white px-3 py-1.5 rounded-sm text-[11px] font-mono font-bold uppercase tracking-wider shadow-sm whitespace-nowrap transition"
          >
            Toucher pour déplacer
          </button>
        )}

        {/* Bandeau discret si la balise active n'a pas encore de coordonnées GPS */}
        {activeBeacon && !locatedActive && (
          <div className="absolute top-12 left-2.5 right-16 z-[1000] bg-[#FFF1EC] border-2 border-[#FF3B00] rounded-sm px-3 py-2 text-xs font-bold text-[#0E0E0E] shadow-sm pointer-events-none">
            {activeBeacon.name} — GPS en attente
          </div>
        )}

        {/* Bandeau discret si le fond de carte est indisponible / bascule OSM */}
        {(tileOfflineError || useOsmFallback) && (
          <div className="absolute bottom-7 right-2.5 z-[1000] max-w-[230px] bg-[#0E0E0E]/90 text-white border border-white/20 rounded-sm px-2.5 py-1.5 text-[11px] font-semibold shadow flex items-center gap-1.5 pointer-events-none">
            <WifiOffIcon size={13} className="shrink-0 text-[#FF3B00]" />
            <span>
              {tileOfflineError ? 'Carte hors-ligne.' : 'Bascule OpenStreetMap.'}
            </span>
          </div>
        )}
      </div>

      {/* Message d'aide GPS en dessous de la carte (hors plein écran) */}
      {gpsError && (
        <div
          role="status"
          className="bg-white border-2 border-[#0E0E0E] rounded-sm p-3 flex items-start justify-between gap-3 text-xs text-[#0E0E0E]"
        >
          <div className="flex items-start gap-2 min-w-0">
            <AlertTriangleIcon size={15} className="shrink-0 mt-0.5 text-[#FF3B00]" />
            <div className="space-y-0.5">
              <p className="font-bold">{gpsError.title}</p>
              <p className="text-[#6B6A66] leading-snug">{gpsError.hint}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setGpsError(null);
              setGpsRetryKey((k) => k + 1);
            }}
            className="min-h-[44px] px-3 bg-[#0E0E0E] hover:bg-[#FF3B00] text-white rounded-sm text-xs font-bold shrink-0 transition"
          >
            Réessayer
          </button>
        </div>
      )}
    </div>
  );
});

export default SkiMap;
