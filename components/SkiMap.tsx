'use client';

import { useEffect, useRef, useState } from 'react';
import { MapContainer, TileLayer, Marker, Popup, Circle, useMap } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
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
  html: `<div style="background:#ea580c;width:24px;height:24px;border-radius:50%;border:3px solid #ffffff;box-shadow:0 0 0 3px #0f172a, 0 4px 12px rgba(234,88,12,0.85);"></div>`,
  iconSize: [24, 24],
  iconAnchor: [12, 12],
});

const playerIcon = new L.DivIcon({
  className: 'custom-player-marker',
  html: `<div style="background:#2563eb;width:18px;height:18px;border-radius:50%;border:3px solid #ffffff;box-shadow:0 0 0 2px #0f172a, 0 2px 10px rgba(37,99,235,0.8);"></div>`,
  iconSize: [18, 18],
  iconAnchor: [9, 9],
});

interface SkiMapProps {
  activeBeacon: PublicBeacon | null;
  validatedBeacons: ValidatedBeacon[];
  onPositionChange?: (pos: [number, number] | null) => void;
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

function GloveMapControls({
  userPos,
  targetPos,
  gpsError,
  onRetryGps,
  isFullscreen,
  onToggleFullscreen,
}: {
  userPos: [number, number] | null;
  targetPos: [number, number] | null;
  gpsError: string | null;
  onRetryGps: () => void;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
}) {
  const map = useMap();

  return (
    <>
      {/* Bouton plein écran en haut à droite */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onToggleFullscreen();
        }}
        className="absolute top-3 right-3 z-[1000] min-h-[48px] px-4 bg-white text-slate-950 text-sm font-extrabold rounded-2xl border-2 border-slate-900 shadow-lg active:scale-95 transition"
      >
        {isFullscreen ? '✕ Réduire' : '⛶ Plein écran'}
      </button>

      {/* Message d'erreur / signal lent GPS */}
      {gpsError && (
        <div className="absolute bottom-20 left-3 right-3 z-[1000] bg-red-100 border-2 border-red-600 rounded-2xl px-3.5 py-2.5 text-xs font-bold text-red-950 shadow-lg flex items-center justify-between gap-2">
          <span>⚠️ {gpsError}</span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onRetryGps();
            }}
            className="shrink-0 px-3 py-1.5 bg-red-700 hover:bg-red-800 text-white rounded-xl text-xs font-black"
          >
            Réessayer
          </button>
        </div>
      )}

      {/* Gros boutons tactiles en bas (utilisables avec des gants) */}
      <div className="absolute bottom-3 left-3 right-3 z-[1000] flex gap-2">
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
          className="flex-1 min-h-[56px] px-3 bg-slate-950 hover:bg-slate-800 text-white text-sm font-extrabold rounded-2xl border-2 border-white shadow-xl active:scale-95 transition"
        >
          {userPos ? '📍 Ma position' : gpsError ? '🔄 Relancer GPS' : '📡 GPS...'}
        </button>

        {targetPos && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              map.flyTo(targetPos, 15);
            }}
            className="flex-1 min-h-[56px] px-3 bg-orange-600 hover:bg-orange-500 text-white text-sm font-extrabold rounded-2xl border-2 border-slate-950 shadow-xl active:scale-95 transition"
          >
            🎯 Voir la cible
          </button>
        )}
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
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [gpsRetryKey, setGpsRetryKey] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const sanSicarioCenter: [number, number] = [44.958, 6.803];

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

  const initialCenter: [number, number] = targetPos || sanSicarioCenter;

  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      queueMicrotask(() => {
        setGpsError('Géolocalisation indisponible sur cet appareil.');
      });
      return;
    }

    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const coords: [number, number] = [pos.coords.latitude, pos.coords.longitude];
        setUserPos(coords);
        setGpsError(null);
        onPositionChange?.(coords);
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          setGpsError('GPS refusé : autorise la localisation dans les réglages.');
        } else if (err.code === err.TIMEOUT) {
          setGpsError('Signal GPS lent ou faible sur les pistes.');
        } else {
          setGpsError('Position GPS temporairement indisponible.');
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
    <div
      className={
        isFullscreen
          ? 'fixed inset-0 z-50 w-screen h-screen bg-white'
          : 'relative w-full h-[360px] rounded-2xl overflow-hidden border-2 border-slate-900 shadow-lg bg-white'
      }
    >
      <MapContainer
        center={initialCenter}
        zoom={14}
        className="w-full h-full z-0"
        zoomControl={false}
      >
        <MapResizer isFullscreen={isFullscreen} />
        <MapTargetFollower targetBeacon={locatedActive} />

        <TileLayer
          attribution='&copy; OpenTopoMap'
          url="https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png"
        />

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
                ✅ Étape {b.step_number} : {b.name}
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
                fillOpacity: 0.22,
                weight: 3,
              }}
            />
            <Marker position={[locatedActive.latitude, locatedActive.longitude]} icon={targetIcon}>
              <Popup>
                <strong>🎯 Objectif : {locatedActive.name}</strong>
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

        <GloveMapControls
          userPos={userPos}
          targetPos={targetPos}
          gpsError={gpsError}
          onRetryGps={() => {
            setGpsError(null);
            setGpsRetryKey((k) => k + 1);
          }}
          isFullscreen={isFullscreen}
          onToggleFullscreen={() => setIsFullscreen((v) => !v)}
        />
      </MapContainer>

      {/* Badge distance live en haut à gauche */}
      {distanceMeters !== null && locatedActive && (
        <div className="absolute top-3 left-3 z-[1000] min-h-[48px] flex items-center bg-slate-950 text-white px-4 py-2 rounded-2xl border-2 border-white shadow-lg text-sm font-extrabold pointer-events-none">
          📏 {formatDistance(distanceMeters)}
        </div>
      )}

      {/* Bandeau si la balise active n'a pas encore de coordonnées GPS */}
      {activeBeacon && !locatedActive && (
        <div className="absolute top-3 left-3 right-36 z-[1000] bg-amber-100 border-2 border-amber-600 rounded-2xl px-3.5 py-2.5 text-xs font-bold text-slate-950 shadow pointer-events-none">
          🎯 {activeBeacon.name} — GPS en attente
        </div>
      )}
    </div>
  );
}
